import type { Device, Relationship, RelationshipPayload } from "../../api/client";
import { deviceLabel } from "../../utils/format";
import { groupRepresentativeDeviceId } from "../../utils/sort";
import { composeRelationshipNotes } from "../../utils/relationship";
import { readJson, writeJson } from "../../utils/storage";

export type LinkDefaults = { speed: number | null; type: string };

export type LinkEndpoint = { endpoint: string; deviceId: number; label: string };

export const LINK_SPEED_OPTIONS: { label: string; value: number | null }[] = [
  { label: "Unspecified", value: null },
  { label: "10 Mbps", value: 10 },
  { label: "100 Mbps", value: 100 },
  { label: "1 Gbps", value: 1000 },
  { label: "2.5 Gbps", value: 2500 },
  { label: "10 Gbps", value: 10_000 },
  { label: "25 Gbps", value: 25_000 },
  { label: "40 Gbps", value: 40_000 },
  { label: "100 Gbps", value: 100_000 },
];

export const QUICK_LINK_SPEEDS: { label: string; value: number | null }[] = [
  { label: "—", value: null },
  { label: "100M", value: 100 },
  { label: "1G", value: 1000 },
  { label: "2.5G", value: 2500 },
  { label: "10G", value: 10_000 },
  { label: "25G", value: 25_000 },
  { label: "40G", value: 40_000 },
  { label: "100G", value: 100_000 },
];

const linkDefaultsKey = (userId: number) => `netmap.link-defaults.${userId}`;

export function readLinkDefaults(userId: number): LinkDefaults {
  const saved = readJson<Partial<Record<keyof LinkDefaults, unknown>>>(linkDefaultsKey(userId));
  const speed = LINK_SPEED_OPTIONS.find((option) => option.value === saved?.speed)?.value ?? null;
  return { speed, type: typeof saved?.type === "string" && saved.type.trim() ? saved.type.slice(0, 80) : "link" };
}

export function saveLinkDefaults(userId: number, defaults: LinkDefaults): void {
  writeJson(linkDefaultsKey(userId), defaults);
}

export function resolveLinkEndpoint(endpoint: string, devices: Device[]): LinkEndpoint | null {
  if (endpoint.startsWith("device:")) {
    const deviceId = Number(endpoint.slice("device:".length));
    const device = devices.find((d) => d.id === deviceId);
    return device ? { endpoint, deviceId, label: deviceLabel(device) } : null;
  }
  if (endpoint.startsWith("group:")) {
    const groupName = endpoint.slice("group:".length);
    const deviceId = groupRepresentativeDeviceId(devices, groupName);
    return deviceId !== null ? { endpoint, deviceId, label: groupName } : null;
  }
  return null;
}

export function findExistingLink(relationships: Relationship[], aDeviceId: number, bDeviceId: number): Relationship | undefined {
  return relationships.find(
    (r) =>
      (r.source_device_id === aDeviceId && r.target_device_id === bDeviceId) ||
      (r.source_device_id === bDeviceId && r.target_device_id === aDeviceId),
  );
}

export function quickLinkPayload(source: LinkEndpoint, target: LinkEndpoint, defaults: LinkDefaults): RelationshipPayload {
  return {
    source_device_id: source.deviceId,
    target_device_id: target.deviceId,
    relationship_type: defaults.type.trim() || "link",
    allow_outbound: true,
    allow_inbound: true,
    notes: composeRelationshipNotes(source.endpoint, target.endpoint, null),
    link_speed_mbps: defaults.speed,
  };
}
