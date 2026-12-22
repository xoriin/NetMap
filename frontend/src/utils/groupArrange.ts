import type { Device, Relationship } from "../api/client";
import { relationshipVisualSourceNodeId, relationshipVisualTargetNodeId } from "./relationship";
import { compareGroupLabels, devicesByHierarchy } from "./sort";
import { buildGroupVisualRows, centeredOffset, groupId } from "./topology";

export type Point = { x: number; y: number };
type Size = { width: number; height: number };
/** Each shape is one way the box may be laid out; the search picks one. */
export type ArrangeBox = { id: string; shapes: Size[] };
/** Offsets are where the link meets each box, measured from its centre, one per shape of that box. */
export type ArrangeLink = { a: string; b: string; count: number; aOffsets: Point[]; bOffsets: Point[] };

const RUNS = 4;

type Rows = number[][];
type Layout = { rows: Rows; shapes: number[]; sideways: boolean; score: number };
type Edge = { a: number; b: number; weight: number; aOffsets: Point[]; bOffsets: Point[] };

const ORIGIN: Point = { x: 0, y: 0 };

function placeRows(rows: Rows, boxes: Size[], gap: number, sideways: boolean, out: Point[]) {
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

function passesThrough(from: Point, to: Point, centre: Point, box: Size) {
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
 * searches for the order and box shapes with short links, few links behind
 * other boxes, few crossings, and an overall shape close to `aspect`. Box order
 * breaks ties, earlier first. The same input always gives the same result.
 * Returns box centres and the index of the shape chosen for each.
 */
export function arrangeGroupBoxes(
  boxes: ArrangeBox[],
  links: ArrangeLink[],
  { aspect, gap }: { aspect: number; gap: number },
): Record<string, Point & { shape: number }> {
  const count = boxes.length;
  if (count === 0) return {};
  const indexById = new Map(boxes.map((box, index) => [box.id, index]));
  const edges: Edge[] = links.flatMap((link) => {
    const a = indexById.get(link.a);
    const b = indexById.get(link.b);
    if (a === undefined || b === undefined || a === b) return [];
    return [{ a, b, weight: 1 + Math.log2(Math.max(1, link.count)), aOffsets: link.aOffsets, bOffsets: link.bOffsets }];
  });
  const totalWeight = edges.reduce((sum, edge) => sum + edge.weight, 0) || 1;
  const unit = Math.sqrt(boxes.reduce((sum, box) => sum + Math.min(...box.shapes.map((shape) => (shape.width + gap) * (shape.height + gap))), 0) / count);
  const pairs = Math.max(1, (count * (count - 1)) / 2);
  const at: Point[] = new Array(count);
  const sizes: Size[] = new Array(count);
  const awkwardness = boxes.map((box) => box.shapes.map((shape) => Math.abs(Math.log(shape.width / shape.height / 1.3))));
  const reshapable = boxes.flatMap((box, index) => (box.shapes.length > 1 ? [index] : []));
  const neatest = awkwardness.map((values) => values.indexOf(Math.min(...values)));

  const place = (rows: Rows, shapes: number[], sideways: boolean) => {
    for (let i = 0; i < count; i++) sizes[i] = boxes[i].shapes[shapes[i]];
    return placeRows(rows, sizes, gap, sideways, at);
  };

  const cost = (rows: Rows, shapes: number[], sideways: boolean) => {
    const size = place(rows, shapes, sideways);
    let score = (4 * Math.max(size.width / Math.sqrt(aspect), size.height * Math.sqrt(aspect))) / unit;
    for (const i of reshapable) score += (0.8 * awkwardness[i][shapes[i]]) / count;
    const ends = edges.map((edge) => {
      const a = edge.aOffsets[shapes[edge.a]] ?? ORIGIN;
      const b = edge.bOffsets[shapes[edge.b]] ?? ORIGIN;
      return [{ x: at[edge.a].x + a.x, y: at[edge.a].y + a.y }, { x: at[edge.b].x + b.x, y: at[edge.b].y + b.y }];
    });
    edges.forEach((edge, i) => {
      const [from, to] = ends[i];
      score += (4 * edge.weight * Math.hypot(at[edge.a].x - at[edge.b].x, at[edge.a].y - at[edge.b].y)) / unit / totalWeight;
      for (let k = 0; k < count; k++) {
        if (k !== edge.a && k !== edge.b && passesThrough(from, to, at[k], sizes[k])) score += 3;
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
  let best: Layout | null = null;

  for (let run = 0; run < RUNS; run++) {
    const sideways = run % 2 === 1;
    const random = seededRandom(count * 7919 + run);
    const pick = (limit: number) => Math.floor(random() * limit);
    let current: Rows = [];
    let shapes = neatest;
    let score = Infinity;
    for (let perRow = 1; perRow <= count; perRow++) {
      const rows: Rows = [];
      for (let i = 0; i < count; i += perRow) rows.push(boxes.slice(i, i + perRow).map((_, k) => i + k));
      const value = cost(rows, shapes, sideways);
      if (value < score) [current, score] = [rows, value];
    }
    if (!best || score < best.score) best = { rows: current, shapes, sideways, score };
    for (let step = 0; step < steps; step++) {
      let rows = current;
      let nextShapes = shapes;
      if (reshapable.length > 0 && random() < 0.3) {
        const box = reshapable[pick(reshapable.length)];
        nextShapes = [...shapes];
        nextShapes[box] = pick(boxes[box].shapes.length);
      } else {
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
        rows = next.filter((row) => row.length > 0);
      }
      const value = cost(rows, nextShapes, sideways);
      const heat = 1.2 * (1 - step / steps) ** 2 + 0.001;
      if (value <= score || random() < Math.exp((score - value) / heat)) [current, shapes, score] = [rows, nextShapes, value];
      if (score < best.score) best = { rows: current, shapes, sideways, score };
    }
  }

  const chosen = best!;
  place(chosen.rows, chosen.shapes, chosen.sideways);
  return Object.fromEntries(boxes.map((box, index) => [box.id, { x: Math.round(at[index].x), y: Math.round(at[index].y), shape: chosen.shapes[index] }]));
}

const GROUP_GAP = 100;
const GROUP_PADDING = 52;
const DEFAULT_HIT_SIZE = 60;
const DEVICE_GAP_X = 126;
const DEVICE_GAP_Y = 112;
export const MIN_DEVICES_PER_ROW = 3;
export const MAX_DEVICES_PER_ROW = 12;

type GroupStyle = { spacingScale: number; radial: boolean };
/** One way to lay out a group: device positions around the box centre. */
type Variant = Size & { perRow: number | null; places: Map<string, Point> };
type Block = { id: string; names: Set<string>; devices: Device[]; style: GroupStyle };

function measure(points: Map<string, Point>, reach: number, perRow: number | null): Variant & { centre: Point } {
  const xs = [...points.values()].map((point) => point.x);
  const ys = [...points.values()].map((point) => point.y);
  const centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  return {
    perRow,
    centre,
    width: Math.max(...xs) - Math.min(...xs) + reach * 2,
    height: Math.max(...ys) - Math.min(...ys) + reach * 2,
    places: new Map([...points].map(([id, point]) => [id, { x: point.x - centre.x, y: point.y - centre.y }])),
  };
}

function rowVariants(devices: Device[], style: GroupStyle, reach: number): Variant[] {
  const lanes = devicesByHierarchy(devices);
  const variants = new Map<string, Variant>();
  for (let perRow = MIN_DEVICES_PER_ROW; perRow <= MAX_DEVICES_PER_ROW; perRow++) {
    const points = new Map<string, Point>();
    const rows = buildGroupVisualRows(lanes, perRow);
    rows.forEach((row, y) => row.forEach((device, x) => points.set(`device-${device.id}`, {
      x: centeredOffset(x, row.length, DEVICE_GAP_X * style.spacingScale),
      y: y * DEVICE_GAP_Y * style.spacingScale,
    })));
    const shape = rows.map((row) => row.length).join();
    if (!variants.has(shape)) variants.set(shape, measure(points, reach, perRow));
  }
  return [...variants.values()];
}

/**
 * Moves every visible group and lines its devices up in however many per row suits the whole map.
 * Radial groups keep their rings. Hidden groups stay as they are, or move aside together if they would be covered.
 */
export function arrangeTopologyGroups({ devices, visibleDeviceIds, relationships, positions, hitSize, groupStyle, aspect }: {
  devices: Device[];
  visibleDeviceIds: Set<number>;
  relationships: Relationship[];
  positions: Record<string, Point>;
  hitSize: (device: Device) => number | undefined;
  groupStyle: (groupName: string) => GroupStyle;
  aspect: number;
}): { positions: Record<string, Point>; devicesPerRow: Record<string, number> } {
  const blocks = new Map<string, Block>();
  const shown = new Set<string>();
  const groupByNode = new Map<string, string>();
  for (const device of devices) {
    const name = device.topology_group ?? "Ungrouped";
    const id = groupId(name);
    const block = blocks.get(id) ?? { id, names: new Set<string>(), devices: [], style: groupStyle(name) };
    blocks.set(id, block);
    block.names.add(name);
    block.devices.push(device);
    groupByNode.set(`device-${device.id}`, id);
    if (visibleDeviceIds.has(device.id)) shown.add(id);
  }
  const reachOf = (block: Block) => Math.max(...block.devices.map((device) => hitSize(device) ?? DEFAULT_HIT_SIZE)) / 2 + GROUP_PADDING;
  const enabled = (block: Block) => block.devices.filter((device) => device.status !== "disabled");
  const asPlaced = (block: Block) => new Map(enabled(block).flatMap((device) => {
    const position = positions[`device-${device.id}`];
    return position ? [[`device-${device.id}`, position] as const] : [];
  }));

  const visible = [...blocks.values()].filter((block) => shown.has(block.id))
    .sort((a, b) => compareGroupLabels([...a.names][0], [...b.names][0]));
  if (visible.length < 2) return { positions, devicesPerRow: {} };
  const variants = new Map(visible.map((block) => [block.id, block.style.radial
    ? [measure(asPlaced(block), reachOf(block), null)]
    : rowVariants(enabled(block), block.style, reachOf(block))]));

  const links = new Map<string, ArrangeLink>();
  const addOffsets = (totals: Point[], group: string, nodeId: string) => variants.get(group)!.forEach((variant, index) => {
    const place = variant.places.get(nodeId);
    totals[index] ??= { x: 0, y: 0 };
    totals[index].x += place?.x ?? 0;
    totals[index].y += place?.y ?? 0;
  });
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
    const link = links.get(key) ?? { a: a.group, b: b.group, count: 0, aOffsets: [], bOffsets: [] };
    link.count += 1;
    addOffsets(link.aOffsets, a.group, a.node);
    addOffsets(link.bOffsets, b.group, b.node);
    links.set(key, link);
  }
  for (const link of links.values()) {
    for (const offset of [...link.aOffsets, ...link.bOffsets]) {
      offset.x /= link.count;
      offset.y /= link.count;
    }
  }

  const arranged = arrangeGroupBoxes(
    visible.map((block) => ({ id: block.id, shapes: variants.get(block.id)! })),
    [...links.values()],
    { aspect, gap: GROUP_GAP },
  );
  const next = { ...positions };
  const devicesPerRow: Record<string, number> = {};
  const area = { x1: Infinity, x2: -Infinity, y1: Infinity, y2: -Infinity };
  for (const block of visible) {
    const { x, y, shape } = arranged[block.id];
    const variant = variants.get(block.id)![shape];
    const { width, height, places, perRow } = variant;
    next[block.id] = { x, y };
    for (const [id, place] of places) next[id] = { x: Math.round(x + place.x), y: Math.round(y + place.y) };
    block.devices.filter((device) => device.status === "disabled").forEach((device, index, all) => {
      next[`device-${device.id}`] = {
        x: Math.round(x + centeredOffset(index, all.length, DEVICE_GAP_X * block.style.spacingScale)),
        y: Math.round(y + height / 2 - reachOf(block) + DEVICE_GAP_Y * block.style.spacingScale),
      };
    });
    if (perRow !== null) for (const name of block.names) devicesPerRow[name] = perRow;
    area.x1 = Math.min(area.x1, x - width / 2);
    area.x2 = Math.max(area.x2, x + width / 2);
    area.y1 = Math.min(area.y1, y - height / 2);
    area.y2 = Math.max(area.y2, y + height / 2);
  }

  const hidden = [...blocks.values()].filter((block) => !shown.has(block.id) && asPlaced(block).size > 0)
    .map((block) => ({ block, ...measure(asPlaced(block), reachOf(block), null) }));
  const covered = hidden.some(({ centre, width, height }) => centre.x - width / 2 < area.x2 + GROUP_GAP
    && centre.x + width / 2 > area.x1 - GROUP_GAP
    && centre.y - height / 2 < area.y2 + GROUP_GAP
    && centre.y + height / 2 > area.y1 - GROUP_GAP);
  if (covered) {
    const dx = Math.ceil(area.x2 + GROUP_GAP - Math.min(...hidden.map(({ centre, width }) => centre.x - width / 2)));
    for (const { block } of hidden) {
      for (const id of [block.id, ...block.devices.map((device) => `device-${device.id}`)]) {
        if (positions[id]) next[id] = { x: positions[id].x + dx, y: positions[id].y };
      }
    }
  }
  return { positions: next, devicesPerRow };
}
