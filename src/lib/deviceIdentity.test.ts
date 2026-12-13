import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import { announcedKind, describeModel, type DeviceIdentity } from "./deviceIdentity";
import { deviceSubtitle, displayName } from "../components/network/networkFormat";

const t = ((key: string) => key) as unknown as TFunction;
const identity = (overrides: Partial<DeviceIdentity>): DeviceIdentity => ({
  ipAddress: "192.168.1.30",
  services: [],
  seenAtMs: 0,
  ...overrides,
});

describe("announcedKind", () => {
  it("takes an explicit kind first", () => {
    expect(announcedKind(identity({ kind: "printer", model: "Chromecast" }))).toBe("printer");
  });

  it("reads the model and name the way a hostname is read", () => {
    expect(announcedKind(identity({ model: "Chromecast with Google TV" }))).toBe("tv");
    expect(announcedKind(identity({ name: "Kitchen Sonos" }))).toBe("speaker");
  });

  it("falls back to an announced single-purpose maker", () => {
    expect(announcedKind(identity({ manufacturer: "Roku", model: "4800X" }))).toBe("tv");
  });

  it("says nothing for nothing", () => {
    expect(announcedKind(undefined)).toBe("unknown");
    expect(announcedKind(identity({}))).toBe("unknown");
  });
});

describe("describeModel", () => {
  it("puts the maker in front only when the model leaves it out", () => {
    expect(describeModel(identity({ manufacturer: "Roku", model: "Ultra 4800X" }))).toBe(
      "Roku Ultra 4800X",
    );
    expect(describeModel(identity({ manufacturer: "Roku", model: "Roku Ultra" }))).toBe(
      "Roku Ultra",
    );
    expect(describeModel(identity({ model: "Chromecast" }))).toBe("Chromecast");
    expect(describeModel(identity({ manufacturer: "Apple" }))).toBeUndefined();
  });
});

describe("naming a device from what it announced", () => {
  const client = { name: "HP1F2E3D", ipAddress: "192.168.1.50", macAddress: "00:11:22:XX:XX:XX" };

  it("prefers the announced name to the router's hostname", () => {
    expect(displayName(client, t, identity({ name: "Office Printer" }))).toBe("Office Printer");
  });

  it("never overrides the user's own rename", () => {
    expect(
      displayName({ ...client, givenName: "Upstairs" }, t, identity({ name: "Office Printer" })),
    ).toBe("Upstairs");
  });

  it("is unchanged when the device announced nothing", () => {
    expect(displayName(client, t)).toBe("HP1F2E3D");
    // As before this change: the hostname, then the maker if the registry knows it.
    expect(deviceSubtitle(client, t)).toBe("HP1F2E3D");
  });

  it("keeps the hostname in the subtitle beside the announced model", () => {
    expect(
      deviceSubtitle(
        client,
        t,
        identity({ name: "Office Printer", model: "HP OfficeJet Pro 9010 series" }),
      ),
    ).toBe("HP1F2E3D · HP OfficeJet Pro 9010 series");
  });
});
