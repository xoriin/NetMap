import { expect, test } from "@playwright/test";
import { arrangeTopologyGroups } from "../../src/utils/groupArrange";
import { layoutGroupDevices } from "../../src/utils/groupTree";
import { busyMap, directMap, groupLinkMap, readmeMap } from "./helpers/arrange-maps";

type Map = typeof readmeMap;
type Point = { x: number; y: number };
const cache = new WeakMap<Map, ReturnType<typeof arrangeTopologyGroups>>();
let aspect = 1.75;

function arrange(map: Map, gateways: Record<string, string> = {}) {
  const known = cache.get(map);
  if (known) return known;
  const result = arrangeTopologyGroups({
    devices: map.devices, relationships: map.relationships, visibleDeviceIds: new Set(map.devices.map((d) => d.id)),
    positions: Object.fromEntries(map.devices.map((d, i) => [`device-${d.id}`, { x: i * 10, y: 0 }])),
    hitSize: () => 62, groupStyle: (name) => ({ spacingScale: 1.2, radial: false, gateway: gateways[name] ?? null }), aspect,
  });
  cache.set(map, result);
  return result;
}

const at = (map: Map, name: string) => arrange(map).positions[`device-${map.id(name)}`];
const members = (map: Map, group: string) => map.devices.filter((d) => d.topology_group === group);
const linkedInside = (map: Map) => map.relationships.map((r) => [r.source_device_id, r.target_device_id].map((id) => map.devices.find((d) => d.id === id)!)).filter(([a, b]) => a.topology_group === b.topology_group);

for (const [map, heads] of [
  [readmeMap, { Core: "Firewall", Branch: "Branch Router", Servers: "Server Switch", Wireless: "WLAN Controller", Office: "Office Switch", Cameras: "NVR" }],
  [busyMap, { "VLAN 20 - Server": "Server Gateway", "VLAN 40 - IoT": "10.30.40.1" }],
] as [Map, Record<string, string>][]) {
  for (const [group, head] of Object.entries(heads)) {
    test(`${head} stands alone at the top of ${group}`, () => {
      const top = at(map, head);
      const others = members(map, group).filter((d) => d.display_name !== head).map((d) => at(map, d.display_name!));
      expect(Math.min(...others.map((p) => p.y))).toBeGreaterThan(top.y + 80);
      const xs = [top, ...others].map((p) => p.x);
      expect(Math.abs(top.x - (Math.min(...xs) + Math.max(...xs)) / 2)).toBeLessThan((Math.max(...xs) - Math.min(...xs)) / 4 + 1);
    });
  }
}

test("each step of a chain sits below the one it hangs off", () => {
  for (const chain of [["Firewall", "Core Router", "Core Switch A"], ["Branch Router", "Branch Switch", "Branch AP"]]) {
    const ys = chain.map((name) => at(readmeMap, name).y);
    expect(ys[1]).toBeGreaterThan(ys[0]);
    expect(ys[2]).toBeGreaterThan(ys[1]);
  }
  expect(at(readmeMap, "Core Switch A").y).toBe(at(readmeMap, "Core Switch B").y);
});

test("the groups fed by the core switches sit below Core", () => {
  const floor = Math.max(...members(readmeMap, "Core").map((d) => at(readmeMap, d.display_name!).y));
  for (const name of ["Server Switch", "WLAN Controller", "Office Switch", "NVR"]) expect(at(readmeMap, name).y).toBeGreaterThan(floor);
});

for (const [name, map] of [["README", readmeMap], ["busy", busyMap]] as const) {
  test(`link labels inside groups do not cover each other on the ${name} map`, () => {
    const labels = linkedInside(map).map(([a, b]) => {
      const [p, q] = [at(map, a.display_name!), at(map, b.display_name!)];
      return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    });
    const clashes = labels.flatMap((a, i) => labels.slice(i + 1).filter((b) => Math.abs(a.x - b.x) < 86 && Math.abs(a.y - b.y) < 52));
    expect(clashes).toEqual([]);
  });

  test(`links and their labels stay clear of other devices in the group on the ${name} map`, () => {
    const hits = map.relationships.flatMap((link) => {
      const [a, b] = [link.source_device_id, link.target_device_id].map((id) => map.devices.find((d) => d.id === id)!);
      const [p, q] = [at(map, a.display_name!), at(map, b.display_name!)];
      const middle = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      return map.devices.filter((d) => d.id !== a.id && d.id !== b.id && [a.topology_group, b.topology_group].includes(d.topology_group)).filter((d) => {
        const spot = at(map, d.display_name!);
        const covered = a.topology_group === b.topology_group && Math.abs(spot.x - middle.x) < 43 + 24 && Math.abs(spot.y - middle.y) < 26 + 24;
        const crossed = Array.from({ length: 200 }, (_, i) => i / 199).some((t) => Math.hypot(p.x + (q.x - p.x) * t - spot.x, p.y + (q.y - p.y) * t - spot.y) < 24);
        return covered || crossed;
      }).map((d) => `${a.display_name} to ${b.display_name} over ${d.display_name}`);
    });
    expect(hits).toEqual([]);
  });

  test(`no device covers another on the ${name} map`, () => {
    const spots = map.devices.map((d) => at(map, d.display_name!));
    expect(spots.flatMap((a, i) => spots.slice(i + 1).filter((b) => Math.hypot(a.x - b.x, a.y - b.y) < 100))).toEqual([]);
  });
}

test("the group's own gateway address decides who leads an unlinked group", () => {
  const devices = members(busyMap, "10.30.30.0/24");
  const places = layoutGroupDevices({ devices, relationships: [], perRow: 3, spacingScale: 1.2, gateway: "10.30.30.12" });
  const lead = places.get(`device-${busyMap.id("10.30.30.12")}`)!;
  for (const device of devices) if (device.ip_address !== "10.30.30.12") expect(places.get(`device-${device.id}`)!.y).toBeGreaterThan(lead.y);
});

test("a plain block of devices reads in number order", () => {
  const list = members(busyMap, "10.30.30.0/24").map((d) => ({ d, spot: at(busyMap, d.display_name!) }))
    .sort((a, b) => a.spot.y - b.spot.y || a.spot.x - b.spot.x).map(({ d }) => d.ip_address);
  expect(list).toEqual(["10.30.30.10", "10.30.30.11", "10.30.30.12", "10.30.30.13", "10.30.30.14"]);
});

test("a large group hanging off a small core sits below it", () => {
  expect(at(busyMap, "Server Gateway").y).toBeGreaterThan(at(busyMap, "Main Switch").y);
});

for (const shape of [1.4, 1.6, 1.9, 2.2]) {
  test(`the hierarchy and clear links hold on a ${shape} wide screen`, () => {
    aspect = shape;
    for (const map of [readmeMap, busyMap]) {
      cache.delete(map);
      const behind = map.relationships.flatMap((link) => {
        const [a, b] = [link.source_device_id, link.target_device_id].map((id) => map.devices.find((d) => d.id === id)!);
        const [p, q] = [at(map, a.display_name!), at(map, b.display_name!)];
        return map.devices.filter((d) => d.id !== a.id && d.id !== b.id).filter((d) => {
          const spot = at(map, d.display_name!);
          return Array.from({ length: 300 }, (_, i) => i / 299).some((t) => Math.hypot(p.x + (q.x - p.x) * t - spot.x, p.y + (q.y - p.y) * t - spot.y) < 24);
        }).map((d) => `${a.display_name} to ${b.display_name} behind ${d.display_name}`);
      });
      expect(behind).toEqual([]);
    }
    for (const name of ["Server Switch", "WLAN Controller", "Office Switch", "NVR"]) expect(at(readmeMap, name).y).toBeGreaterThan(at(readmeMap, "Core Switch A").y);
    expect(at(busyMap, "Server Gateway").y).toBeGreaterThan(at(busyMap, "Main Switch").y);
    for (const map of [readmeMap, busyMap]) cache.delete(map);
    aspect = 1.75;
  });
}

for (const shape of [1.4, 1.6, 1.75, 1.9, 2.2]) {
  test(`links between groups stay out of the links inside them on a ${shape} wide screen`, () => {
    aspect = shape;
    const side = (a: Point, b: Point, c: Point) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    for (const map of [readmeMap, busyMap]) {
      cache.delete(map);
      const lines = map.relationships.map((link) => {
        const [a, b] = [link.source_device_id, link.target_device_id].map((id) => map.devices.find((d) => d.id === id)!);
        return { name: `${a.display_name} to ${b.display_name}`, ids: [a.id, b.id], inside: a.topology_group === b.topology_group, from: at(map, a.display_name!), to: at(map, b.display_name!) };
      });
      const hits = lines.filter((l) => !l.inside).flatMap((l) => lines.filter((o) => o.inside && !o.ids.some((id) => l.ids.includes(id))
        && side(l.from, l.to, o.from) * side(l.from, l.to, o.to) < 0 && side(o.from, o.to, l.from) * side(o.from, o.to, l.to) < 0).map((o) => `${l.name} across ${o.name}`));
      cache.delete(map);
      expect(hits).toEqual([]);
    }
    aspect = 1.75;
  });
}

for (const shape of [1.6, 1.75, 1.9, 2.2]) {
  test(`Branch sits beside Core, level with it, on a ${shape} wide screen`, () => {
    aspect = shape;
    cache.delete(readmeMap);
    const [firewall, branch] = [at(readmeMap, "Firewall"), at(readmeMap, "Branch Router")];
    cache.delete(readmeMap);
    aspect = 1.75;
    expect(Math.abs(firewall.y - branch.y)).toBeLessThan(5);
  });
}

for (const shape of [1.4, 1.5, 1.6, 1.75, 1.9]) test(`a group wired straight to the core has no links through another group on a ${shape} wide screen`, () => {
  aspect = shape;
  const map = directMap;
  cache.delete(map);
  const hits = map.relationships.flatMap((link) => {
    const [a, b] = [link.source_device_id, link.target_device_id].map((id) => map.devices.find((d) => d.id === id)!);
    const [p, q] = [at(map, a.display_name!), at(map, b.display_name!)];
    return map.devices.filter((d) => ![a.topology_group, b.topology_group].includes(d.topology_group)).filter((d) => {
      const spot = at(map, d.display_name!);
      return Array.from({ length: 300 }, (_, i) => i / 299).some((t) => Math.hypot(p.x + (q.x - p.x) * t - spot.x, p.y + (q.y - p.y) * t - spot.y) < 30);
    }).map((d) => `${a.display_name} to ${b.display_name} through ${d.display_name}`);
  });
  cache.delete(map);
  aspect = 1.75;
  expect(hits).toEqual([]);
});

for (const shape of [1.5, 1.75, 1.9, 2.1]) test(`a large group is a compact block in address order on a ${shape} wide screen`, () => {
  aspect = shape;
  cache.delete(groupLinkMap);
  const spots = members(groupLinkMap, "VLAN 20 - Server").map((d) => ({ ip: Number(d.ip_address.split(".")[3]), type: d.device_type, ...at(groupLinkMap, d.display_name!) }));
  cache.delete(groupLinkMap);
  aspect = 1.75;
  const width = Math.max(...spots.map((s) => s.x)) - Math.min(...spots.map((s) => s.x)) + 166;
  const height = Math.max(...spots.map((s) => s.y)) - Math.min(...spots.map((s) => s.y)) + 166;
  expect(width / height).toBeLessThan(1.45);
  expect(width / height).toBeGreaterThan(0.8);
  const rows = [...new Set(spots.map((s) => s.y))].sort((a, b) => a - b).map((y) => spots.filter((s) => s.y === y).sort((a, b) => a.x - b.x));
  expect(rows.slice(0, 2).map((row) => row.length)).toEqual([1, 5]);
  const block = rows.slice(2);
  expect(block.flat().map((s) => s.ip)).toEqual(block.flat().map((s) => s.ip).sort((a, b) => a - b));
  const columns = new Set(block[0].map((s) => s.x));
  expect(block.flat().filter((s) => !columns.has(s.x))).toEqual([]);
  expect(block.slice(0, -1).every((row) => row.length === block[0].length)).toBe(true);
});

for (const shape of [1.5, 1.6, 1.75, 1.9, 2.1]) test(`labels on links between groups do not cover a device on a ${shape} wide screen`, () => {
  aspect = shape;
  const hits = [readmeMap, groupLinkMap].flatMap((map) => {
    cache.delete(map);
    const found = map.relationships.filter((link) => !link.notes).flatMap((link) => {
      const [a, b] = [link.source_device_id, link.target_device_id].map((id) => map.devices.find((d) => d.id === id)!);
      if (a.topology_group === b.topology_group) return [];
      const [p, q] = [at(map, a.display_name!), at(map, b.display_name!)];
      return map.devices.filter((d) => {
        const spot = at(map, d.display_name!);
        return Math.abs(spot.x - (p.x + q.x) / 2) < 43 + 24 && Math.abs(spot.y - (p.y + q.y) / 2) < 26 + 24;
      }).map((d) => `${a.display_name} to ${b.display_name} over ${d.display_name}`);
    });
    cache.delete(map);
    return found;
  });
  aspect = 1.75;
  expect(hits).toEqual([]);
});

test("the last row of a small block is centred", () => {
  const list = members(busyMap, "10.30.30.0/24");
  const spots = [...layoutGroupDevices({ devices: list, relationships: [], perRow: 2, spacingScale: 1.2, gateway: null }).values()];
  const last = spots.filter((p) => p.y === Math.max(...spots.map((q) => q.y)));
  expect(last).toHaveLength(1);
  expect(last[0].x).toBe((Math.min(...spots.map((p) => p.x)) + Math.max(...spots.map((p) => p.x))) / 2);
});

for (const shape of [1.5, 1.6, 1.75, 1.9, 2.1]) test(`one-device groups stay beside the router they hang off on a ${shape} wide screen`, () => {
  aspect = shape;
  cache.delete(groupLinkMap);
  const router = at(groupLinkMap, "OPNsense");
  const far = ["Home Assistant", "proxmox host", "Google", "Oracle VM"].filter((name) => Math.hypot(at(groupLinkMap, name).x - router.x, at(groupLinkMap, name).y - router.y) > 580);
  cache.delete(groupLinkMap);
  aspect = 1.75;
  expect(far).toEqual([]);
});

for (const shape of [1.5, 1.6, 1.75, 1.9, 2.1]) test(`a link from a whole group reaches its device without crossing another on a ${shape} wide screen`, () => {
  aspect = shape;
  cache.delete(groupLinkMap);
  const box = members(groupLinkMap, "VLAN 20 - Server").map((d) => at(groupLinkMap, d.display_name!));
  const middle = (values: number[]) => (Math.min(...values) + Math.max(...values)) / 2;
  const from = { x: middle(box.map((p) => p.x)), y: middle(box.map((p) => p.y)) };
  const to = at(groupLinkMap, "test3");
  const crossed = members(groupLinkMap, "VLAN 40 - IoT").filter((d) => d.display_name !== "test3").filter((d) => {
    const spot = at(groupLinkMap, d.display_name!);
    return Array.from({ length: 300 }, (_, i) => i / 299).some((t) => Math.hypot(from.x + (to.x - from.x) * t - spot.x, from.y + (to.y - from.y) * t - spot.y) < 26);
  }).map((d) => d.display_name);
  const row = members(groupLinkMap, "VLAN 40 - IoT").map((d) => at(groupLinkMap, d.display_name!)).filter((p) => p.y === to.y).map((p) => Math.abs(p.x - from.x));
  cache.delete(groupLinkMap);
  aspect = 1.75;
  expect(crossed).toEqual([]);
  expect(Math.abs(to.x - from.x)).toBe(Math.min(...row));
});

for (const [name, map] of [["README", readmeMap], ["busy", groupLinkMap]] as const) for (const shape of [1.5, 1.6, 1.75, 1.9, 2.1]) test(`link labels keep a clear gap on the ${name} map on a ${shape} wide screen`, () => {
  aspect = shape;
  cache.delete(map);
  const labels = map.relationships.filter((link) => !link.notes).map((link) => {
    const [p, q] = [link.source_device_id, link.target_device_id].map((id) => at(map, map.devices.find((d) => d.id === id)!.display_name!));
    return { text: link.relationship_type, id: link.id, x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, width: Math.max(86, link.relationship_type.length * 7.4 + 22) };
  });
  cache.delete(map);
  aspect = 1.75;
  const tight = labels.flatMap((a, i) => labels.slice(i + 1).filter((b) => Math.abs(a.x - b.x) < (a.width + b.width) / 2 + 24 && Math.abs(a.y - b.y) < 52 + 12).map((b) => `${a.text} (${a.id}) / ${b.text} (${b.id})`));
  expect(tight).toEqual([]);
});

test("a device linked to another group sits at the end of its row, on either side", () => {
  const base = members(busyMap, "VLAN 40 - IoT");
  const list = ["10.30.40.1", "test2", "test3", "test4", "Phone", "test1"].map((name, i) => ({ ...base.find((d) => d.display_name === name)!, ip_address: `10.30.40.${i + 1}` }));
  const linked = list[2];
  const links = [{ ...busyMap.relationships[0], source_device_id: 9999, target_device_id: linked.id, notes: null }];
  const sides = [false, true].map((mirrored) => {
    const places = layoutGroupDevices({ devices: list, relationships: links, perRow: 3, spacingScale: 1.2, gateway: null, mirrored });
    const own = places.get(`device-${linked.id}`)!;
    const row = [...places.values()].filter((p) => p.y === own.y).map((p) => p.x);
    expect(row.length).toBeGreaterThan(1);
    return own.x === Math.max(...row) ? "right" : own.x === Math.min(...row) ? "left" : "inside";
  });
  expect(sides.sort()).toEqual(["left", "right"]);
});
