// What devices on the home network announced themselves as, read from the
// recorder's /api/device-identities (collector/deviceDiscovery.mts), and how that
// feeds a device's name and kind.
//
// The router reports a device's hostname and a MAC whose last half it masks, so
// the most it gives up is a maker. A device's own announcement can say far more:
// "Living Room TV", "Apple TV (AppleTV11,1)", "HP OfficeJet Pro 9010 series".
// Joined to the router's list by IPv4 address, which both carry.

import { classifyDevice, type DeviceKind } from "./deviceKind";

export interface DeviceIdentity {
  ipAddress: string;
  name?: string;
  model?: string;
  manufacturer?: string;
  kind?: Exclude<DeviceKind, "unknown">;
  services: string[];
  seenAtMs: number;
}

/** What kind of device an announcement describes, or "unknown". An explicit kind
 *  wins; otherwise its model and name are read the way a hostname is, then its maker. */
export function announcedKind(identity: DeviceIdentity | undefined): DeviceKind {
  if (!identity) return "unknown";
  if (identity.kind) return identity.kind;
  return classifyDevice(`${identity.model ?? ""} ${identity.name ?? ""}`, {
    vendor: identity.manufacturer,
  });
}

/** The model line for a device's details, with its maker in front when the model
 *  does not already say it ("Roku · Roku Ultra 4800X", not "Apple · Apple TV …"). */
export function describeModel(identity: DeviceIdentity | undefined): string | undefined {
  if (!identity?.model) return undefined;
  const { model, manufacturer } = identity;
  if (!manufacturer || model.toLowerCase().includes(manufacturer.toLowerCase())) return model;
  return `${manufacturer} ${model}`;
}

export function identitiesByAddress(identities: DeviceIdentity[]): Map<string, DeviceIdentity> {
  return new Map(identities.map((identity) => [identity.ipAddress, identity]));
}
