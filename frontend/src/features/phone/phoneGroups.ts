import type { Device, Relationship, TopologyGroup } from "../../api/client";
import { deviceHealth } from "../../utils/deviceHealth";
import { groupChipFor, resolveEntityColor } from "../../utils/entityColor";
import { compareGroupLabels } from "../../utils/sort";

export type PhoneGroup = { name: string; label: string; color: string; devices: Device[]; down: number; value: string };

export function phoneGroups(devices: Device[], groups: TopologyGroup[]): PhoneGroup[] {
  const members = new Map<string, Device[]>();
  for (const device of devices) members.set(device.topology_group, [...(members.get(device.topology_group) ?? []), device]);
  return [...members].map(([name, list]) => {
    const chip = groupChipFor(list[0], groups);
    const down = list.filter((device) => deviceHealth(device) === "offline").length;
    const up = list.filter((device) => deviceHealth(device) === "online").length;
    return {
      name, label: chip?.label ?? name, color: resolveEntityColor(chip?.color, chip?.key ?? name), devices: list, down,
      value: down ? `${down} down of ${list.length}` : up === list.length ? `${up} up` : `${up} of ${list.length} up`,
    };
  }).sort((a, b) => compareGroupLabels(a.label, b.label));
}

export type GroupLink = { id: number; from: Device; to: Device; speed: number | null };

/** Links that leave a group, seen from that group's side. */
export function linksOut(name: string, devices: Device[], relationships: Relationship[]): GroupLink[] {
  const byId = new Map(devices.map((device) => [device.id, device]));
  return relationships.flatMap((link) => {
    const source = byId.get(link.source_device_id), target = byId.get(link.target_device_id);
    if (!source || !target || source.topology_group === target.topology_group) return [];
    const [from, to] = source.topology_group === name ? [source, target] : [target, source];
    return from.topology_group === name ? [{ id: link.id, from, to, speed: link.link_speed_mbps ?? null }] : [];
  });
}
