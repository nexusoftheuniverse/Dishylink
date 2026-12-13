import { describe, it, expect, vi } from "vitest";
import {
  createRouterOrigins,
  expandIpv6,
  ROUTER_IPV4_ORIGIN,
  routerAddressesFrom,
  routerOriginsFrom,
  ipv4RouterAddressesFrom,
  EXPLORE_ATTEMPT_MS,
} from "./routerEndpoint";

// The addresses this machine actually held on 2026-08-04, on a Mini whose
// router answered gRPC at fdc1:5296:c0f2:10::1 and 2605:59c1:19af:3710::1.
const GLOBAL = "2605:59c1:19af:3710:eebe:dbb2:f62:5bb0";
const GLOBAL_TEMPORARY = "2605:59c1:19af:3710:6529:4b59:2a76:ee4f";
const ULA = "fdc1:5296:c0f2:10:b0d:16d5:8cb2:95ff";
const LINK_LOCAL = "fe80::8cda:2771:60ea:2c2c%5";

describe("expandIpv6", () => {
  it("expands a compressed address to eight hextets", () => {
    expect(expandIpv6("fe80::1")).toEqual(["fe80", "0", "0", "0", "0", "0", "0", "1"]);
    expect(expandIpv6("::1")).toEqual(["0", "0", "0", "0", "0", "0", "0", "1"]);
    expect(expandIpv6("2605:59c1:19af:3710::")).toEqual([
      "2605",
      "59c1",
      "19af",
      "3710",
      "0",
      "0",
      "0",
      "0",
    ]);
  });

  it("keeps an already-full address intact", () => {
    expect(expandIpv6(GLOBAL)).toEqual([
      "2605",
      "59c1",
      "19af",
      "3710",
      "eebe",
      "dbb2",
      "f62",
      "5bb0",
    ]);
  });

  it("drops a zone id before parsing", () => {
    expect(expandIpv6(LINK_LOCAL)?.slice(0, 2)).toEqual(["fe80", "0"]);
  });

  it("rejects what it cannot reason about", () => {
    expect(expandIpv6("192.168.1.1")).toBeNull();
    expect(expandIpv6("::ffff:192.168.1.1")).toBeNull(); // IPv4-embedded
    expect(expandIpv6("2605::19af::3710")).toBeNull(); // two "::"
    expect(expandIpv6("2605:59c1:19af:3710")).toBeNull(); // too few, uncompressed
    expect(expandIpv6("2605:59c1:19af:3710:eebe:dbb2:f62:5bb0:extra")).toBeNull();
    expect(expandIpv6("zzzz::1")).toBeNull();
    expect(expandIpv6("")).toBeNull();
  });
});

describe("routerAddressesFrom", () => {
  it("derives the router's address from a global prefix", () => {
    expect(routerAddressesFrom([GLOBAL])).toEqual(["2605:59c1:19af:3710::1"]);
  });

  it("derives it from a unique-local prefix, keeping a zero-valued hextet", () => {
    // The fourth group is "10"; collapsing it would produce a second "::".
    expect(routerAddressesFrom([ULA])).toEqual(["fdc1:5296:c0f2:10::1"]);
  });

  it("yields one entry per prefix, not per address", () => {
    // A host normally holds a stable address plus temporary privacy addresses
    // in the same /64. They all point at one router.
    expect(routerAddressesFrom([GLOBAL, GLOBAL_TEMPORARY, ULA])).toEqual([
      "2605:59c1:19af:3710::1",
      "fdc1:5296:c0f2:10::1",
    ]);
  });

  it("ignores addresses that describe no reachable LAN", () => {
    // Link-local answers on the wire but cannot be put in a URL; loopback,
    // multicast and IPv4 describe nothing to derive from.
    expect(routerAddressesFrom([LINK_LOCAL, "::1", "ff02::1", "192.168.1.53"])).toEqual([]);
  });

  it("is empty when the host knows none of its own addresses", () => {
    // The browser extension's case: no way to read its own IPv6.
    expect(routerAddressesFrom([])).toEqual([]);
  });
});

describe("routerOriginsFrom", () => {
  it("always offers IPv4 first", () => {
    const origins = routerOriginsFrom([GLOBAL]);
    expect(origins[0]).toBe(ROUTER_IPV4_ORIGIN);
    expect(origins[1]).toBe("http://[2605:59c1:19af:3710::1]:9001");
  });

  it("offers IPv4 alone when nothing can be derived", () => {
    expect(routerOriginsFrom([])).toEqual([ROUTER_IPV4_ORIGIN]);
  });

  it("replaces the whole list with a configured address", () => {
    expect(routerOriginsFrom([GLOBAL], "192.168.2.1")).toEqual(["http://192.168.2.1:9001"]);
  });

  it("brackets a configured IPv6 address", () => {
    expect(routerOriginsFrom([], "fdc1:5296:c0f2:10::1")).toEqual([
      "http://[fdc1:5296:c0f2:10::1]:9001",
    ]);
  });

  it("falls back to the defaults when the configured address is unusable", () => {
    expect(routerOriginsFrom([], "192.168.2")).toEqual([ROUTER_IPV4_ORIGIN]);
    expect(routerOriginsFrom([], "")).toEqual([ROUTER_IPV4_ORIGIN]);
    expect(routerOriginsFrom([], null)).toEqual([ROUTER_IPV4_ORIGIN]);
  });
});

describe("finding a router moved off 192.168.1.1", () => {
  it("derives the .1 of each private /24 this host is on", () => {
    expect(ipv4RouterAddressesFrom(["192.168.2.37"])).toEqual(["192.168.2.1"]);
    expect(ipv4RouterAddressesFrom(["10.0.5.20", "172.20.1.9"])).toEqual([
      "10.0.5.1",
      "172.20.1.1",
    ]);
  });

  it("leaves out the factory address, the dish's network, public and odd addresses", () => {
    expect(ipv4RouterAddressesFrom(["192.168.1.50"])).toEqual([]);
    expect(ipv4RouterAddressesFrom(["192.168.100.20"])).toEqual([]);
    expect(ipv4RouterAddressesFrom(["8.8.4.4", "172.32.0.5", "300.1.1.1", GLOBAL])).toEqual([]);
    // A host that is itself the .1 is not its own router.
    expect(ipv4RouterAddressesFrom(["192.168.2.1"])).toEqual([]);
  });

  it("keeps the factory address first on the factory network", () => {
    expect(routerOriginsFrom(["192.168.1.50", "10.8.0.4"])).toEqual([
      ROUTER_IPV4_ORIGIN,
      "http://10.8.0.1:9001",
    ]);
  });

  it("asks the router this host's address points at first, off the factory network", () => {
    expect(routerOriginsFrom(["192.168.2.37", GLOBAL])).toEqual([
      "http://192.168.2.1:9001",
      ROUTER_IPV4_ORIGIN,
      "http://[2605:59c1:19af:3710::1]:9001",
    ]);
  });

  it("still lets a configured address replace everything", () => {
    expect(routerOriginsFrom(["192.168.2.37"], "192.168.7.1")).toEqual(["http://192.168.7.1:9001"]);
  });

  it("finds a Router 4 at 192.168.2.1 where the factory address is silent", async () => {
    const tried: string[] = [];
    const origins = createRouterOrigins(() => ["192.168.2.37"]);
    const answer = await origins.run(async (origin) => {
      tried.push(origin);
      if (origin === "http://192.168.2.1:9001") return "router 4";
      return new Promise<string>(() => {}); // silent
    });
    expect(answer).toBe("router 4");
    expect(tried).toEqual(["http://192.168.2.1:9001"]);
    expect(origins.current).toBe("http://192.168.2.1:9001");
  });

  it("gives a silent derived address a second at most, then moves on", async () => {
    vi.useFakeTimers();
    try {
      const tried: string[] = [];
      // Behind another vendor's router at 192.168.0.1 that drops, not refuses.
      const origins = createRouterOrigins(() => ["192.168.0.20"]);
      const result = origins.run(async (origin) => {
        tried.push(origin);
        if (origin === ROUTER_IPV4_ORIGIN) return "starlink router upstream";
        return new Promise<string>(() => {});
      });
      await vi.advanceTimersByTimeAsync(EXPLORE_ATTEMPT_MS);
      await expect(result).resolves.toBe("starlink router upstream");
      expect(tried).toEqual(["http://192.168.0.1:9001", ROUTER_IPV4_ORIGIN]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives a derived address that has answered its full time from then on", async () => {
    vi.useFakeTimers();
    try {
      const origins = createRouterOrigins(() => ["192.168.2.37"]);
      await origins.run(async () => "ok");
      const slow = origins.run(
        (origin) =>
          new Promise<string>((resolve) =>
            setTimeout(() => resolve(origin), 3 * EXPLORE_ATTEMPT_MS),
          ),
      );
      await vi.advanceTimersByTimeAsync(3 * EXPLORE_ATTEMPT_MS);
      await expect(slow).resolves.toBe("http://192.168.2.1:9001");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("createRouterOrigins", () => {
  const ips = () => [GLOBAL];

  it("uses IPv4 and never dials anything else when it works", async () => {
    const tried: string[] = [];
    const origins = createRouterOrigins(ips);
    await origins.run(async (origin) => {
      tried.push(origin);
      return "ok";
    });
    expect(tried).toEqual([ROUTER_IPV4_ORIGIN]);
  });

  it("falls back to the derived IPv6 origin when IPv4 fails", async () => {
    const tried: string[] = [];
    const origins = createRouterOrigins(ips);
    const result = await origins.run(async (origin) => {
      tried.push(origin);
      if (origin === ROUTER_IPV4_ORIGIN) throw new Error("ECONNREFUSED");
      return "clients";
    });
    expect(result).toBe("clients");
    expect(tried).toEqual([ROUTER_IPV4_ORIGIN, "http://[2605:59c1:19af:3710::1]:9001"]);
  });

  it("dials only the configured address, and re-reads it per call", async () => {
    let configured: string | null = null;
    const tried: string[] = [];
    const origins = createRouterOrigins(ips, () => configured);

    await origins.run(async (origin) => {
      tried.push(origin);
      return "ok";
    });
    configured = "192.168.2.1";
    await origins.run(async (origin) => {
      tried.push(origin);
      return "ok";
    });

    expect(tried).toEqual([ROUTER_IPV4_ORIGIN, "http://192.168.2.1:9001"]);
  });

  it("remembers the working origin so the next call skips the dead one", async () => {
    const origins = createRouterOrigins(ips);
    await origins.run(async (origin) => {
      if (origin === ROUTER_IPV4_ORIGIN) throw new Error("ECONNREFUSED");
      return "clients";
    });
    const tried: string[] = [];
    await origins.run(async (origin) => {
      tried.push(origin);
      return "clients";
    });
    expect(tried).toEqual(["http://[2605:59c1:19af:3710::1]:9001"]);
  });

  it("re-derives once the remembered origin stops working", async () => {
    // A kit carried to another network: the address that worked there means
    // nothing here, and must not be clung to.
    const origins = createRouterOrigins(ips);
    await origins.run(async (origin) => {
      if (origin === ROUTER_IPV4_ORIGIN) throw new Error("ECONNREFUSED");
      return "clients";
    });
    const tried: string[] = [];
    await origins.run(async (origin) => {
      tried.push(origin);
      if (origin !== ROUTER_IPV4_ORIGIN) throw new Error("ENETUNREACH");
      return "clients";
    });
    expect(tried).toEqual([
      "http://[2605:59c1:19af:3710::1]:9001", // the stale preference, tried once
      ROUTER_IPV4_ORIGIN,
    ]);
    expect(origins.current).toBe(ROUTER_IPV4_ORIGIN);
  });

  it("rethrows the last failure when nothing answers", async () => {
    const origins = createRouterOrigins(ips);
    await expect(
      origins.run(async () => {
        throw new Error("ECONNREFUSED");
      }),
    ).rejects.toThrow("ECONNREFUSED");
    expect(origins.current).toBeNull();
  });
});
