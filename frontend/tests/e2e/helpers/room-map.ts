import { mockDevice, mockRelationship } from "./api-mocks";

const list: [string, string, string, string][] = [
  ["OPNsense", "VLAN 10", "router", "10.0.10.1"], ["Firewall", "VLAN 10", "firewall", "10.0.10.2"], ["Switch", "VLAN 10", "switch", "10.0.10.3"],
  ["Home Assistant", "Test", "server", "10.0.30.5"], ["proxmox host", "10.30.20.0", "server", "10.30.20.4"], ["Google", "142.250.0.0", "server", "142.250.1.1"],
  ["Oracle VM", "AZ Cloud", "server", "140.1.1.7"], ["NAS", "VLAN 20", "server", "10.0.20.5"], ["Plex", "VLAN 20", "server", "10.0.20.6"], ["Backup", "VLAN 20", "server", "10.0.20.7"],
];
export const roomDevices = list.map(([hostname, topology_group, type, ip_address], i) => mockDevice({ id: i + 1, hostname, topology_group, device_type: type, icon: type, ip_address }));
export const roomLinks = ([[1, 2, "Router to Firewall"], [2, 3, "Firewall to Switch"], [1, 4, "Router to Cloud"], [5, 1, "Router to Cloud"], [1, 6, "Router to Cloud"], [1, 7, "Router to Cloud"], [3, 8, "Switch to VLAN 20"]] as const)
  .map(([a, b, relationship_type], i) => mockRelationship({ id: i + 1, source_device_id: a, target_device_id: b, relationship_type, link_speed_mbps: 2500 }));
