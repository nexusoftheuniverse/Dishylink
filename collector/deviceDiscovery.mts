/**
 * What devices on the home network say they are.
 *
 * The router gives each client a MAC address with its last three octets masked
 * (LOCAL-API.md), so the most the app can learn from it is the maker. Many devices
 * announce far more about themselves on the local network: an Apple TV its model
 * identifier, a Chromecast its friendly name and model, a printer its exact model,
 * a smart TV or Roku its UPnP description. This asks for those announcements and
 * keys what comes back by IPv4 address, which the router's client list also
 * carries, so the two can be joined.
 *
 * None of this talks to the Starlink router's management API — the thing that has
 * rebooted under load (CLAUDE.md). It is two multicast questions on the LAN every
 * fifteen minutes, answered by the devices themselves.
 *
 * Questions go out from an ephemeral port rather than mDNS's own 5353. Per RFC 6762
 * §6.7 a responder then answers by unicast straight back to the asker, so nothing
 * here binds a well-known port (Windows' own DNS client holds 5353) or listens for
 * unsolicited traffic, and a host firewall's allowance for replies to multicast
 * questions lets the answers in.
 */

import { createSocket, type RemoteInfo, type Socket } from "node:dgram";
import { networkInterfaces } from "node:os";
import dnsPacket, { type Answer, type Packet } from "dns-packet";

/** Matches src/lib/deviceKind.ts's DeviceKind; repeated so the recorder does not
 *  import from the renderer's tree. */
export type AnnouncedKind =
  | "phone"
  | "laptop"
  | "desktop"
  | "tablet"
  | "watch"
  | "tv"
  | "console"
  | "light"
  | "printer"
  | "speaker"
  | "camera"
  | "smartHome";

export interface DeviceIdentity {
  ipAddress: string;
  /** The name the device gives itself ("Living Room TV", "Nate's iPhone"). */
  name?: string;
  /** Its model as announced, made readable where we know how ("Apple TV (AppleTV11,1)"). */
  model?: string;
  manufacturer?: string;
  /** Set only where an announcement says outright what the device is. */
  kind?: AnnouncedKind;
  /** The service types it announced, for the curious and for debugging. */
  services: string[];
  seenAtMs: number;
}

const MDNS_ADDRESS = "224.0.0.251";
const MDNS_PORT = 5353;
const SSDP_ADDRESS = "239.255.255.250";
const SSDP_PORT = 1900;
/** How long each scan listens for answers. Responders reply within ~120 ms (RFC
 *  6762) and SSDP's MX caps its replies at 2 s, so 3 s catches the stragglers. */
const LISTEN_MS = 3_000;
/** UPnP descriptions fetched per scan, and their size cap — a handful of TVs and
 *  speakers in a home, each a few kilobytes of XML. */
const MAX_DESCRIPTIONS = 30;
const MAX_DESCRIPTION_BYTES = 64 * 1024;
const DESCRIPTION_TIMEOUT_MS = 2_000;

/** Service types worth asking about by name, besides the enumeration of all of
 *  them: a responder that skips the enumeration still answers its own type. */
export const SERVICE_TYPES = [
  "_googlecast._tcp",
  "_airplay._tcp",
  "_raop._tcp",
  "_companion-link._tcp",
  "_device-info._tcp",
  "_hap._tcp",
  "_ipp._tcp",
  "_ipps._tcp",
  "_printer._tcp",
  "_pdl-datastream._tcp",
  "_sonos._tcp",
  "_spotify-connect._tcp",
  "_amzn-wplay._tcp",
  "_androidtvremote2._tcp",
  "_hue._tcp",
  "_matter._tcp",
] as const;
const ENUMERATION = "_services._dns-sd._udp.local";

// ---------------------------------------------------------------------------
// Reading announcements. Pure, so the tests can feed it packets.

/** Apple model identifiers, by prefix, most specific first ("MacBookPro" before
 *  "MacBook"). A bare "Mac14,2" names no family, so it is left as it came. */
const APPLE_FAMILIES: { prefix: string; family: string; kind: AnnouncedKind }[] = [
  { prefix: "AppleTV", family: "Apple TV", kind: "tv" },
  { prefix: "AudioAccessory", family: "HomePod", kind: "speaker" },
  { prefix: "MacBookPro", family: "MacBook Pro", kind: "laptop" },
  { prefix: "MacBookAir", family: "MacBook Air", kind: "laptop" },
  { prefix: "MacBook", family: "MacBook", kind: "laptop" },
  { prefix: "iMac", family: "iMac", kind: "desktop" },
  { prefix: "Macmini", family: "Mac mini", kind: "desktop" },
  { prefix: "MacPro", family: "Mac Pro", kind: "desktop" },
  { prefix: "iPhone", family: "iPhone", kind: "phone" },
  { prefix: "iPad", family: "iPad", kind: "tablet" },
  { prefix: "Watch", family: "Apple Watch", kind: "watch" },
];

export function describeAppleModel(
  identifier: string,
): { model: string; kind?: AnnouncedKind } | undefined {
  if (!/^[A-Za-z]+\d+,\d+$/.test(identifier)) return undefined;
  const family = APPLE_FAMILIES.find((entry) => identifier.startsWith(entry.prefix));
  if (family) return { model: `${family.family} (${identifier})`, kind: family.kind };
  // Newer Macs announce a bare "Mac14,2"; anything else of this shape is not
  // known to be Apple's.
  return identifier.startsWith("Mac") ? { model: identifier } : undefined;
}

/** HomeKit accessory categories (the `ci` TXT key), as far as they say what a thing is. */
const HOMEKIT_CATEGORIES: Record<string, AnnouncedKind> = {
  "2": "smartHome", // bridge
  "5": "light",
  "7": "smartHome", // outlet
  "8": "smartHome", // switch
  "9": "smartHome", // thermostat
  "10": "smartHome", // sensor
  "17": "camera",
  "18": "camera", // video doorbell
  "26": "speaker",
  "31": "tv",
};

function txtRecord(answer: Answer): Record<string, string> {
  const values: Record<string, string> = {};
  if (answer.type !== "TXT") return values;
  const entries = Array.isArray(answer.data) ? answer.data : [answer.data];
  for (const entry of entries) {
    const text = Buffer.isBuffer(entry) ? entry.toString("utf8") : String(entry);
    const split = text.indexOf("=");
    if (split > 0) values[text.slice(0, split).toLowerCase()] = text.slice(split + 1);
  }
  return values;
}

/** "Living Room._googlecast._tcp.local" → service "_googlecast._tcp", instance "Living Room". */
function splitInstance(name: string): { instance: string; service: string } | undefined {
  const match = /^(.*)\.(_[^.]+\._(?:tcp|udp))\.local\.?$/i.exec(name);
  if (!match) return undefined;
  // dns-packet escapes a dot inside a label; an instance name is one label.
  return { instance: match[1].replace(/\\\./g, "."), service: match[2].toLowerCase() };
}

interface InstanceFacts {
  service: string;
  instance: string;
  host?: string;
  txt: Record<string, string>;
}

/** Which service's instance name is the best name for a device, best first. */
const NAME_PREFERENCE = [
  "_companion-link._tcp",
  "_airplay._tcp",
  "_raop._tcp",
  "_sonos._tcp",
  "_hap._tcp",
  "_ipp._tcp",
  "_ipps._tcp",
  "_printer._tcp",
  "_amzn-wplay._tcp",
  "_androidtvremote2._tcp",
  "_device-info._tcp",
];

function cleanInstanceName(service: string, instance: string): string {
  // AirPlay audio names its instances "A1B2C3D4E5F6@Kitchen".
  if (service === "_raop._tcp") return instance.replace(/^[0-9A-F]{12}@/i, "");
  return instance;
}

/** What one device's announcements add up to. */
function identityFromInstances(
  ipAddress: string,
  instances: InstanceFacts[],
  hostname: string | undefined,
  seenAtMs: number,
): DeviceIdentity {
  const services = [...new Set(instances.map((facts) => facts.service))].sort();
  const identity: DeviceIdentity = { ipAddress, services, seenAtMs };
  const byService = new Map(instances.map((facts) => [facts.service, facts]));
  const setKind = (kind: AnnouncedKind | undefined) => {
    if (kind && !identity.kind) identity.kind = kind;
  };

  const cast = byService.get("_googlecast._tcp");
  if (cast) {
    identity.name = cast.txt.fn || identity.name;
    identity.model = cast.txt.md || identity.model;
    identity.manufacturer = "Google";
    const model = cast.txt.md ?? "";
    if (/nest (mini|audio)|google home|speaker|audio/i.test(model)) setKind("speaker");
    else if (/chromecast|google tv|\btv\b|bravia|vizio|tcl|hisense/i.test(model)) setKind("tv");
  }

  for (const facts of instances) {
    const { txt } = facts;
    // Apple announces its model identifier under several keys depending on the service.
    for (const key of ["model", "am", "md"]) {
      const apple = txt[key] ? describeAppleModel(txt[key]) : undefined;
      if (apple) {
        identity.model ??= apple.model;
        identity.manufacturer ??= "Apple";
        setKind(apple.kind);
      }
    }
  }

  const printer =
    byService.get("_ipp._tcp") ??
    byService.get("_ipps._tcp") ??
    byService.get("_printer._tcp") ??
    byService.get("_pdl-datastream._tcp");
  if (printer) {
    setKind("printer");
    const model =
      printer.txt.ty || printer.txt.product?.replace(/^\((.*)\)$/, "$1") || printer.txt.usb_mdl;
    if (model) identity.model ??= model;
    if (printer.txt.usb_mfg) identity.manufacturer ??= printer.txt.usb_mfg;
  }

  const homekit = byService.get("_hap._tcp");
  if (homekit) {
    setKind(HOMEKIT_CATEGORIES[homekit.txt.ci ?? ""]);
    if (homekit.txt.md) identity.model ??= homekit.txt.md;
  }

  if (byService.has("_sonos._tcp")) {
    setKind("speaker");
    identity.manufacturer ??= "Sonos";
  }
  if (byService.has("_amzn-wplay._tcp")) setKind("tv");
  if (byService.has("_androidtvremote2._tcp")) setKind("tv");

  if (!identity.name) {
    for (const service of NAME_PREFERENCE) {
      const facts = byService.get(service);
      if (facts?.instance) {
        identity.name = cleanInstanceName(service, facts.instance);
        break;
      }
    }
  }
  if (!identity.name && hostname) identity.name = hostname.replace(/\.local\.?$/i, "");
  return identity;
}

export interface ReceivedPacket {
  /** Address the reply came from. */
  from: string;
  packet: Packet;
}

/**
 * Joins every record from every reply into one identity per IPv4 address.
 *
 * Records are tied to an address through A records, not through who sent the
 * reply: a Bonjour Sleep Proxy (an Apple TV, say) answers on behalf of the Macs
 * asleep around it, so the sender is not always the device described. Only a
 * reply carrying no A record at all falls back to its sender.
 */
export function identitiesFromPackets(
  packets: ReceivedPacket[],
  seenAtMs: number,
): DeviceIdentity[] {
  const addressOfHost = new Map<string, string>();
  const instances = new Map<string, InstanceFacts>();
  const senderOfInstance = new Map<string, string>();

  for (const { from, packet } of packets) {
    const records = [...(packet.answers ?? []), ...(packet.additionals ?? [])];
    const hasAddress = records.some((record) => record.type === "A");
    for (const record of records) {
      const name = record.name.toLowerCase();
      if (record.type === "A" && typeof record.data === "string") {
        addressOfHost.set(name, record.data);
        continue;
      }
      const owner =
        record.type === "PTR" && typeof record.data === "string" ? record.data : record.name;
      const parts = splitInstance(owner);
      if (!parts) continue;
      const key = owner.toLowerCase();
      const facts = instances.get(key) ?? { ...parts, txt: {} };
      if (record.type === "SRV" && record.name.toLowerCase() === key) {
        facts.host = (record.data as { target: string }).target.toLowerCase();
      }
      if (record.type === "TXT" && record.name.toLowerCase() === key) {
        Object.assign(facts.txt, txtRecord(record));
      }
      instances.set(key, facts);
      if (!hasAddress) senderOfInstance.set(key, from);
    }
  }

  const byAddress = new Map<string, { instances: InstanceFacts[]; hostname?: string }>();
  for (const [key, facts] of instances) {
    const address =
      (facts.host ? addressOfHost.get(facts.host) : undefined) ?? senderOfInstance.get(key);
    if (!address) continue;
    const entry = byAddress.get(address) ?? { instances: [] };
    entry.instances.push(facts);
    entry.hostname ??= facts.host;
    byAddress.set(address, entry);
  }
  return [...byAddress].map(([address, entry]) =>
    identityFromInstances(address, entry.instances, entry.hostname, seenAtMs),
  );
}

/** One question packet: every service type of interest, plus the enumeration. */
export function mdnsQuery(names: string[] = [...SERVICE_TYPES.map((type) => `${type}.local`)]) {
  return dnsPacket.encode({
    type: "query",
    id: 0,
    questions: [ENUMERATION, ...names].map((name) => ({ name, type: "PTR", class: "IN" })),
  });
}

/** Follow-up for instances whose address or details did not come with the first answer. */
export function followUpQuery(instanceNames: string[], hostnames: string[]) {
  return dnsPacket.encode({
    type: "query",
    id: 0,
    questions: [
      ...instanceNames.flatMap((name) => [
        { name, type: "SRV" as const, class: "IN" as const },
        { name, type: "TXT" as const, class: "IN" as const },
      ]),
      ...hostnames.map((name) => ({ name, type: "A" as const, class: "IN" as const })),
    ],
  });
}

/** Service types the enumeration turned up that were not already asked about. */
export function enumeratedTypes(packets: ReceivedPacket[]): string[] {
  const known = new Set<string>(SERVICE_TYPES.map((type) => `${type}.local`));
  const found = new Set<string>();
  for (const { packet } of packets) {
    for (const record of packet.answers ?? []) {
      if (
        record.type === "PTR" &&
        record.name.toLowerCase() === ENUMERATION &&
        typeof record.data === "string" &&
        !known.has(record.data.toLowerCase())
      ) {
        found.add(record.data);
      }
    }
  }
  return [...found];
}

// SSDP / UPnP ------------------------------------------------------------------

export const SSDP_SEARCH = [
  "M-SEARCH * HTTP/1.1",
  `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
  'MAN: "ssdp:discover"',
  "MX: 2",
  "ST: upnp:rootdevice",
  "",
  "",
].join("\r\n");

/** The LOCATION of a search reply, if it points at the device that sent it. */
export function ssdpLocation(reply: string, from: string): string | undefined {
  const match = /^location:\s*(\S+)/im.exec(reply);
  if (!match) return undefined;
  try {
    const url = new URL(match[1]);
    // Fetch only from the device that answered, over plain http on the LAN: a
    // reply cannot send the recorder off to some other host.
    if (url.protocol !== "http:" || url.hostname !== from) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function xmlField(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`, "i").exec(xml);
  if (!match || match[1] === "") return undefined;
  return match[1]
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/** The root device of a UPnP description, as an identity. */
export function identityFromDescription(
  ipAddress: string,
  xml: string,
  seenAtMs: number,
): DeviceIdentity {
  const deviceType = xmlField(xml, "deviceType") ?? "";
  const modelName = xmlField(xml, "modelName");
  const modelNumber = xmlField(xml, "modelNumber");
  const identity: DeviceIdentity = {
    ipAddress,
    name: xmlField(xml, "friendlyName"),
    manufacturer: xmlField(xml, "manufacturer"),
    model:
      modelName && modelNumber && !modelName.includes(modelNumber)
        ? `${modelName} ${modelNumber}`
        : (modelName ?? modelNumber),
    services: ["upnp"],
    seenAtMs,
  };
  if (/:printer:/i.test(deviceType)) identity.kind = "printer";
  else if (/zoneplayer/i.test(deviceType)) identity.kind = "speaker";
  else if (/^roku$/i.test(identity.manufacturer ?? "")) identity.kind = "tv";
  else if (/xbox/i.test(`${identity.model ?? ""} ${identity.name ?? ""}`))
    identity.kind = "console";
  return identity;
}

/**
 * Two reports of the same device merged, the first winning on each field. mDNS
 * goes first: what a device says about itself there is usually the more exact.
 */
export function mergeIdentities(first: DeviceIdentity, second: DeviceIdentity): DeviceIdentity {
  return {
    ipAddress: first.ipAddress,
    name: first.name ?? second.name,
    model: first.model ?? second.model,
    manufacturer: first.manufacturer ?? second.manufacturer,
    kind: first.kind ?? second.kind,
    services: [...new Set([...first.services, ...second.services])].sort(),
    seenAtMs: Math.max(first.seenAtMs, second.seenAtMs),
  };
}

// The network side ---------------------------------------------------------------

/** IPv4 addresses of this host on private networks: the ones a home LAN is on. */
export function lanAddresses(): string[] {
  const addresses: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address)) {
        addresses.push(entry.address);
      }
    }
  }
  return addresses;
}

/** Sends `message` to a multicast group from each LAN address and collects the
 *  unicast replies for `listenMs`. Never throws: a socket that fails is skipped. */
async function askAndCollect(
  localAddresses: string[],
  group: string,
  port: number,
  messages: Buffer[],
  listenMs: number,
): Promise<{ from: string; data: Buffer }[]> {
  const replies: { from: string; data: Buffer }[] = [];
  const sockets: Socket[] = [];
  await Promise.all(
    localAddresses.map(
      (localAddress) =>
        new Promise<void>((resolve) => {
          const socket = createSocket({ type: "udp4", reuseAddr: true });
          sockets.push(socket);
          socket.on("error", () => resolve());
          socket.on("message", (data: Buffer, remote: RemoteInfo) =>
            replies.push({ from: remote.address, data }),
          );
          socket.bind(0, localAddress, () => {
            try {
              socket.setMulticastInterface(localAddress);
              socket.setMulticastTTL(1);
              for (const message of messages) socket.send(message, port, group);
            } catch {
              // an interface that cannot multicast is skipped
            }
            resolve();
          });
        }),
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, listenMs));
  for (const socket of sockets) {
    try {
      socket.close();
    } catch {
      // already closed by an error
    }
  }
  return replies;
}

function decodeAll(replies: { from: string; data: Buffer }[]): ReceivedPacket[] {
  const packets: ReceivedPacket[] = [];
  for (const { from, data } of replies) {
    try {
      const packet = dnsPacket.decode(data);
      if (packet.type === "response") packets.push({ from, packet });
    } catch {
      // not a DNS reply we can read
    }
  }
  return packets;
}

async function scanMdns(localAddresses: string[], seenAtMs: number): Promise<DeviceIdentity[]> {
  const first = decodeAll(
    await askAndCollect(localAddresses, MDNS_ADDRESS, MDNS_PORT, [mdnsQuery()], LISTEN_MS),
  );
  // Second round: types only the enumeration revealed, and the SRV/TXT/A records
  // a responder left out of its first answer.
  if (first.length === 0) return [];
  // Second round: types only the enumeration revealed, and the SRV/TXT/A records
  // a responder left out of its first answer.
  const extraTypes = enumeratedTypes(first);
  const records = first.flatMap(({ packet }) => [
    ...(packet.answers ?? []),
    ...(packet.additionals ?? []),
  ]);
  const has = (type: string) =>
    new Set(
      records.filter((record) => record.type === type).map((record) => record.name.toLowerCase()),
    );
  const withSrv = has("SRV");
  const withTxt = has("TXT");
  const resolvedHosts = has("A");
  const instancesToAsk = [
    ...new Set(
      records
        .flatMap((record) =>
          record.type === "PTR" && typeof record.data === "string" ? [record.data] : [],
        )
        .filter(
          (name) =>
            splitInstance(name) &&
            (!withSrv.has(name.toLowerCase()) || !withTxt.has(name.toLowerCase())),
        ),
    ),
  ].slice(0, 60);
  const hostsToAsk = [
    ...new Set(
      records
        .flatMap((record) => (record.type === "SRV" ? [record.data.target] : []))
        .filter((host) => !resolvedHosts.has(host.toLowerCase())),
    ),
  ];
  const followUps: Buffer[] = [];
  if (extraTypes.length > 0) followUps.push(mdnsQuery(extraTypes.slice(0, 30)));
  // Small batches: a legacy-unicast reply must fit one datagram.
  for (let index = 0; index < instancesToAsk.length; index += 6)
    followUps.push(followUpQuery(instancesToAsk.slice(index, index + 6), []));
  for (let index = 0; index < hostsToAsk.length; index += 10)
    followUps.push(followUpQuery([], hostsToAsk.slice(index, index + 10)));
  if (followUps.length === 0) return identitiesFromPackets(first, seenAtMs);
  const second = decodeAll(
    await askAndCollect(localAddresses, MDNS_ADDRESS, MDNS_PORT, followUps, LISTEN_MS),
  );
  return identitiesFromPackets([...first, ...second], seenAtMs);
}

async function fetchDescription(location: string): Promise<string | undefined> {
  try {
    const response = await fetch(location, { signal: AbortSignal.timeout(DESCRIPTION_TIMEOUT_MS) });
    if (!response.ok || !response.body) return undefined;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_DESCRIPTION_BYTES) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } catch {
    return undefined;
  }
}

async function scanSsdp(localAddresses: string[], seenAtMs: number): Promise<DeviceIdentity[]> {
  const replies = await askAndCollect(
    localAddresses,
    SSDP_ADDRESS,
    SSDP_PORT,
    [Buffer.from(SSDP_SEARCH)],
    LISTEN_MS,
  );
  const locations = new Map<string, string>();
  for (const { from, data } of replies) {
    const location = ssdpLocation(data.toString("utf8"), from);
    if (location && !locations.has(from)) locations.set(from, location);
  }
  const identities = await Promise.all(
    [...locations].slice(0, MAX_DESCRIPTIONS).map(async ([address, location]) => {
      const xml = await fetchDescription(location);
      return xml ? identityFromDescription(address, xml, seenAtMs) : undefined;
    }),
  );
  return identities.filter((identity): identity is DeviceIdentity => identity !== undefined);
}

/** Every device that announced itself, one entry per IPv4 address. */
export async function scanLan(
  nowMs = Date.now(),
  localAddresses = lanAddresses(),
): Promise<DeviceIdentity[]> {
  if (localAddresses.length === 0) return [];
  const [mdns, ssdp] = await Promise.all([
    scanMdns(localAddresses, nowMs).catch(() => []),
    scanSsdp(localAddresses, nowMs).catch(() => []),
  ]);
  const merged = new Map(mdns.map((identity) => [identity.ipAddress, identity]));
  for (const identity of ssdp) {
    const existing = merged.get(identity.ipAddress);
    merged.set(identity.ipAddress, existing ? mergeIdentities(existing, identity) : identity);
  }
  return [...merged.values()];
}

/**
 * Keeps what the scans found, refreshed every fifteen minutes. A device that
 * stops answering is kept for a day — phones sleep, printers power down — so its
 * name does not vanish from the list between scans.
 */
export class DeviceIdentityStore {
  private identities = new Map<string, DeviceIdentity>();

  constructor(private readonly keepMs = 24 * 3_600_000) {}

  update(found: DeviceIdentity[], nowMs: number): void {
    for (const identity of found) {
      const previous = this.identities.get(identity.ipAddress);
      // A device at an address another device held before (a new DHCP lease) is
      // a new device: the fresh report replaces the old one outright.
      this.identities.set(
        identity.ipAddress,
        previous && previous.name === identity.name
          ? mergeIdentities(identity, previous)
          : identity,
      );
    }
    for (const [address, identity] of this.identities) {
      if (nowMs - identity.seenAtMs > this.keepMs) this.identities.delete(address);
    }
  }

  all(): DeviceIdentity[] {
    return [...this.identities.values()];
  }
}
