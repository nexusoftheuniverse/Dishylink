// Where to reach the Starlink router, when its IPv4 address is not available.
//
// The router answers on 192.168.1.1 — which is also the factory default of most
// consumer routers, so a kit plugged in behind one of those has that address
// taken on the viewer's own wire and the router is unreachable by IPv4 no matter
// what (see lib/routerDiagnosis for the diagnosis of exactly that).
//
// It also answers the same gRPC on IPv6, and there the collision cannot happen:
// addresses are unique, so nothing else is wearing the router's. Measured on
// 2026-08-04 against a Mini — full wifi_get_clients on both its ULA and its
// global address, port 9001:
//
//   fe80::7624:9fff:fe2c:b65e%5   OPEN, but unusable — see the zone note below
//   fdc1:5296:c0f2:10::1          OPEN   (ULA)
//   2605:59c1:19af:3710::1        OPEN   (global)
//
// The address is derivable rather than configured: the router takes ::1 of each
// /64 it hands out, so a host that has an address in that prefix already knows
// where the router is. Nothing is discovered, probed, or asked of the router.
//
// Link-local is deliberately excluded even though it answers. A link-local URL
// needs a zone ("%5"), and WHATWG URL — which every fetch on every host is built
// on — rejects zone ids outright with "Failed to parse URL". It cannot be dialled
// from this codebase at all, so offering it would only produce failures.

import { ROUTER_LAN_ADDRESS } from "./dishClient";
import { expandIpv6, normalizeIpAddress, originFor } from "./ipAddress";

export { expandIpv6 };

export const ROUTER_PORT = 9001;

/** The address the router is reached at whenever nothing has taken it. Always
 *  tried first, so a working setup behaves exactly as it did before any of this
 *  existed: one attempt, one origin, no extra traffic. */
export const ROUTER_IPV4_ORIGIN = `http://${ROUTER_LAN_ADDRESS}:${ROUTER_PORT}`;

/** Whether an address is one the router's prefix can be derived from: a global
 *  or unique-local address on a real network. Link-local is excluded because it
 *  cannot be put in a URL (see the note at the top); loopback and multicast
 *  describe no LAN at all. */
function isDerivable(hextets: string[]): boolean {
  const first = Number.parseInt(hextets[0], 16);
  if (first === 0) return false; // ::1 and the unspecified address
  if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  const isUniqueLocal = (first & 0xfe00) === 0xfc00; // fc00::/7
  const isGlobal = (first & 0xe000) === 0x2000; // 2000::/3
  return isUniqueLocal || isGlobal;
}

/**
 * The router's address in each /64 this host sits in — the prefix with ::1.
 *
 * Deduplicated and order-stable, so a host with several addresses in one prefix
 * (a stable address plus its temporary privacy addresses, which is the normal
 * case) yields that prefix once rather than three times.
 */
export function routerAddressesFrom(ownIps: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const ip of ownIps) {
    const hextets = expandIpv6(ip);
    if (!hextets || !isDerivable(hextets)) continue;
    // Trailing zeros in the prefix stay written out: "fdc1:5296:c0f2:10::1" is
    // built by joining four hextets, so a prefix ending in 0 keeps its group
    // rather than collapsing into a second "::", which would be malformed.
    seen.add(`${hextets.slice(0, 4).join(":")}::1`);
  }
  return [...seen];
}

/**
 * The router's likely IPv4 address on each private /24 this host sits in: the
 * network's .1, which is where a Starlink router puts itself.
 *
 * The factory 192.168.1.1 is not every kit's address. Router 4 has been seen at
 * 192.168.2.1, and the official app lets the subnet be moved. A host on the
 * router's network got its own address from it, so that address already says
 * where the router is, the same way an IPv6 prefix does (above). Measured
 * 2026-12-13 on a Router 4 kit: default address silent, 192.168.2.1:9001 open
 * and answering, host at 192.168.2.x.
 *
 * The dish's own network (192.168.100.0/24) is left out: its .1 is the dish,
 * which serves a different port. The factory address is left out because it is
 * always tried first anyway.
 *
 * Behind another vendor's router this names that router, and the one request
 * aimed at its port 9001 is refused at once. That is the cost of finding a moved
 * Starlink router without the user having to type its address, and it is paid
 * only on a walk the factory address already failed.
 */
export function ipv4RouterAddressesFrom(ownIps: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const ip of ownIps) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
    if (!match) continue;
    const [a, b, c] = match.slice(1, 4).map(Number);
    if ([a, b, c].some((octet) => octet > 255)) continue;
    const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    if (!isPrivate) continue;
    if (a === 192 && b === 168 && c === 100) continue; // the dish's own network
    const candidate = `${a}.${b}.${c}.1`;
    if (candidate === ROUTER_LAN_ADDRESS || candidate === ip) continue;
    seen.add(candidate);
  }
  return [...seen];
}

/** Whether this host has an address on the router's factory /24, 192.168.1.0. */
function onFactoryNetwork(ownIps: readonly string[]): boolean {
  const prefix = ROUTER_LAN_ADDRESS.slice(0, ROUTER_LAN_ADDRESS.lastIndexOf(".") + 1);
  return ownIps.some((ip) => ip.startsWith(prefix) && /^\d+\.\d+\.\d+\.\d+$/.test(ip));
}

/**
 * How long an address derived from this host's IPv4 gets before the next one is
 * tried, until it has answered once. A Starlink router on the LAN answers in
 * milliseconds; one that has not answered in a second is not there, and another
 * vendor's router that drops the request instead of refusing it must not sit on
 * the time the real router's attempt needs.
 */
export const EXPLORE_ATTEMPT_MS = 1_000;

/**
 * Every origin worth trying, IPv4 first.
 *
 * The order is the guarantee against regression: on a setup where the router's
 * IPv4 address is its own, the first entry answers and nothing else is ever
 * dialled.
 *
 * A configured address replaces the list rather than joining it. Someone who set
 * one has told us the default is wrong for their network, and on the setups that
 * need this the default is not merely silent — it is another vendor's router,
 * sitting on the address ours would otherwise have. Trying it anyway would aim
 * this app's traffic at a stranger's box.
 */
export function routerOriginsFrom(
  ownIps: readonly string[],
  configuredAddress?: string | null,
): string[] {
  const configured = configuredAddress ? normalizeIpAddress(configuredAddress) : null;
  if (configured) return [originFor(configured, ROUTER_PORT)];
  const derived = ipv4RouterAddressesFrom(ownIps).map((address) => originFor(address, ROUTER_PORT));
  const ipv6 = routerAddressesFrom(ownIps).map((address) => `http://[${address}]:${ROUTER_PORT}`);
  // On the factory network the factory address goes first, as it always has. Off
  // it, the factory address is somewhere this host would have to route to — on a
  // moved router's network it goes out to the internet and nothing answers, which
  // spends the whole call — so the router this host's own address points at is
  // asked first instead.
  return onFactoryNetwork(ownIps)
    ? [ROUTER_IPV4_ORIGIN, ...derived, ...ipv6]
    : [...derived, ROUTER_IPV4_ORIGIN, ...ipv6];
}

/**
 * Runs router calls against the first origin that works, and remembers it.
 *
 * Falling back costs a second request, but only ever one that has already
 * failed: a working router is reached on the first attempt and never sees the
 * extra traffic. That matters here — the router is an embedded box that has
 * rebooted under load, and nothing in this codebase may add a poll to it. This
 * adds none; it re-aims a request that found nobody home.
 *
 * The remembered origin is dropped as soon as it fails, so a kit that moves
 * between networks re-derives rather than staying pinned to an address that has
 * stopped meaning anything.
 *
 * `readConfiguredAddress` is read per call for the same reason the addresses are:
 * a setting changed while this process runs has to take effect on the next
 * request, and the historian can run for weeks between restarts.
 */
/** `promise`, or a rejection once `ms` have passed without it settling. The
 *  attempt itself is left to its caller's own timeout. */
function withinMs<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  // A late rejection from the abandoned attempt must not surface as unhandled.
  promise.catch(() => {});
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function createRouterOrigins(
  listOwnIps: () => readonly string[],
  readConfiguredAddress: () => string | null = () => null,
) {
  let preferred: string | null = null;

  return {
    /** For diagnostics and tests — which origin is currently believed good. */
    get current(): string | null {
      return preferred;
    },
    /**
     * Try `run` against each candidate until one resolves. The last failure is
     * rethrown when none does, so callers see a real error rather than a
     * synthetic one hiding what actually went wrong.
     */
    async run<T>(run: (origin: string) => Promise<T>): Promise<T> {
      const candidates = routerOriginsFrom(listOwnIps(), readConfiguredAddress());
      // The remembered origin goes first; the rest stay in their usual order so
      // a stale preference costs one attempt, not a reshuffled search.
      const ordered =
        preferred && candidates.includes(preferred)
          ? [preferred, ...candidates.filter((origin) => origin !== preferred)]
          : candidates;
      const derived = new Set(
        ipv4RouterAddressesFrom(listOwnIps()).map((address) => originFor(address, ROUTER_PORT)),
      );
      let lastError: unknown;
      for (const origin of ordered) {
        try {
          const attempt = run(origin);
          const result =
            derived.has(origin) && origin !== preferred && ordered.length > 1
              ? await withinMs(attempt, EXPLORE_ATTEMPT_MS)
              : await attempt;
          preferred = origin;
          return result;
        } catch (error) {
          lastError = error;
          if (preferred === origin) preferred = null;
        }
      }
      throw lastError;
    },
  };
}
