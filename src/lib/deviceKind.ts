// Best-effort guess at a device's form factor from the name it shows in the UI
// (the hostname it reports, or its vendor when it reports none).
//
// The MAC vendor (OUI) gives the brand but not the shape — an Apple OUI is on a
// Mac, an iPhone, an iPad and a Watch alike — so the name is the only signal that
// distinguishes them, and only when it carries a type word. A user may rename a
// device to a single word ("TV", "PS5", "Console", "Phone"), so matching works on
// whole-word tokens as well as substrings; a blank or opaque name (a bare MAC, a
// random hostname) carries nothing and falls back to a generic glyph.

export type DeviceKind =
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
  | "smartHome"
  | "unknown";

// Most-specific first — "Galaxy Watch"/"Galaxy Tab" must beat the "galaxy" phone
// hint, "Apple TV" must beat "apple".
//
// `tokens` match a whole word, so a rename to "TV" or "PS5" resolves. `text`
// matches anywhere, which is what catches a multi-word brand ("apple tv") or a
// name run together ("iPhone15" is a single token, so only the substring finds
// it). A `text` entry must therefore be distinctive enough to never appear inside
// an unrelated name: "iphone" and "xiaomi" are safe, a short generic word like
// "phone" or "vivo" is not — it would claim "headphones" and "VivoBook". Those
// stay tokens only. Consoles likewise match "nintendo", not the word "switch",
// which on a network panel is more often a switch.
const KIND_RULES: { kind: DeviceKind; tokens: string[]; text: string[] }[] = [
  { kind: "watch", tokens: ["watch"], text: ["applewatch", "apple watch", "galaxy watch"] },
  {
    kind: "tablet",
    tokens: ["ipad", "tablet", "kindle"],
    text: ["ipad", "galaxy tab", "surface pro"],
  },
  {
    kind: "tv",
    tokens: ["tv", "roku", "chromecast", "firestick", "shield", "appletv"],
    text: [
      "apple tv",
      "apple-tv",
      "fire tv",
      "firetv",
      "chromecast",
      "roku",
      "nvidia shield",
      "bravia",
      "vizio",
      "webos",
      "smart tv",
      "smarttv",
      "google tv",
    ],
  },
  // Bose and HP's "Envy" stay out: both brands also make headphones and laptops.
  {
    kind: "printer",
    tokens: ["printer", "officejet", "deskjet", "laserjet", "pixma", "ecotank"],
    text: ["printer", "officejet", "deskjet", "laserjet", "pixma", "ecotank", "workforce"],
  },
  {
    kind: "camera",
    tokens: ["camera", "doorbell", "webcam", "ipcam"],
    text: ["camera", "doorbell", "wyze", "arlo", "reolink", "blink"],
  },
  {
    kind: "speaker",
    tokens: ["speaker", "sonos", "echo", "homepod", "soundbar"],
    text: ["sonos", "homepod", "soundbar", "echo dot", "echo-dot", "nest mini", "nest audio"],
  },
  {
    kind: "smartHome",
    tokens: ["plug", "thermostat", "outlet", "roomba", "vacuum", "garage"],
    text: ["smart plug", "smartplug", "thermostat", "ecobee", "roomba", "myq", "esp_", "esp-"],
  },
  // Ahead of "console" — a rename like "Console Lamp" is a lamp near a console,
  // not the console itself.
  {
    kind: "light",
    tokens: ["lamp", "light", "led"],
    text: [],
  },
  {
    kind: "console",
    tokens: ["console", "ps5", "ps4", "ps3", "xbox", "playstation"],
    text: ["playstation", "nintendo", "xbox", "steam deck", "steamdeck"],
  },
  {
    kind: "phone",
    tokens: [
      "phone",
      "iphone",
      "android",
      "pixel",
      "galaxy",
      "oneplus",
      "oppo",
      "vivo",
      "moto",
      "nokia",
    ],
    text: [
      "iphone",
      "android",
      "pixel",
      "oneplus",
      "xiaomi",
      "redmi",
      "huawei",
      "oppo",
      "motorola",
      "nokia",
    ],
  },
  {
    kind: "laptop",
    tokens: ["laptop", "macbook", "notebook", "thinkpad", "chromebook", "xps"],
    text: [
      "macbook",
      "laptop",
      "notebook",
      "thinkpad",
      "chromebook",
      "zenbook",
      "ideapad",
      "spectre",
      "elitebook",
    ],
  },
  {
    kind: "desktop",
    tokens: ["imac", "desktop", "pc", "workstation", "macmini", "macstudio"],
    text: [
      "imac",
      "mac mini",
      "mac-mini",
      "macmini",
      "mac studio",
      "macstudio",
      "desktop",
      "workstation",
    ],
  },
];

/**
 * Makers that build one kind of device, so the brand alone says what it is.
 *
 * Only single-purpose makers belong here. Apple, Samsung, Google, Amazon and HP
 * build phones and laptops and speakers and TVs alike, so their brand says nothing
 * about the shape and they are deliberately absent. Patterns match the whole
 * maker name from the IEEE registry (public/oui.json), anchored so a short brand
 * cannot claim an unrelated company ("tcl" is inside "NETCLEUS Systems").
 */
const VENDOR_RULES: { kind: DeviceKind; vendors: RegExp }[] = [
  {
    kind: "printer",
    vendors:
      /^(brother industries|seiko epson|canon\b|lexmark|xerox\b|kyocera document|ricoh company)/i,
  },
  {
    kind: "camera",
    vendors:
      /^(wyze labs|arlo$|reolink|blink by amazon|hangzhou hikvision|zhejiang dahua|hangzhou ezviz|axis communications)/i,
  },
  { kind: "speaker", vendors: /^(sonos\b|bose$|sound united)/i },
  {
    kind: "tv",
    vendors: /^(roku$|vizio$|tcl$|shenzhen tcl new|tcl king|hisense (visual|electric))/i,
  },
  { kind: "console", vendors: /^(sony interactive|nintendo co|valve$)/i },
  { kind: "light", vendors: /^(signify$|philips lighting|govee$)/i },
  {
    kind: "smartHome",
    vendors:
      /^(espressif|tuya smart|lutron electronics|ecobee$|leviton manufacturing|chengdu meross|the chamberlain group|irobot$|beijing roborock|whirlpool$|ge appliances)/i,
  },
];

/** The kind a single-purpose maker's name implies, or "unknown". */
export function kindForVendor(vendor?: string): DeviceKind {
  const name = (vendor ?? "").trim();
  if (name === "") return "unknown";
  return VENDOR_RULES.find((rule) => rule.vendors.test(name))?.kind ?? "unknown";
}

function kindForName(name?: string): DeviceKind {
  const raw = (name ?? "").toLowerCase().trim();
  if (raw === "") return "unknown";
  const tokens = new Set(raw.split(/[^a-z0-9]+/).filter(Boolean));
  for (const rule of KIND_RULES) {
    if (
      rule.tokens.some((token) => tokens.has(token)) ||
      rule.text.some((text) => raw.includes(text))
    ) {
      return rule.kind;
    }
  }
  return "unknown";
}

export interface DeviceKindHints {
  /** What the device announced itself as on the local network (lib/deviceIdentity). */
  announced?: DeviceKind;
  /** Maker from the MAC address's registry entry (lib/macVendor). */
  vendor?: string;
}

/**
 * The device's kind, from the strongest signal that says anything.
 *
 * Its name comes first: a name the user typed is what they say it is, and a
 * hostname with a type word in it ("Living-Room-TV") is the device saying so.
 * Then what it announced on the network, which comes from the device itself.
 * Then its maker, which is a guess, if a good one for a single-purpose brand.
 */
export function classifyDevice(name?: string, hints: DeviceKindHints = {}): DeviceKind {
  const fromName = kindForName(name);
  if (fromName !== "unknown") return fromName;
  if (hints.announced && hints.announced !== "unknown") return hints.announced;
  return kindForVendor(hints.vendor);
}
