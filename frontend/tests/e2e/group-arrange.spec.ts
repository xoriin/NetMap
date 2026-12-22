import { expect, test } from "@playwright/test";
import { arrangeGroupBoxes, type ArrangeLink } from "../../src/utils/groupArrange";

type Box = { id: string; width: number; height: number; shapes: { width: number; height: number }[] };
const box = (id: string, width = 480, height = 320): Box => ({ id, width, height, shapes: [{ width, height }] });
const link = (a: string, b: string, count = 1): ArrangeLink => ({ a, b, count, aOffsets: [], bOffsets: [] });
const options = { aspect: 1.7, gap: 100 };

function overlaps(boxes: Box[], at: Record<string, { x: number; y: number }>, gap: number) {
  return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) =>
    Math.abs(at[a.id].x - at[b.id].x) < (a.width + b.width) / 2 + gap - 1
    && Math.abs(at[a.id].y - at[b.id].y) < (a.height + b.height) / 2 + gap - 1).map((b) => `${a.id}/${b.id}`));
}

function extent(boxes: Box[], at: Record<string, { x: number; y: number }>) {
  const x = boxes.flatMap((b) => [at[b.id].x - b.width / 2, at[b.id].x + b.width / 2]);
  const y = boxes.flatMap((b) => [at[b.id].y - b.height / 2, at[b.id].y + b.height / 2]);
  return { width: Math.max(...x) - Math.min(...x), height: Math.max(...y) - Math.min(...y) };
}

test("groups of mixed sizes never overlap and keep the gap", () => {
  const boxes = Array.from({ length: 14 }, (_, i) => box(`g${i}`, 200 + (i * 173) % 700, 180 + (i * 97) % 500));
  const links = boxes.slice(1).map((b, i) => link(b.id, `g${Math.floor(i / 2)}`));
  const at = arrangeGroupBoxes(boxes, links, options);
  expect(Object.keys(at)).toHaveLength(14);
  expect(overlaps(boxes, at, options.gap)).toEqual([]);
});

test("a hub sits in the middle of the groups it links to", () => {
  const boxes = ["a", "b", "c", "d", "hub", "e", "f", "g", "h"].map((id) => box(id));
  const at = arrangeGroupBoxes(boxes, boxes.filter((b) => b.id !== "hub").map((b) => link("hub", b.id)), options);
  const centre = boxes.reduce((sum, b) => ({ x: sum.x + at[b.id].x / 9, y: sum.y + at[b.id].y / 9 }), { x: 0, y: 0 });
  expect(Math.hypot(at.hub.x - centre.x, at.hub.y - centre.y)).toBeLessThan(200);
});

test("linked groups end up side by side, not at opposite ends", () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const at = arrangeGroupBoxes(ids.map((id) => box(id)), [link("a", "f", 4), link("b", "e", 4), link("c", "d", 4)], options);
  for (const [one, two] of [["a", "f"], ["b", "e"], ["c", "d"]]) {
    expect(Math.hypot(at[one].x - at[two].x, at[one].y - at[two].y)).toBeLessThanOrEqual(581);
  }
});

test("the shape follows the canvas", () => {
  const boxes = Array.from({ length: 8 }, (_, i) => box(`g${i}`));
  const wide = extent(boxes, arrangeGroupBoxes(boxes, [], { aspect: 2, gap: 100 }));
  const tall = extent(boxes, arrangeGroupBoxes(boxes, [], { aspect: 0.5, gap: 100 }));
  expect(wide.width / wide.height).toBeGreaterThan(1.3);
  expect(tall.width / tall.height).toBeLessThan(0.9);
});

test("the same map always arranges the same way", () => {
  const boxes = Array.from({ length: 9 }, (_, i) => box(`g${i}`, 300 + i * 40));
  const links = [link("g0", "g5"), link("g5", "g8"), link("g2", "g3")];
  expect(arrangeGroupBoxes(boxes, links, options)).toEqual(arrangeGroupBoxes(boxes, links, options));
});

test("a very large map still arranges quickly", () => {
  const boxes = Array.from({ length: 120 }, (_, i) => box(`g${i}`, 240 + (i * 61) % 400, 240 + (i * 37) % 300));
  const links = boxes.slice(1).map((b, i) => link(b.id, `g${Math.floor(i / 5)}`));
  const started = performance.now();
  const at = arrangeGroupBoxes(boxes, links, options);
  expect(performance.now() - started).toBeLessThan(3000);
  expect(overlaps(boxes, at, options.gap)).toEqual([]);
});

test("a tree of thirteen groups has no link running behind another group", () => {
  const sizes: Record<string, [number, number]> = { WAN: [270, 300], Core: [450, 540], DMZ: [270, 420], Servers: [800, 780], Storage: [270, 540], Office: [800, 540], Voice: [450, 540], Wireless: [620, 540], Guest: [270, 300], Cameras: [620, 540], IoT: [450, 540], Lab: [450, 540], Other: [270, 420] };
  const boxes = Object.entries(sizes).map(([id, [w, h]]) => box(id, w, h));
  const links = [["WAN", "Core"], ["WAN", "DMZ"], ["Core", "Servers"], ["Servers", "Storage"], ["Core", "Office"], ["Office", "Voice"], ["Core", "Wireless"], ["Wireless", "Guest"], ["Wireless", "IoT"], ["Core", "Cameras"], ["Servers", "Lab"]];
  const at = arrangeGroupBoxes(boxes, links.map(([a, b]) => link(a, b)), options);
  const behind = links.flatMap(([a, b]) => boxes.filter((other) => other.id !== a && other.id !== b
    && Array.from({ length: 200 }, (_, i) => i / 199).some((t) =>
      Math.abs(at[a].x + (at[b].x - at[a].x) * t - at[other.id].x) < other.width / 2 - 2
      && Math.abs(at[a].y + (at[b].y - at[a].y) * t - at[other.id].y) < other.height / 2 - 2)).map((other) => `${a}-${b} behind ${other.id}`));
  expect(behind).toEqual([]);
});

test("a group is given the shape that suits the map", () => {
  const tower = { id: "big", shapes: [{ width: 700, height: 1900 }, { width: 1300, height: 1100 }, { width: 1900, height: 750 }] };
  const small = ["a", "b", "c"].map((id) => box(id));
  const wide = arrangeGroupBoxes([tower, ...small], small.map((b) => link("big", b.id)), { aspect: 2, gap: 100 });
  const tall = arrangeGroupBoxes([tower, ...small], small.map((b) => link("big", b.id)), { aspect: 0.4, gap: 100 });
  expect(wide.big.shape).toBeGreaterThan(0);
  expect(tall.big.shape).toBeLessThan(2);
});
