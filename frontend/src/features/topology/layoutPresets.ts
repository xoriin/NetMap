import type { Device, DeviceLiveStatus, Site, TopologyGraph, TopologyPreset } from "../../api/client";
import { deviceHealth } from "../../utils/deviceHealth";
import { groupId } from "../../utils/topology";

export const presets = {
  hierarchy: "Hierarchy",
  vlan: "VLAN",
  location: "Location",
  subnet: "Subnet",
  type: "Device type",
  health: "Health snapshot",
};

const healthLabels = {
  online: "Healthy", offline: "Unhealthy", warning: "Warning",
  paused: "Paused", disabled: "Disabled", unknown: "Unknown",
};

// Freeze membership alongside coordinates. Polling can update badges without
// stretching a box across the map when one of its members changes state.
export function snapshotPreset(
  key: keyof typeof presets, devices: Device[], sites: Site[], statuses: Map<number, DeviceLiveStatus>,
): TopologyPreset | undefined {
  if (key === "hierarchy") return undefined;
  const locations = new Map(sites.map(site => [site.id, site.display_name || site.name]));
  const category = (d: Device): string => {
    switch (key) {
      case "location": return d.site_id == null ? "Unassigned" : locations.get(d.site_id) || `Site ${d.site_id}`;
      case "vlan": return d.vlan_id?.trim() || "Unassigned";
      case "subnet": return d.subnet?.trim() || "Unassigned";
      case "type": return d.device_type?.trim() || "Unassigned";
      case "health": return healthLabels[deviceHealth(d, { observed: statuses.get(d.id)?.status })];
    }
  };

  const labels: Record<number, string> = {};
  const used = new Set<string>();
  const names = new Map<string, string>();
  for (const d of devices) {
    const value = category(d);
    // The canvas slug strips punctuation and non-ASCII characters.
    const identity = key === "location" ? String(d.site_id) : value;
    let name = names.get(identity);
    if (!name) {
      const base = key === "vlan" ? `VLAN ${value}` : `${presets[key]} · ${value}`;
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
  return value;
}
