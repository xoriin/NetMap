import type { Device, Relationship } from "../../../src/api/client";
import { composeRelationshipNotes } from "../../../src/utils/relationship";
import { mockDevice, mockRelationship } from "./api-mocks";

type Row = [name: string, group: string, type: string, ip: string];

function build(rows: Row[], links: [string, string, string?][]) {
  const devices = rows.map(([name, group, type, ip], i) => mockDevice({ id: i + 1, display_name: name, hostname: name, topology_group: group, device_type: type, icon: type as never, ip_address: ip })) as Device[];
  const id = (name: string) => devices.find((d) => d.display_name === name)!.id;
  const relationships = links.map(([a, b, label], i) => mockRelationship({ id: i + 1, source_device_id: id(a), target_device_id: id(b), relationship_type: label ?? "link", link_speed_mbps: 1000 })) as Relationship[];
  return { devices, relationships, id };
}

/** The demo network shown in the README. */
export const readmeMap = build([
  ["Core Router", "Core", "router", "10.20.0.1"], ["Firewall", "Core", "firewall", "10.20.0.2"], ["Core Switch A", "Core", "switch", "10.20.0.3"], ["Core Switch B", "Core", "switch", "10.20.0.4"],
  ["Reverse Proxy", "DMZ", "server", "10.20.50.10"], ["Mail Relay", "DMZ", "server", "10.20.50.20"],
  ["Branch Router", "Branch", "router", "10.30.0.1"], ["Branch Switch", "Branch", "switch", "10.30.0.2"], ["Branch AP", "Branch", "wireless", "10.30.0.11"],
  ["Server Switch", "Servers", "switch", "10.20.10.2"], ["Hypervisor 01", "Servers", "server", "10.20.10.11"], ["Hypervisor 02", "Servers", "server", "10.20.10.12"], ["NAS-01", "Servers", "nas", "10.20.10.20"], ["Backup Server", "Servers", "server", "10.20.10.40"],
  ["WLAN Controller", "Wireless", "wireless", "10.20.20.2"], ["AP Reception", "Wireless", "wireless", "10.20.20.11"], ["AP Level 4", "Wireless", "wireless", "10.20.20.12"], ["AP Boardroom", "Wireless", "wireless", "10.20.20.13"],
  ["Office Switch", "Office", "switch", "10.20.30.2"], ["Office Printer", "Office", "printer", "10.20.30.25"], ["Reception PC", "Office", "workstation", "10.20.30.41"], ["VoIP Gateway", "Office", "phone", "10.20.30.5"],
  ["NVR", "Cameras", "camera", "10.20.40.10"], ["Camera Entry", "Cameras", "camera", "10.20.40.21"], ["Camera Car Park", "Cameras", "camera", "10.20.40.22"],
], [
  ["Firewall", "Core Router", "Firewall to Router"], ["Core Router", "Core Switch A", "Router to Switch A"], ["Core Router", "Core Switch B", "Router to Switch B"], ["Core Switch A", "Core Switch B", "Switch A to Switch B"],
  ["Firewall", "Reverse Proxy", "Firewall to Proxy"], ["Firewall", "Mail Relay", "Firewall to Mail"], ["Firewall", "Branch Router", "WAN to Branch"], ["Branch Router", "Branch Switch", "Branch to Branch Switch"], ["Branch Switch", "Branch AP", "Branch Switch to AP"],
  ["Core Switch A", "Server Switch", "Switch A to Servers"], ["Server Switch", "Hypervisor 01", "Servers to PVE-01"], ["Server Switch", "Hypervisor 02", "Servers to PVE-02"], ["Server Switch", "NAS-01", "Servers to NAS"], ["Server Switch", "Backup Server", "Servers to Backup"],
  ["Core Switch A", "WLAN Controller", "Switch A to WLAN"], ["WLAN Controller", "AP Reception", "WLAN to AP"], ["WLAN Controller", "AP Level 4", "WLAN to AP"], ["WLAN Controller", "AP Boardroom", "WLAN to AP"],
  ["Core Switch B", "Office Switch", "Switch B to Office"], ["Office Switch", "Office Printer", "Office to Printer"], ["Office Switch", "Reception PC", "Office to PC"], ["Office Switch", "VoIP Gateway", "Office to VoIP"],
  ["Core Switch B", "NVR", "Switch B to NVR"], ["NVR", "Camera Entry", "NVR to Camera"], ["NVR", "Camera Car Park", "NVR to Camera"],
]);

const range = (count: number, make: (i: number) => Row): Row[] => Array.from({ length: count }, (_, i) => make(i));

/** A large flat VLAN behind one gateway, a small core, and several one-device groups. */
export const busyMap = build([
  ["Server Gateway", "VLAN 20 - Server", "laptop", "10.30.20.1"], ["Access Point Router", "VLAN 20 - Server", "router", "10.30.20.3"],
  ...range(4, (i): Row => [`Rack Switch ${i + 1}`, "VLAN 20 - Server", "switch", `10.30.20.${20 + i}`]),
  ["Side Firewall", "VLAN 20 - Server", "firewall", "10.30.20.109"],
  ...range(3, (i): Row => [`AP ${i + 1}`, "VLAN 20 - Server", "wireless", `10.30.20.${4 + i}`]),
  ...range(40, (i): Row => [`10.30.20.${120 + i}`, "VLAN 20 - Server", "laptop", `10.30.20.${120 + i}`]),
  ...range(5, (i): Row => [`10.30.30.${10 + i}`, "10.30.30.0/24", "laptop", `10.30.30.${10 + i}`]),
  ["OPNsense", "VLAN 10", "router", "10.30.10.1"], ["Edge Firewall", "VLAN 10", "firewall", "10.30.10.2"], ["Main Switch", "VLAN 10", "switch", "10.30.10.3"],
  ["Home Assistant", "Test", "server", "10.9.0.5"], ["proxmox host", "10.0.0.0/8", "laptop", "10.0.0.8"], ["Google", "142.250.0.0", "laptop", "142.250.0.8"], ["Oracle VM", "AWS", "laptop", "10.7.0.8"],
  ...range(18, (i): Row => [`lan-${i + 1}`, "192.168.0.0/24", i < 4 ? "firewall" : "laptop", `192.168.0.${50 + i}`]),
  ["10.30.40.1", "VLAN 40 - IoT", "laptop", "10.30.40.1"], ...range(4, (i): Row => [`test${i + 1}`, "VLAN 40 - IoT", "laptop", `10.30.40.${10 + i}`]), ["Phone", "VLAN 40 - IoT", "phone", "10.30.40.30"],
], [
  ["Server Gateway", "Rack Switch 1"], ["Server Gateway", "Rack Switch 2"], ["Server Gateway", "Rack Switch 3"], ["Server Gateway", "Rack Switch 4"], ["Server Gateway", "Access Point Router"],
  ["Server Gateway", "Main Switch", "Switch to VLAN 20"], ["OPNsense", "Edge Firewall", "Router to Firewall"], ["Edge Firewall", "Main Switch", "Firewall to Switch"],
  ["OPNsense", "Home Assistant", "Router to Cloud"], ["OPNsense", "proxmox host", "Router to Cloud"], ["OPNsense", "Google", "Router to Cloud"], ["OPNsense", "Oracle VM", "Router to Cloud"], ["Main Switch", "10.30.40.1"],
]);

/** Servers and office devices wired straight to the core switches, with no switch of their own. */
export const directMap = build([
  ["Core Router", "Core", "router", "10.20.0.1"], ["Firewall", "Core", "firewall", "10.20.0.2"], ["Core Switch A", "Core", "switch", "10.20.0.3"], ["Core Switch B", "Core", "switch", "10.20.0.4"], ["Hypervisor 01", "Servers", "server", "10.20.10.11"], ["Hypervisor 02", "Servers", "server", "10.20.10.12"], ["NAS-01", "Servers", "nas", "10.20.10.20"], ["App Server", "Servers", "server", "10.20.10.30"], ["Database", "Servers", "server", "10.20.10.31"], ["DNS / DHCP", "Servers", "server", "10.20.10.53"], ["Backup Server", "Servers", "server", "10.20.10.40"], ["WLAN Controller", "Wireless", "wireless", "10.20.20.2"], ["AP Reception", "Wireless", "wireless", "10.20.20.11"], ["AP Level 4", "Wireless", "wireless", "10.20.20.12"], ["AP Boardroom", "Wireless", "wireless", "10.20.20.13"], ["Office Printer", "Office", "printer", "10.20.30.25"], ["Reception PC", "Office", "workstation", "10.20.30.41"], ["VoIP Gateway", "Office", "other", "10.20.30.5"], ["NVR", "Cameras", "camera", "10.20.40.10"], ["Camera Entry", "Cameras", "camera", "10.20.40.21"], ["Camera Car Park", "Cameras", "camera", "10.20.40.22"], ["Reverse Proxy", "DMZ", "server", "10.20.50.10"], ["Mail Relay", "DMZ", "server", "10.20.50.20"], ["Branch Router", "Branch", "router", "10.30.0.1"], ["Branch Switch", "Branch", "switch", "10.30.0.2"], ["Branch AP", "Branch", "wireless", "10.30.0.11"],
], [
  ["Firewall", "Core Router"], ["Core Router", "Core Switch A"], ["Core Router", "Core Switch B"], ["Core Switch A", "Core Switch B"], ["Core Switch A", "Hypervisor 01"], ["Core Switch B", "Hypervisor 02"], ["Core Switch A", "NAS-01"], ["Core Switch A", "App Server"], ["Core Switch B", "Database"], ["Core Switch B", "DNS / DHCP"], ["Core Switch B", "Backup Server"], ["Core Switch A", "WLAN Controller"], ["WLAN Controller", "AP Reception"], ["WLAN Controller", "AP Level 4"], ["WLAN Controller", "AP Boardroom"], ["Core Switch B", "Office Printer"], ["Core Switch B", "Reception PC"], ["Core Switch B", "VoIP Gateway"], ["Core Switch A", "NVR"], ["NVR", "Camera Entry"], ["NVR", "Camera Car Park"], ["Firewall", "Reverse Proxy"], ["Firewall", "Mail Relay"], ["Firewall", "Branch Router"], ["Branch Router", "Branch Switch"], ["Branch Switch", "Branch AP"],
]);

/** The busy map with mixed device types, and links drawn from a whole group rather than one device. */
export const groupLinkMap = (() => {
  const iot: Record<string, string> = { Phone: "10.30.40.2", test3: "10.30.40.3", test4: "10.30.40.4", test1: "10.30.40.5", test2: "10.30.40.6" };
  const devices = busyMap.devices.map((d) => {
    if (iot[d.display_name!]) return { ...d, ip_address: iot[d.display_name!] };
    const last = Number(d.ip_address.split(".")[3]);
    if (d.topology_group !== "VLAN 20 - Server" || last < 120) return d;
    const type = last % 11 === 0 ? "server" : last % 9 === 0 ? "workstation" : "laptop";
    return { ...d, device_type: type, icon: type as never, display_name: last % 13 === 0 ? `host-${last}` : d.display_name };
  });
  const id = (name: string) => devices.find((d) => d.display_name === name)!.id;
  const groupLink = mockRelationship({ id: 900, source_device_id: id("Side Firewall"), target_device_id: id("test3"), relationship_type: "link", link_speed_mbps: 40000,
    notes: composeRelationshipNotes("group:VLAN 20 - Server", `device:${id("test3")}`, null) }) as Relationship;
  return { devices, relationships: [
    ...busyMap.relationships.map((r) => (r.target_device_id === id("10.30.40.1") ? { ...r, notes: composeRelationshipNotes(`device:${id("Main Switch")}`, "group:VLAN 40 - IoT", null) } : r)),
    groupLink,
  ], id };
})();
