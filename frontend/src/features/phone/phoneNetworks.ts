import type { Device, IpamSubnet, TopologyGroup } from "../../api/client";
import { resolveEntityColor } from "../../utils/entityColor";
import { compareGroupLabels } from "../../utils/sort";

/** An address range, a VLAN or group, or both when they describe the same network. */
export type PhoneNetwork = { key: string; name: string; color: string; vlan: string | null; range: string | null; subnet: IpamSubnet | null; group: TopologyGroup | null };

const groupName = (group: TopologyGroup) => group.display_name || group.name;
const ranges = (group: TopologyGroup) => (group.ip_range ?? "").split(/[\s,;|]+/).filter(Boolean);

export function phoneNetworks(subnets: IpamSubnet[], groups: TopologyGroup[]): PhoneNetwork[] {
  const used = new Set<number>();
  const color = (group: TopologyGroup | null | undefined) => group ? resolveEntityColor(group.color, group.name) : "var(--nm-text-faint)";
  const fromSubnets = subnets.map((subnet) => {
    const group = groups.find((item) => ranges(item).includes(subnet.cidr)) ?? groups.find((item) => subnet.vlan_id && item.vlan_id === subnet.vlan_id) ?? null;
    if (group) used.add(group.id);
    return { key: `subnet-${subnet.id}`, name: subnet.name, color: color(group), vlan: subnet.vlan_id ?? group?.vlan_id ?? null, range: subnet.cidr, subnet, group };
  });
  const fromGroups = groups.filter((group) => !used.has(group.id)).map((group) => ({
    key: `group-${group.id}`, name: groupName(group), color: color(group), vlan: group.vlan_id, range: group.ip_range, subnet: null, group,
  }));
  return [...fromSubnets, ...fromGroups].sort((a, b) => compareGroupLabels(a.name, b.name));
}

const v4 = (value: string) => {
  const parts = value.split(".").map(Number);
  return parts.length === 4 && parts.every((part) => part >= 0 && part <= 255) ? parts.reduce((total, part) => total * 256 + part, 0) : null;
};

function inRange(address: string, cidr: string): boolean {
  const [base, bits] = cidr.split("/");
  const ip = v4(address), start = v4(base);
  if (ip === null || start === null) return false;
  const size = 2 ** (32 - Number(bits ?? 32));
  return Math.floor(ip / size) === Math.floor(start / size);
}

export function networkDevices({ subnet, group }: PhoneNetwork, devices: Device[]): Device[] {
  const cidrs = subnet ? [subnet.cidr] : group ? ranges(group) : [];
  return devices.filter((device) => (group && (device.topology_group_id === group.id || device.topology_group === group.name || device.topology_group === groupName(group)))
    || cidrs.some((cidr) => device.subnet === cidr || inRange(device.ip_address, cidr)));
}
