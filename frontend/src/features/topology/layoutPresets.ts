import type { Device, DeviceLiveStatus, Site, TopologyGraph, TopologyGroup, TopologyPreset } from "../../api/client";
import { deviceHealth } from "../../utils/deviceHealth";
import { formatDeviceTypeLabel } from "../../utils/format";
import { groupId, sanitizeTopologyLayoutPositions } from "../../utils/topology";

export const presets = {
  hierarchy: "Hierarchy",
  vlan: "VLAN",
  location: "Location",
  subnet: "Subnet",
  type: "Device type",
  health: "Health",
};

export type PresetKey = keyof typeof presets;

const healthLabels = {
  online: "Healthy", offline: "Unhealthy", warning: "Warning",
  paused: "Paused", disabled: "Disabled", unknown: "Unknown",
};

/** The /24 (IPv4) or /64 (IPv6) an address sits in, as the server works it out. */
function subnetOf(address: string): string | null {
  const v4 = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(address);
  if (v4) return `${v4[1]}.0/24`;
  if (!address.includes(":")) return null;
  const [head, tail] = address.toLowerCase().split("::");
  const start = head ? head.split(":") : [];
  const end = tail ? tail.split(":") : [];
  const parts = tail === undefined ? start : [...start, ...Array(Math.max(0, 8 - start.length - end.length)).fill("0"), ...end];
  return `${parts.slice(0, 4).join(":")}::/64`;
}

// Freeze membership alongside coordinates. Polling can update badges without
// stretching a box across the map when one of its members changes state.
export function snapshotPreset(
  key: keyof typeof presets, devices: Device[], sites: Site[], groups: TopologyGroup[], statuses: Map<number, DeviceLiveStatus>,
): TopologyPreset | undefined {
  if (key === "hierarchy") return undefined;
  const locations = new Map(sites.map(site => [site.id, site.display_name || site.name]));
  // VLAN 0 means "no VLAN".
  const vlans = new Map(groups.map(group => [group.id, group.vlan_id?.trim() === "0" ? "" : group.vlan_id?.trim()]));
  const box = (d: Device): string => {
    switch (key) {
      case "location": return d.site_id == null ? "No location" : locations.get(d.site_id) || `Site ${d.site_id}`;
      case "vlan": {
        const vlan = d.vlan_id?.trim() || vlans.get(d.topology_group_id ?? -1);
        return vlan ? `VLAN ${vlan}` : "No VLAN";
      }
      case "subnet": return d.subnet?.trim() || subnetOf(d.ip_address?.trim() ?? "") || "No subnet";
      case "type": return d.device_type?.trim() ? formatDeviceTypeLabel(d.device_type.trim()) : "No type";
      case "health": return healthLabels[deviceHealth(d, { observed: statuses.get(d.id)?.status })];
    }
  };

  const labels: Record<number, string> = {};
  const used = new Set<string>();
  const names = new Map<string, string>();
  for (const d of devices) {
    const base = box(d);
    // The canvas slug strips punctuation and non-ASCII characters.
    const identity = key === "location" ? String(d.site_id) : base;
    let name = names.get(identity);
    if (!name) {
      name = base;
      for (let i = 2; used.has(groupId(name)); i++) name = `${base} (${i})`;
      used.add(groupId(name));
      names.set(identity, name);
    }
    labels[d.id] = name;
  }
  return { key, labels };
}

export function presetGraph(graph: TopologyGraph, preset?: TopologyPreset): TopologyGraph {
  if (!preset) return graph;
  return {
    ...graph,
    devices: graph.devices.map(d => ({
      ...d, topology_group: preset.labels[d.id] ?? "New devices",
    })),
  };
}

// Shared layouts can originate from older clients or another account.
export function validPreset(value?: TopologyPreset) {
  if (!value || !Object.prototype.hasOwnProperty.call(presets, value.key) || !value.labels ||
      typeof value.labels !== "object" || Array.isArray(value.labels) ||
      !Object.values(value.labels).every(name => typeof name === "string" && name.length > 0)) return undefined;
  const { key, labels, original } = value;
  if (!original || typeof original !== "object" || !original.positions || typeof original.positions !== "object") return { key, labels };
  return { key, labels, original: {
    positions: sanitizeTopologyLayoutPositions(original.positions),
    groups: original.groups && typeof original.groups === "object" ? original.groups : {},
    hiddenGroupNames: Array.isArray(original.hiddenGroupNames) ? original.hiddenGroupNames.filter(name => typeof name === "string") : [],
    showGroupZones: original.showGroupZones !== false,
  } };
}
