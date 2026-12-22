import type { Device, Relationship } from "../api/client";
import { relationshipVisualSourceNodeId, relationshipVisualTargetNodeId } from "./relationship";
import { compareGroupLabels } from "./sort";
import { groupId } from "./topology";

export type Point = { x: number; y: number };
export type ArrangeBox = { id: string; width: number; height: number };
/** Offsets are where the link meets each box, measured from that box's centre. */
export type ArrangeLink = { a: string; b: string; count: number; aOffset: Point; bOffset: Point };

const RUNS = 4;

type Rows = number[][];
type Edge = { a: number; b: number; weight: number; aOffset: Point; bOffset: Point };

function placeRows(rows: Rows, boxes: ArrangeBox[], gap: number, sideways: boolean, out: Point[]) {
  let along = 0;
  let longest = 0;
  for (const row of rows) {
    const thickness = Math.max(...row.map((i) => (sideways ? boxes[i].width : boxes[i].height)));
    const length = row.reduce((sum, i) => sum + (sideways ? boxes[i].height : boxes[i].width), gap * (row.length - 1));
    let cursor = -length / 2;
    for (const i of row) {
      const size = sideways ? boxes[i].height : boxes[i].width;
      const across = cursor + size / 2;
      const depth = along + thickness / 2;
      out[i] = sideways ? { x: depth, y: across } : { x: across, y: depth };
      cursor += size + gap;
    }
    along += thickness + gap;
    longest = Math.max(longest, length);
  }
  const total = along - gap;
  return sideways ? { width: total, height: longest } : { width: longest, height: total };
}

function crosses(p1: Point, p2: Point, p3: Point, p4: Point) {
  const side = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  return side(p1, p2, p3) * side(p1, p2, p4) < 0 && side(p3, p4, p1) * side(p3, p4, p2) < 0;
}

function passesThrough(from: Point, to: Point, centre: Point, box: ArrangeBox) {
  let near = 0;
  let far = 1;
  for (const [start, delta, low, high] of [
    [from.x, to.x - from.x, centre.x - box.width / 2, centre.x + box.width / 2],
    [from.y, to.y - from.y, centre.y - box.height / 2, centre.y + box.height / 2],
  ]) {
    if (delta === 0) {
      if (start < low || start > high) return false;
      continue;
    }
    const first = (low - start) / delta;
    const second = (high - start) / delta;
    near = Math.max(near, Math.min(first, second));
    far = Math.min(far, Math.max(first, second));
    if (near >= far) return false;
  }
  return true;
}

function seededRandom(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * Lays boxes out in centred rows or columns, so they can never overlap, and
 * searches for the order with short links, few links behind other boxes, few
 * crossings, and a shape close to `aspect`. Box order breaks ties, earlier
 * first. The same input always gives the same result. Returns box centres.
 */
export function arrangeGroupBoxes(
  boxes: ArrangeBox[],
  links: ArrangeLink[],
  { aspect, gap }: { aspect: number; gap: number },
): Record<string, Point> {
  const count = boxes.length;
  if (count === 0) return {};
  const indexById = new Map(boxes.map((box, index) => [box.id, index]));
  const edges: Edge[] = links.flatMap((link) => {
    const a = indexById.get(link.a);
    const b = indexById.get(link.b);
    if (a === undefined || b === undefined || a === b) return [];
    return [{ a, b, weight: 1 + Math.log2(Math.max(1, link.count)), aOffset: link.aOffset, bOffset: link.bOffset }];
  });
  const totalWeight = edges.reduce((sum, edge) => sum + edge.weight, 0) || 1;
  const unit = Math.sqrt(boxes.reduce((sum, box) => sum + (box.width + gap) * (box.height + gap), 0) / count);
  const pairs = Math.max(1, (count * (count - 1)) / 2);
  const at: Point[] = new Array(count);

  const cost = (rows: Rows, sideways: boolean) => {
    const size = placeRows(rows, boxes, gap, sideways, at);
    let score = (4 * Math.max(size.width / Math.sqrt(aspect), size.height * Math.sqrt(aspect))) / unit;
    const ends = edges.map((edge) => [
      { x: at[edge.a].x + edge.aOffset.x, y: at[edge.a].y + edge.aOffset.y },
      { x: at[edge.b].x + edge.bOffset.x, y: at[edge.b].y + edge.bOffset.y },
    ]);
    edges.forEach((edge, i) => {
      const [from, to] = ends[i];
      score += (4 * edge.weight * Math.hypot(at[edge.a].x - at[edge.b].x, at[edge.a].y - at[edge.b].y)) / unit / totalWeight;
      for (let k = 0; k < count; k++) {
        if (k !== edge.a && k !== edge.b && passesThrough(from, to, at[k], boxes[k])) score += 3;
      }
      for (let j = i + 1; j < edges.length; j++) {
        if (crosses(from, to, ends[j][0], ends[j][1])) score += 0.5;
      }
    });
    let outOfOrder = 0;
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        const drop = at[i].y - at[j].y;
        if (drop > 1) outOfOrder += 1;
        else if (drop > -1 && at[i].x > at[j].x) outOfOrder += 0.5;
      }
    }
    return score + (0.4 * outOfOrder) / pairs;
  };

  const work = count * edges.length + (edges.length * edges.length) / 2 + (count * count) / 4;
  const steps = Math.round(Math.max(120, Math.min(15000, 1.4e7 / Math.max(1, work))));
  let best: { rows: Rows; sideways: boolean; score: number } | null = null;

  for (let run = 0; run < RUNS; run++) {
    const sideways = run % 2 === 1;
    const random = seededRandom(count * 7919 + run);
    const pick = (limit: number) => Math.floor(random() * limit);
    let current: Rows = [];
    let score = Infinity;
    for (let perRow = 1; perRow <= count; perRow++) {
      const rows: Rows = [];
      for (let i = 0; i < count; i += perRow) rows.push(boxes.slice(i, i + perRow).map((_, k) => i + k));
      const value = cost(rows, sideways);
      if (value < score) [current, score] = [rows, value];
    }
    if (!best || score < best.score) best = { rows: current, sideways, score };
    for (let step = 0; step < steps; step++) {
      const next = current.map((row) => [...row]);
      const from = pick(next.length);
      const fromSlot = pick(next[from].length);
      if (random() < 0.5) {
        const to = pick(next.length);
        const toSlot = pick(next[to].length);
        [next[from][fromSlot], next[to][toSlot]] = [next[to][toSlot], next[from][fromSlot]];
      } else {
        const [moved] = next[from].splice(fromSlot, 1);
        const to = pick(next.length + 1);
        if (to === next.length) next.splice(pick(next.length + 1), 0, [moved]);
        else next[to].splice(pick(next[to].length + 1), 0, moved);
      }
      const rows = next.filter((row) => row.length > 0);
      const value = cost(rows, sideways);
      const heat = 1.2 * (1 - step / steps) ** 2 + 0.001;
      if (value <= score || random() < Math.exp((score - value) / heat)) [current, score] = [rows, value];
      if (score < best.score) best = { rows: current, sideways, score };
    }
  }

  const chosen = best!;
  placeRows(chosen.rows, boxes, gap, chosen.sideways, at);
  return Object.fromEntries(boxes.map((box, index) => [box.id, { x: Math.round(at[index].x), y: Math.round(at[index].y) }]));
}

const GROUP_GAP = 100;
const GROUP_PADDING = 52;
const DEFAULT_HIT_SIZE = 60;

type Block = { id: string; name: string; deviceIds: string[]; x1: number; x2: number; y1: number; y2: number };

/** Moves whole groups, never devices within one. Groups that are not on screen stay as they are, or move aside together if they would be covered. */
export function arrangeTopologyGroups({ devices, visibleDeviceIds, relationships, positions, hitSize, aspect }: {
  devices: Device[];
  visibleDeviceIds: Set<number>;
  relationships: Relationship[];
  positions: Record<string, Point>;
  hitSize: (device: Device) => number | undefined;
  aspect: number;
}): Record<string, Point> {
  const blocks = new Map<string, Block>();
  const shown = new Set<string>();
  const groupByNode = new Map<string, string>();
  for (const device of devices) {
    const nodeId = `device-${device.id}`;
    const position = positions[nodeId];
    if (!position) continue;
    const name = device.topology_group ?? "Ungrouped";
    const id = groupId(name);
    groupByNode.set(nodeId, id);
    const block = blocks.get(id) ?? { id, name, deviceIds: [], x1: Infinity, x2: -Infinity, y1: Infinity, y2: -Infinity };
    blocks.set(id, block);
    block.deviceIds.push(nodeId);
    if (visibleDeviceIds.has(device.id)) shown.add(id);
    else if (device.status === "disabled") continue;
    const reach = (hitSize(device) ?? DEFAULT_HIT_SIZE) / 2 + GROUP_PADDING;
    block.x1 = Math.min(block.x1, position.x - reach);
    block.x2 = Math.max(block.x2, position.x + reach);
    block.y1 = Math.min(block.y1, position.y - reach);
    block.y2 = Math.max(block.y2, position.y + reach);
  }

  const visible = [...blocks.values()].filter((block) => shown.has(block.id)).sort((a, b) => compareGroupLabels(a.name, b.name));
  const hidden = [...blocks.values()].filter((block) => !shown.has(block.id) && Number.isFinite(block.x1));
  if (visible.length < 2) return positions;
  const centre = (block: Block) => ({ x: (block.x1 + block.x2) / 2, y: (block.y1 + block.y2) / 2 });

  const links = new Map<string, ArrangeLink>();
  const addOffset = (total: Point, nodeId: string, block: Block) => {
    const end = positions[nodeId] ?? centre(block);
    total.x += end.x - centre(block).x;
    total.y += end.y - centre(block).y;
  };
  for (const relationship of relationships) {
    const ends = [
      [relationshipVisualSourceNodeId(relationship), `device-${relationship.source_device_id}`],
      [relationshipVisualTargetNodeId(relationship), `device-${relationship.target_device_id}`],
    ].map(([preferred, fallback]) => (shown.has(preferred)
      ? { node: "", group: preferred }
      : { node: fallback, group: groupByNode.get(fallback) ?? "" }));
    ends.sort((a, b) => a.group.localeCompare(b.group));
    const [a, b] = ends;
    if (a.group === b.group || !shown.has(a.group) || !shown.has(b.group)) continue;
    const key = JSON.stringify([a.group, b.group]);
    const link = links.get(key) ?? { a: a.group, b: b.group, count: 0, aOffset: { x: 0, y: 0 }, bOffset: { x: 0, y: 0 } };
    link.count += 1;
    addOffset(link.aOffset, a.node, blocks.get(a.group)!);
    addOffset(link.bOffset, b.node, blocks.get(b.group)!);
    links.set(key, link);
  }
  for (const link of links.values()) {
    for (const offset of [link.aOffset, link.bOffset]) {
      offset.x /= link.count;
      offset.y /= link.count;
    }
  }

  const arranged = arrangeGroupBoxes(
    visible.map((block) => ({ id: block.id, width: block.x2 - block.x1, height: block.y2 - block.y1 })),
    [...links.values()],
    { aspect, gap: GROUP_GAP },
  );
  const next = { ...positions };
  const shift = (block: Block, dx: number, dy: number) => {
    for (const id of [block.id, ...block.deviceIds]) {
      if (positions[id]) next[id] = { x: positions[id].x + dx, y: positions[id].y + dy };
    }
  };
  const area = { x1: Infinity, x2: -Infinity, y1: Infinity, y2: -Infinity };
  for (const block of visible) {
    const target = arranged[block.id];
    const dx = Math.round(target.x - centre(block).x);
    const dy = Math.round(target.y - centre(block).y);
    shift(block, dx, dy);
    area.x1 = Math.min(area.x1, block.x1 + dx);
    area.x2 = Math.max(area.x2, block.x2 + dx);
    area.y1 = Math.min(area.y1, block.y1 + dy);
    area.y2 = Math.max(area.y2, block.y2 + dy);
  }
  const covered = hidden.some((block) => block.x1 < area.x2 + GROUP_GAP && block.x2 > area.x1 - GROUP_GAP
    && block.y1 < area.y2 + GROUP_GAP && block.y2 > area.y1 - GROUP_GAP);
  if (covered) {
    const dx = Math.ceil(area.x2 + GROUP_GAP - Math.min(...hidden.map((block) => block.x1)));
    for (const block of hidden) shift(block, dx, 0);
  }
  return next;
}
