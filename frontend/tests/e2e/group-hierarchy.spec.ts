import { expect, test } from "@playwright/test";
import { arrangeTopologyGroups } from "../../src/utils/groupArrange";
import { layoutGroupDevices } from "../../src/utils/groupTree";
import { busyMap, directMap, readmeMap } from "./helpers/arrange-maps";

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
