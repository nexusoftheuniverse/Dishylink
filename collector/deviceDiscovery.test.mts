import { describe, expect, it } from "vitest";
import dnsPacket, { type Answer } from "dns-packet";
import {
  DeviceIdentityStore,
  describeAppleModel,
  enumeratedTypes,
  identitiesFromPackets,
  identityFromDescription,
  mergeIdentities,
  ssdpLocation,
  type DeviceIdentity,
  type ReceivedPacket,
} from "./deviceDiscovery.mts";

const NOW = 1_765_000_000_000;

/** A response as it comes off the wire: encoded, then decoded, so escaping and
 *  TXT buffers are exercised the way a real reply exercises them. */
function reply(from: string, answers: Answer[], additionals: Answer[] = []): ReceivedPacket {
  const wire = dnsPacket.encode({ type: "response", id: 0, answers, additionals });
  return { from, packet: dnsPacket.decode(wire) };
}

/** One service instance announced with everything a good responder sends. */
function announce(
  type: string,
  instance: string,
  host: string,
  address: string | null,
  txt: string[],
): Answer[] {
  const name = `${instance}._${type}._tcp.local`;
  const records: Answer[] = [
    { type: "PTR", name: `_${type}._tcp.local`, data: name },
    { type: "SRV", name, data: { target: host, port: 8009, priority: 0, weight: 0 } },
    { type: "TXT", name, data: txt.map((entry) => Buffer.from(entry)) },
  ];
  if (address) records.push({ type: "A", name: host, data: address });
  return records;
}

describe("reading mDNS announcements", () => {
  it("reads a Chromecast's friendly name and model", () => {
    const [identity] = identitiesFromPackets(
      [
        reply(
          "192.168.1.30",
          announce("googlecast", "Chromecast-1a2b3c", "1a2b3c.local", "192.168.1.30", [
            "fn=Living Room TV",
            "md=Chromecast",
          ]),
        ),
      ],
      NOW,
    );
    expect(identity).toMatchObject({
      ipAddress: "192.168.1.30",
      name: "Living Room TV",
      model: "Chromecast",
      manufacturer: "Google",
      kind: "tv",
      services: ["_googlecast._tcp"],
    });
  });

  it("reads a Nest speaker as a speaker", () => {
    const [identity] = identitiesFromPackets(
      [
        reply(
          "192.168.1.31",
          announce("googlecast", "Google-Nest-Mini-9f", "9f.local", "192.168.1.31", [
            "fn=Kitchen speaker",
            "md=Google Nest Mini",
          ]),
        ),
      ],
      NOW,
    );
    expect(identity.kind).toBe("speaker");
  });

  it("turns an Apple model identifier into a readable model and kind", () => {
    const [identity] = identitiesFromPackets(
      [
        reply(
          "192.168.1.40",
          announce("airplay", "Bedroom", "Bedroom.local", "192.168.1.40", ["model=AppleTV11,1"]),
        ),
      ],
      NOW,
    );
    expect(identity).toMatchObject({
      name: "Bedroom",
      model: "Apple TV (AppleTV11,1)",
      manufacturer: "Apple",
      kind: "tv",
    });
  });

  it("prefers the name an iPhone gives itself, and reads its model", () => {
    const [identity] = identitiesFromPackets(
      [
        reply("192.168.1.41", [
          ...announce("companion-link", "Nate’s iPhone", "Nates-iPhone.local", "192.168.1.41", [
            "rpMd=iPhone15,2",
          ]),
          ...announce("device-info", "Nates-iPhone", "Nates-iPhone.local", null, [
            "model=iPhone15,2",
          ]),
        ]),
      ],
      NOW,
    );
    expect(identity).toMatchObject({
      name: "Nate’s iPhone",
      model: "iPhone (iPhone15,2)",
      kind: "phone",
    });
  });

  it("reads a printer's exact model", () => {
    const [identity] = identitiesFromPackets(
      [
        reply(
          "192.168.1.50",
          announce(
            "ipp",
            "HP OfficeJet Pro 9010 series [1F2E3D]",
            "HP1F2E3D.local",
            "192.168.1.50",
            ["ty=HP OfficeJet Pro 9010 series", "usb_MFG=HP"],
          ),
        ),
      ],
      NOW,
    );
    expect(identity).toMatchObject({
      kind: "printer",
      model: "HP OfficeJet Pro 9010 series",
      manufacturer: "HP",
    });
  });

  it("reads a HomeKit accessory's category", () => {
    const [identity] = identitiesFromPackets(
      [
        reply(
          "192.168.1.60",
          announce("hap", "Porch Camera", "porch.local", "192.168.1.60", [
            "ci=17",
            "md=Circle View",
          ]),
        ),
      ],
      NOW,
    );
    expect(identity).toMatchObject({ kind: "camera", model: "Circle View", name: "Porch Camera" });
  });

  it("strips the hardware address AirPlay audio puts before its name", () => {
    const [identity] = identitiesFromPackets(
      [
        reply(
          "192.168.1.70",
          announce("raop", "A1B2C3D4E5F6@Kitchen", "k.local", "192.168.1.70", []),
        ),
      ],
      NOW,
    );
    expect(identity.name).toBe("Kitchen");
  });

  it("keeps a dot that is part of an instance name", () => {
    const [identity] = identitiesFromPackets(
      [reply("192.168.1.71", announce("sonos", "Den v2.0", "den.local", "192.168.1.71", []))],
      NOW,
    );
    expect(identity).toMatchObject({ name: "Den v2.0", kind: "speaker" });
  });

  it("files a sleep proxy's answers under the device they describe, not the proxy", () => {
    // An Apple TV at .10 answering for a sleeping MacBook at .20.
    const identities = identitiesFromPackets(
      [
        reply(
          "192.168.1.10",
          announce("device-info", "Office-MacBook", "Office-MacBook.local", "192.168.1.20", [
            "model=MacBookPro18,3",
          ]),
        ),
      ],
      NOW,
    );
    expect(identities).toHaveLength(1);
    expect(identities[0]).toMatchObject({
      ipAddress: "192.168.1.20",
      model: "MacBook Pro (MacBookPro18,3)",
      kind: "laptop",
      name: "Office-MacBook",
    });
  });

  it("falls back to who answered when a reply carries no address at all", () => {
    const [identity] = identitiesFromPackets(
      [reply("192.168.1.80", announce("sonos", "Patio", "patio.local", null, []))],
      NOW,
    );
    expect(identity.ipAddress).toBe("192.168.1.80");
  });

  it("joins an address that arrived in a later reply", () => {
    const [identity] = identitiesFromPackets(
      [
        reply("192.168.1.10", announce("hap", "Hallway", "hallway.local", null, ["ci=9"])),
        reply("192.168.1.90", [{ type: "A", name: "hallway.local", data: "192.168.1.90" }]),
      ],
      NOW,
    );
    expect(identity).toMatchObject({ ipAddress: "192.168.1.90", kind: "smartHome" });
  });

  it("lists service types only the enumeration revealed", () => {
    const packets = [
      reply("192.168.1.5", [
        { type: "PTR", name: "_services._dns-sd._udp.local", data: "_googlecast._tcp.local" },
        { type: "PTR", name: "_services._dns-sd._udp.local", data: "_nanoleafapi._tcp.local" },
      ]),
    ];
    expect(enumeratedTypes(packets)).toEqual(["_nanoleafapi._tcp.local"]);
    // The enumeration itself describes no device.
    expect(identitiesFromPackets(packets, NOW)).toEqual([]);
  });
});

describe("describeAppleModel", () => {
  it("names the family and keeps the identifier", () => {
    expect(describeAppleModel("AudioAccessory5,1")).toEqual({
      model: "HomePod (AudioAccessory5,1)",
      kind: "speaker",
    });
    expect(describeAppleModel("iPad13,4")?.kind).toBe("tablet");
    expect(describeAppleModel("Macmini9,1")?.kind).toBe("desktop");
  });

  it("leaves a bare Mac identifier unclassified, and ignores other shapes", () => {
    expect(describeAppleModel("Mac14,2")).toEqual({ model: "Mac14,2" });
    expect(describeAppleModel("Chromecast")).toBeUndefined();
    expect(describeAppleModel("LS1,2")).toBeUndefined();
  });
});

describe("reading UPnP descriptions", () => {
  const description = (fields: Record<string, string>) =>
    `<?xml version="1.0"?><root><device>${Object.entries(fields)
      .map(([tag, value]) => `<${tag}>${value}</${tag}>`)
      .join("")}</device></root>`;

  it("reads a Roku TV", () => {
    expect(
      identityFromDescription(
        "192.168.1.100",
        description({
          deviceType: "urn:roku-com:device:player:1-0",
          friendlyName: "65&quot; TCL Roku TV",
          manufacturer: "Roku",
          modelName: "TCL Roku TV",
          modelNumber: "7000X",
        }),
        NOW,
      ),
    ).toMatchObject({
      name: '65" TCL Roku TV',
      model: "TCL Roku TV 7000X",
      manufacturer: "Roku",
      kind: "tv",
    });
  });

  it("does not repeat a model number already in the model name", () => {
    const identity = identityFromDescription(
      "192.168.1.101",
      description({ modelName: "Sonos One SL", modelNumber: "One SL", friendlyName: "Den" }),
      NOW,
    );
    expect(identity.model).toBe("Sonos One SL");
  });

  it("reads a UPnP printer and a Sonos ZonePlayer", () => {
    expect(
      identityFromDescription(
        "192.168.1.102",
        description({ deviceType: "urn:schemas-upnp-org:device:Printer:1" }),
        NOW,
      ).kind,
    ).toBe("printer");
    expect(
      identityFromDescription(
        "192.168.1.103",
        description({ deviceType: "urn:schemas-upnp-org:device:ZonePlayer:1" }),
        NOW,
      ).kind,
    ).toBe("speaker");
  });
});

describe("ssdpLocation", () => {
  const replyText = (location: string) =>
    `HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nLOCATION: ${location}\r\nST: upnp:rootdevice\r\n\r\n`;

  it("accepts a description on the device that answered", () => {
    expect(ssdpLocation(replyText("http://192.168.1.100:8060/"), "192.168.1.100")).toBe(
      "http://192.168.1.100:8060/",
    );
  });

  it("refuses to be sent to any other host", () => {
    expect(
      ssdpLocation(replyText("http://192.168.1.1:80/desc.xml"), "192.168.1.100"),
    ).toBeUndefined();
    expect(ssdpLocation(replyText("http://example.com/desc.xml"), "192.168.1.100")).toBeUndefined();
    expect(ssdpLocation(replyText("file:///etc/passwd"), "192.168.1.100")).toBeUndefined();
    expect(ssdpLocation("HTTP/1.1 200 OK\r\n\r\n", "192.168.1.100")).toBeUndefined();
  });
});

describe("DeviceIdentityStore", () => {
  const identity = (overrides: Partial<DeviceIdentity>): DeviceIdentity => ({
    ipAddress: "192.168.1.30",
    services: ["_googlecast._tcp"],
    seenAtMs: NOW,
    ...overrides,
  });

  it("keeps a device that stopped answering for a day, then forgets it", () => {
    const store = new DeviceIdentityStore();
    store.update([identity({ name: "TV" })], NOW);
    store.update([], NOW + 23 * 3_600_000);
    expect(store.all()).toHaveLength(1);
    store.update([], NOW + 25 * 3_600_000);
    expect(store.all()).toHaveLength(0);
  });

  it("fills gaps in a fresh report from an earlier one of the same device", () => {
    const store = new DeviceIdentityStore();
    store.update([identity({ name: "TV", model: "Chromecast" })], NOW);
    store.update([identity({ name: "TV", seenAtMs: NOW + 1 })], NOW + 1);
    expect(store.all()[0]).toMatchObject({ model: "Chromecast", seenAtMs: NOW + 1 });
  });

  it("replaces, rather than blends, a different device that took over the address", () => {
    const store = new DeviceIdentityStore();
    store.update([identity({ name: "TV", model: "Chromecast" })], NOW);
    store.update([identity({ name: "Printer", seenAtMs: NOW + 1 })], NOW + 1);
    expect(store.all()[0].model).toBeUndefined();
  });

  it("merges mDNS and UPnP reports with mDNS winning", () => {
    const merged = mergeIdentities(
      identity({ name: "Living Room", model: "AppleTV11,1" }),
      identity({ name: "Other", manufacturer: "Apple", services: ["upnp"] }),
    );
    expect(merged).toMatchObject({
      name: "Living Room",
      model: "AppleTV11,1",
      manufacturer: "Apple",
      services: ["_googlecast._tcp", "upnp"],
    });
  });
});
