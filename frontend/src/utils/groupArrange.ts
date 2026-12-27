import type { Device, Relationship } from "../api/client";
import { relationshipVisualSourceNodeId, relationshipVisualTargetNodeId } from "./relationship";
import { compareGroupLabels, deviceHierarchyLevel } from "./sort";
import { CELL_X, CELL_Y, ROOM, layoutGroupDevices } from "./groupTree";
import { centeredOffset, groupId } from "./topology";

export type Point = { x: number; y: number };
type Size = { width: number; height: number };
/** Each shape is one way the box may be laid out; the search picks one, and `drawn` is its size once placed. A higher `lead` puts the box nearer the top. */
export type ArrangeBox = { id: string; shapes: (Size & { drawn?: Size; mirrored?: boolean; devices?: Point[]; lines?: [Point, Point][] })[]; lead?: number };
/** Offsets are where the link meets each box, measured from its centre, one per shape of that box.
 * `aWhole`/`bWhole` mark a link drawn from the edge of the box itself rather than from a device. */
export type ArrangeLink = { a: string; b: string; count: number; aOffsets: Point[]; bOffsets: Point[]; aWhole?: boolean; bWhole?: boolean };

const RUNS = 4;

/** Rows of columns of stacked boxes. */
type Rows = number[][][];
type Layout = { rows: Rows; shapes: number[]; score: number };
type Edge = Pick<ArrangeLink, "aOffsets" | "bOffsets" | "aWhole" | "bWhole"> & { a: number; b: number; weight: number };

/** A line that only clips the outer edge of a box is far less of a problem than one through its middle. */
const CORNER_ALLOWANCE = 0.75;
/** How near a link's midpoint may come to a device before its label covers it. */
const LABEL_REACH: Size = { width: 67, height: 50 };
const ICON_REACH = 27;
/** A link crossing more than this share of a box is reaching a device on its far side. */
const FAR_SIDE = 0.6;
/** A box this small next to the one it hangs off sits beside it rather than below. */
const SATELLITE_SHARE = 0.4;
const ORIGIN: Point = { x: 0, y: 0 };

function placeRows(rows: Rows, boxes: Size[], gap: Size, out: Point[]): Size {
  let y = 0;
  let widest = 0;
  for (const row of rows) {
    const widths = row.map((stack) => Math.max(...stack.map((i) => boxes[i].width)));
    const length = widths.reduce((sum, width) => sum + width, gap.width * (row.length - 1));
    let x = -length / 2;
    let deepest = 0;
    row.forEach((stack, slot) => {
      let top = y;
      for (const i of stack) {
        out[i] = { x: x + widths[slot] / 2, y: top + boxes[i].height / 2 };
        top += boxes[i].height + gap.height;
      }
      deepest = Math.max(deepest, top - y);
      x += widths[slot] + gap.width;
    });
    y += deepest;
    widest = Math.max(widest, length);
  }
  return { width: widest, height: y - gap.height };
}

/** How much of the line from a point in a box towards `to` runs inside that box. */
function insideLength(from: Point, to: Point, centre: Point, box: Size) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const exitX = dx === 0 ? Infinity : (centre.x + (Math.sign(dx) * box.width) / 2 - from.x) / dx;
  const exitY = dy === 0 ? Infinity : (centre.y + (Math.sign(dy) * box.height) / 2 - from.y) / dy;
  return Math.max(0, Math.min(1, exitX, exitY)) * Math.hypot(dx, dy);
}

/** Where a line from a point in a box towards `to` leaves that box. */
function edgePoint(from: Point, to: Point, centre: Point, box: Size): Point {
  const share = insideLength(from, to, centre, box) / (Math.hypot(to.x - from.x, to.y - from.y) || 1);
  return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
}

/** Steps from the leading box of each linked cluster; -1 for boxes without links. */
function depths(count: number, edges: Edge[], lead: number[]) {
  const depth: number[] = new Array(count).fill(-1);
  const linked = [...new Set(edges.flatMap((edge) => [edge.a, edge.b]))].sort((a, b) => lead[b] - lead[a] || a - b);
  for (const root of linked) {
    if (depth[root] >= 0) continue;
    depth[root] = 0;
    const queue = [root];
    for (const box of queue) {
      for (const edge of edges) {
        const other = edge.a === box ? edge.b : edge.b === box ? edge.a : -1;
        if (other < 0 || depth[other] >= 0) continue;
        depth[other] = depth[box] + 1;
        queue.push(other);
      }
    }
  }
  return depth;
}

function crosses(p1: Point, p2: Point, p3: Point, p4: Point) {
  const side = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  return side(p1, p2, p3) * side(p1, p2, p4) < 0 && side(p3, p4, p1) * side(p3, p4, p2) < 0;
}

/** Whether a line runs across a device that is not at either of its ends. */
function touches(from: Point, to: Point, device: Point, reach = 36) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const along = ((device.x - from.x) * dx + (device.y - from.y) * dy) / (dx * dx + dy * dy || 1);
  if (along <= 0 || along >= 1) return false;
  const away = Math.abs((device.x - from.x) * dy - (device.y - from.y) * dx) / (Math.hypot(dx, dy) || 1);
  if (away > reach) return false;
  return Math.min(Math.hypot(device.x - from.x, device.y - from.y), Math.hypot(device.x - to.x, device.y - to.y)) > 40;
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
 * Lays boxes out in centred rows, so they can never overlap; small boxes may
 * share a column. Searches for the order and box shapes that put boxes below the
 * one they hang off, with short links, few links behind other boxes, few
 * crossings, and an overall shape close to `aspect`. The same input always gives
 * the same result. `drawnGap` spaces the finished map without changing how it is arranged. Returns box centres and the shape chosen for each.
 */
export function arrangeGroupBoxes(
  boxes: ArrangeBox[],
  links: ArrangeLink[],
  { aspect, gap, drawnGap }: { aspect: number; gap: number | Size; drawnGap?: Size },
): Record<string, Point & { shape: number }> {
  const count = boxes.length;
  if (count === 0) return {};
  const space = typeof gap === "number" ? { width: gap, height: gap } : gap;
  const indexById = new Map(boxes.map((box, index) => [box.id, index]));
  const edges: Edge[] = links.flatMap((link) => {
    const a = indexById.get(link.a);
    const b = indexById.get(link.b);
    if (a === undefined || b === undefined || a === b) return [];
    return [{ a, b, weight: 1 + Math.log2(Math.max(1, link.count)), aOffsets: link.aOffsets, bOffsets: link.bOffsets, aWhole: link.aWhole, bWhole: link.bWhole }];
  });
  const degree = boxes.map((_, index) => new Set(edges.flatMap((edge) => (edge.a === index ? [edge.b] : edge.b === index ? [edge.a] : []))).size);
  const depth = depths(count, edges, boxes.map((box, index) => degree[index] + (box.lead ?? 0)));
  const totalWeight = edges.reduce((sum, edge) => sum + edge.weight, 0) || 1;
  const unit = Math.sqrt(boxes.reduce((sum, box) => sum + Math.min(...box.shapes.map((shape) => (shape.width + space.width) * (shape.height + space.height))), 0) / count);
  const pairs = Math.max(1, (count * (count - 1)) / 2);
  const at: Point[] = new Array(count);
  const sizes: Size[] = new Array(count);
  const awkwardness = boxes.map((box) => box.shapes.map((shape) => Math.abs(Math.log(shape.width / shape.height / 1.3)) + (shape.mirrored ? 0.3 : 0)));
  const reshapable = boxes.flatMap((box, index) => (box.shapes.length > 1 ? [index] : []));
  const neatest = awkwardness.map((values) => values.indexOf(Math.min(...values)));

  const place = (rows: Rows, shapes: number[]) => {
    for (let i = 0; i < count; i++) sizes[i] = boxes[i].shapes[shapes[i]];
    return placeRows(rows, sizes, space, at);
  };

  const cost = (rows: Rows, shapes: number[]) => {
    const size = place(rows, shapes);
    let score = (4 * Math.max(size.width / Math.sqrt(aspect), size.height * Math.sqrt(aspect))) / unit;
    for (const i of reshapable) score += (0.8 * awkwardness[i][shapes[i]]) / count;
    const ends = edges.map((edge) => {
      const a = edge.aOffsets[shapes[edge.a]] ?? ORIGIN;
      const b = edge.bOffsets[shapes[edge.b]] ?? ORIGIN;
      const from = { x: at[edge.a].x + a.x, y: at[edge.a].y + a.y };
      const to = { x: at[edge.b].x + b.x, y: at[edge.b].y + b.y };
      return [
        edge.aWhole ? edgePoint(from, to, at[edge.a], sizes[edge.a]) : from,
        edge.bWhole ? edgePoint(to, from, at[edge.b], sizes[edge.b]) : to,
      ];
    });
    edges.forEach((edge, i) => {
      const [from, to] = ends[i];
      const length = Math.hypot(from.x - to.x, from.y - to.y);
      const insideA = edge.aWhole ? 0 : insideLength(from, to, at[edge.a], sizes[edge.a]);
      const insideB = edge.bWhole ? 0 : insideLength(to, from, at[edge.b], sizes[edge.b]);
      const buried = insideA + insideB;
      const across = Math.abs(to.x - from.x) / (length || 1);
      if (insideA * across > sizes[edge.a].width * FAR_SIDE) score += 2;
      if (insideB * across > sizes[edge.b].width * FAR_SIDE) score += 2;
      const label = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      const covers = (box: number, device: Point) => Math.abs(label.x - at[box].x - device.x) < LABEL_REACH.width && Math.abs(label.y - at[box].y - device.y) < LABEL_REACH.height;
      score += (edge.weight * (3 * length + 6 * buried)) / unit / totalWeight;
      if (depth[edge.a] !== depth[edge.b]) {
        const [upper, lower] = depth[edge.a] < depth[edge.b] ? [edge.a, edge.b] : [edge.b, edge.a];
        const upperTop = at[upper].y - sizes[upper].height / 2;
        const lowerTop = at[lower].y - sizes[lower].height / 2;
        const rise = (upper === edge.a ? from.y - to.y : to.y - from.y);
        if (rise > 20) score += 3;
        if (lowerTop < upperTop - 1) score += 2.5;
        else {
          const share = (sizes[lower].width * sizes[lower].height) / (sizes[upper].width * sizes[upper].height);
          const beside = lowerTop < upperTop + sizes[upper].height;
          if (share <= SATELLITE_SHARE) score += beside ? 0 : 1;
          else if (beside) score += share > 1 ? 1.4 : 0.4;
        }
      }
      for (const box of [edge.a, edge.b]) {
        for (const device of boxes[box].shapes[shapes[box]].devices ?? []) {
          const spot = { x: at[box].x + device.x, y: at[box].y + device.y };
          if (touches(from, to, spot, ICON_REACH)) score += 1.5;
          if (covers(box, device)) score += 2;
        }
        const start = { x: from.x - at[box].x, y: from.y - at[box].y };
        const end = { x: to.x - at[box].x, y: to.y - at[box].y };
        const own = box === edge.a ? start : end;
        for (const [a, b] of boxes[box].shapes[shapes[box]].lines ?? []) {
          const joined = Math.abs(a.x - own.x) + Math.abs(a.y - own.y) < 1 || Math.abs(b.x - own.x) + Math.abs(b.y - own.y) < 1;
          if (!joined && crosses(start, end, a, b)) score += 2;
        }
      }
      for (let k = 0; k < count; k++) {
        if (k === edge.a || k === edge.b || !passesThrough(from, to, at[k], sizes[k])) continue;
        for (const device of boxes[k].shapes[shapes[k]].devices ?? []) if (covers(k, device)) score += 2;
        const core = { width: sizes[k].width * CORNER_ALLOWANCE, height: sizes[k].height * CORNER_ALLOWANCE };
        score += passesThrough(from, to, at[k], core) ? 4 : 1.5;
      }
      for (let j = i + 1; j < edges.length; j++) {
        const [otherFrom, otherTo] = ends[j];
        if (crosses(from, to, otherFrom, otherTo)) score += 0.7;
        if (touches(from, to, otherFrom) || touches(from, to, otherTo) || touches(otherFrom, otherTo, from) || touches(otherFrom, otherTo, to)) score += 2;
      }
    });
    let outOfOrder = 0;
    for (let i = 0; i < count; i++) {
      if (depth[i] < 0 && edges.length > 0) score += 1.2 * (1 - (at[i].y + sizes[i].height / 2) / size.height);
      for (let j = i + 1; j < count; j++) {
        const drop = at[i].y - at[j].y;
        if (drop > 1) outOfOrder += 1;
        else if (drop > -1 && at[i].x > at[j].x) outOfOrder += 0.5;
      }
    }
    return score + (0.4 * outOfOrder) / pairs;
  };

  const work = count * edges.length + edges.length * edges.length + (count * count) / 4
    + edges.reduce((sum, edge) => sum + (boxes[edge.a].shapes[0].devices?.length ?? 0) + (boxes[edge.b].shapes[0].devices?.length ?? 0)
      + (boxes[edge.a].shapes[0].lines?.length ?? 0) + (boxes[edge.b].shapes[0].lines?.length ?? 0), 0);
  const steps = Math.round(Math.max(120, Math.min(15000, 6e6 / Math.max(1, work))));
  const starts: Rows[] = [];
  for (let perRow = 1; perRow <= count; perRow++) {
    const rows: Rows = [];
    for (let i = 0; i < count; i += perRow) rows.push(boxes.slice(i, i + perRow).map((_, k) => [i + k]));
    starts.push(rows);
  }
  const tiers = new Map<number, number[][]>();
  depth.forEach((value, index) => {
    const tier = value < 0 ? count : value;
    tiers.set(tier, [...(tiers.get(tier) ?? []), [index]]);
  });
  starts.push([...tiers.entries()].sort(([a], [b]) => a - b).map(([, row]) => row));

  const scored = starts.map((rows) => ({ rows, shapes: neatest, score: cost(rows, neatest) }));
  const tiered = scored[scored.length - 1];
  const leading = scored.reduce((least, start) => (start.score < least.score ? start : least));
  let best: Layout = leading;
  for (let run = 0; run < RUNS; run++) {
    const random = seededRandom(count * 7919 + run);
    const pick = (limit: number) => Math.floor(random() * limit);
    let { rows: current, shapes, score } = run % 2 === 0 ? leading : tiered;
    for (let step = 0; step < steps; step++) {
      let rows = current;
      let nextShapes = shapes;
      const move = random();
      if (reshapable.length > 0 && move < 0.3) {
        const box = reshapable[pick(reshapable.length)];
        nextShapes = [...shapes];
        nextShapes[box] = pick(boxes[box].shapes.length);
      } else {
        const next = current.map((row) => row.map((stack) => [...stack]));
        const spot = () => {
          const row = next[pick(next.length)];
          const stack = row[pick(row.length)];
          return { stack, slot: pick(stack.length) };
        };
        const from = spot();
        if (move < 0.6) {
          const to = spot();
          [from.stack[from.slot], to.stack[to.slot]] = [to.stack[to.slot], from.stack[from.slot]];
        } else {
          const [moved] = from.stack.splice(from.slot, 1);
          const row = next[pick(next.length)];
          if (move < 0.68) next.splice(pick(next.length + 1), 0, [[moved]]);
          else if (move < 0.86) row.splice(pick(row.length + 1), 0, [moved]);
          else {
            const stack = row[pick(row.length)];
            stack.splice(pick(stack.length + 1), 0, moved);
          }
        }
        rows = next.map((row) => row.filter((stack) => stack.length > 0)).filter((row) => row.length > 0);
      }
      const value = cost(rows, nextShapes);
      const heat = 1.2 * (1 - step / steps) ** 2 + 0.001;
      if (value <= score || random() < Math.exp((score - value) / heat)) [current, shapes, score] = [rows, nextShapes, value];
      if (score < best.score) best = { rows: current, shapes, score };
    }
  }

  const chosen = boxes.map((box, index) => box.shapes[best.shapes[index]]);
  placeRows(best.rows, chosen.map((shape) => shape.drawn ?? shape), drawnGap ?? space, at);
  return Object.fromEntries(boxes.map((box, index) => [box.id, { x: Math.round(at[index].x), y: Math.round(at[index].y), shape: best.shapes[index] }]));
}

const GROUP_GAP = 100;
const GROUP_GAPS: Size = { width: 160, height: 160 };
const DRAWN_GAPS: Size = { width: 236, height: 218 };
const GROUP_PADDING = 52;
const MAX_SEPARATE_LINKS = 4;
const MAX_LINKS_IN_DETAIL = 40;
const DEFAULT_HIT_SIZE = 60;
export const MIN_DEVICES_PER_ROW = 1;
export const MAX_DEVICES_PER_ROW = 12;

/** `perRow` is set when the user chose it for this group, so the search leaves it alone. */
type GroupStyle = { spacingScale: number; radial: boolean; gateway: string | null; perRow?: number };
/** One way to lay out a group: device positions around the box centre. */
/** From this many devices a group is only offered shapes near a square, never a slab or a tower. */
const LARGE_GROUP = 12;
type Variant = Size & { mirrored?: boolean; devices: Point[]; lines?: [Point, Point][]; perRow: number | null; places: Map<string, Point>; drawn: Size; room: number };
type Block = { id: string; names: Set<string>; devices: Device[]; style: GroupStyle };

function measure(points: Map<string, Point>, reach: number, perRow: number | null, room = 1): Variant & { centre: Point } {
  const xs = [...points.values()].map((point) => point.x);
  const ys = [...points.values()].map((point) => point.y);
  const centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  const places = new Map([...points].map(([id, point]) => [id, { x: point.x - centre.x, y: point.y - centre.y }]));
  return {
    perRow,
    centre,
    places,
    devices: [...places.values()],
    room,
    width: Math.max(...xs) - Math.min(...xs) + reach * 2,
    height: Math.max(...ys) - Math.min(...ys) + reach * 2,
    drawn: { width: (Math.max(...xs) - Math.min(...xs)) * room + reach * 2, height: (Math.max(...ys) - Math.min(...ys)) * room + reach * 2 },
  };
}

function groupVariants(devices: Device[], relationships: Relationship[], style: GroupStyle, reach: number): Variant[] {
  const variants = new Map<string, Variant>();
  const add = (points: Map<string, Point>, perRow: number, mirrored: boolean) => {
    const key = [...points].map(([id, point]) => `${id}:${Math.round(point.x)}:${Math.round(point.y)}`).sort().join();
    if (variants.has(key)) return;
    const variant = measure(points, reach, perRow, ROOM);
    const lines = relationships.flatMap((link): [Point, Point][] => {
      const from = variant.places.get(`device-${link.source_device_id}`);
      const to = variant.places.get(`device-${link.target_device_id}`);
      return from && to ? [[from, to]] : [];
    });
    variants.set(key, { ...variant, mirrored, lines });
  };
  const { perRow: chosen } = style;
  const widestRow = (points: Map<string, Point>) => {
    const rows = new Map<number, number>();
    for (const { y } of points.values()) rows.set(Math.round(y), (rows.get(Math.round(y)) ?? 0) + 1);
    return Math.max(MIN_DEVICES_PER_ROW, Math.min(MAX_DEVICES_PER_ROW, Math.max(...rows.values())));
  };
  for (let perRow = chosen ?? 2; perRow <= (chosen ?? MAX_DEVICES_PER_ROW); perRow++) {
    for (const mirrored of [false, true]) {
      const points = layoutGroupDevices({ devices, relationships, perRow, spacingScale: style.spacingScale / ROOM, gateway: style.gateway, mirrored, exact: chosen !== undefined });
      add(points, chosen ?? widestRow(points), mirrored);
    }
  }
  const all = [...variants.values()];
  const compact = all.filter((variant) => Math.abs(Math.log(variant.width / variant.height / 1.15)) <= Math.log(1.3));
  return chosen === undefined && devices.length >= LARGE_GROUP && compact.length > 0 ? compact : all;
}

/**
 * Lays out every visible group as a hierarchy of its links, then places the groups the same way,
 * choosing how wide each one is so the whole map fits together.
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
  if (!visible.length) return { positions, devicesPerRow: {} };
  const variants = new Map(visible.map((block) => [block.id, block.style.radial
    ? [measure(asPlaced(block), reachOf(block), null)]
    : groupVariants(enabled(block), relationships, block.style, reachOf(block))]));

  const links = new Map<string, ArrangeLink>();
  const addOffsets = (totals: Point[], group: string, nodeId: string) => variants.get(group)!.forEach((variant, index) => {
    const place = variant.places.get(nodeId);
    totals[index] ??= { x: 0, y: 0 };
    totals[index].x += place?.x ?? 0;
    totals[index].y += place?.y ?? 0;
  });
  const outside = relationships.flatMap((relationship) => {
    const ends = [
      [relationshipVisualSourceNodeId(relationship), `device-${relationship.source_device_id}`],
      [relationshipVisualTargetNodeId(relationship), `device-${relationship.target_device_id}`],
    ].map(([preferred, fallback]) => (shown.has(preferred)
      ? { node: "", group: preferred }
      : { node: fallback, group: groupByNode.get(fallback) ?? "" }));
    ends.sort((a, b) => a.group.localeCompare(b.group));
    const [a, b] = ends;
    return a.group === b.group || !shown.has(a.group) || !shown.has(b.group) ? [] : [{ a, b }];
  });
  const pairCounts = new Map<string, number>();
  for (const { a, b } of outside) {
    const pair = JSON.stringify([a.group, b.group]);
    pairCounts.set(pair, (pairCounts.get(pair) ?? 0) + 1);
  }
  for (const { a, b } of outside) {
    const pair = JSON.stringify([a.group, b.group]);
    const key = outside.length > MAX_LINKS_IN_DETAIL && pairCounts.get(pair)! > MAX_SEPARATE_LINKS ? pair : JSON.stringify([pair, a.node, b.node]);
    const link = links.get(key) ?? { a: a.group, b: b.group, count: 0, aOffsets: [], bOffsets: [], aWhole: a.node === "", bWhole: b.node === "" };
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

  const leadOf = (block: Block) => (block.devices.some((device) => deviceHierarchyLevel(device) <= 1) ? 1.5 : 0);
  const arranged = arrangeGroupBoxes(
    visible.map((block) => ({ id: block.id, shapes: variants.get(block.id)!, lead: leadOf(block) })),
    [...links.values()],
    { aspect, gap: GROUP_GAPS, drawnGap: DRAWN_GAPS },
  );
  const next = { ...positions };
  const devicesPerRow: Record<string, number> = {};
  const area = { x1: Infinity, x2: -Infinity, y1: Infinity, y2: -Infinity };
  for (const block of visible) {
    const { x, y, shape } = arranged[block.id];
    const variant = variants.get(block.id)![shape];
    const { places, perRow, room } = variant;
    const { width, height } = variant.drawn;
    next[block.id] = { x, y };
    for (const [id, place] of places) next[id] = { x: Math.round(x + place.x * room), y: Math.round(y + place.y * room) };
    block.devices.filter((device) => device.status === "disabled").forEach((device, index, all) => {
      next[`device-${device.id}`] = {
        x: Math.round(x + centeredOffset(index, all.length, CELL_X * block.style.spacingScale)),
        y: Math.round(y + height / 2 - reachOf(block) + CELL_Y * block.style.spacingScale),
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

type Move = {
  devices: Device[];
  before: Record<string, Point>;
  after: Record<string, Point>;
  hitSize: (device: Device) => number | undefined;
};

function groupBoxes({ devices, before, after, hitSize }: Move) {
  const members = new Map<string, Device[]>();
  for (const device of devices) {
    const id = groupId(device.topology_group ?? "Ungrouped");
    members.set(id, [...(members.get(id) ?? []), device]);
  }
  return [...members].flatMap(([id, own]) => {
    const placed = own.filter((device) => device.status !== "disabled" && before[`device-${device.id}`] && after[`device-${device.id}`]);
    if (placed.length === 0) return [];
    const reach = Math.max(...placed.map((device) => hitSize(device) ?? DEFAULT_HIT_SIZE)) / 2 + GROUP_PADDING;
    const boxIn = (positions: Record<string, Point>) => measure(new Map(placed.map((device) => [`device-${device.id}`, positions[`device-${device.id}`]])), reach, null);
    return [{ id, own, was: boxIn(before), now: boxIn(after) }];
  });
}

/** Whether a change put one group on top of another that it was clear of before. */
export function groupsCollide(move: Move) {
  const boxes = groupBoxes(move);
  const overlap = (a: Size & { centre: Point }, b: Size & { centre: Point }) => Math.abs(a.centre.x - b.centre.x) < (a.width + b.width) / 2
    && Math.abs(a.centre.y - b.centre.y) < (a.height + b.height) / 2;
  return boxes.some((a, i) => boxes.slice(i + 1).some((b) => overlap(a.now, b.now) && !overlap(a.was, b.was)));
}

/**
 * Moves groups that have changed size so they keep the order and gaps they had before.
 * Groups that overlapped are separated.
 */
export function keepGroupsApart({ devices, before, after, hitSize }: Move): Record<string, Point> {
  const boxes = groupBoxes({ devices, before, after, hitSize });
  const gap = (a: number, b: number, axis: "x" | "y") => {
    const size = axis === "x" ? "width" : "height";
    return Math.abs(boxes[a].was.centre[axis] - boxes[b].was.centre[axis]) - (boxes[a].was[size] + boxes[b].was[size]) / 2;
  };
  const place = (axis: "x" | "y", backwards: boolean) => {
    const size = axis === "x" ? "width" : "height";
    const sign = backwards ? -1 : 1;
    const order = boxes.map((_, i) => i).sort((a, b) => sign * (boxes[a].was.centre[axis] - boxes[b].was.centre[axis] || a - b));
    const starts: number[] = [];
    order.forEach((b, index) => {
      const needed = order.slice(0, index).flatMap((a) => {
        const own = gap(a, b, axis);
        const other = gap(a, b, axis === "x" ? "y" : "x");
        const overlapping = own < 0 && other < 0 && (own > other || (own === other && axis === "x"));
        return own >= 0 || overlapping ? [starts[a] + boxes[a].now[size] + (overlapping ? GROUP_GAP : own)] : [];
      });
      starts[b] = needed.length > 0 ? Math.max(...needed) : sign * boxes[b].now.centre[axis] - boxes[b].now[size] / 2;
    });
    return boxes.map((box, i) => sign * (starts[i] + box.now[size] / 2));
  };
  const [fromLeft, fromRight, down] = [place("x", false), place("x", true), place("y", false)];
  const next = { ...after };
  boxes.forEach(({ id, own, now }, i) => {
    const dx = Math.round((fromLeft[i] + fromRight[i]) / 2 - now.centre.x);
    const dy = Math.round(down[i] - now.centre.y);
    for (const key of [id, ...own.map((device) => `device-${device.id}`)]) {
      if (after[key]) next[key] = { x: after[key].x + dx, y: after[key].y + dy };
    }
  });
  return next;
}

/**
 * Places a group whose rows have just changed. The other groups make room for it, unless that leaves its links
 * running across its own devices: then it goes above or below them instead, in line with what it is linked to.
 */
export function placeReshapedGroup({ group, relationships, ...move }: Move & { group: string; relationships: Relationship[] }): Record<string, Point> {
  const { devices, before, after } = move;
  const kept = groupsCollide(move) ? keepGroupsApart(move) : after;
  const own = new Set(devices.filter((device) => (device.topology_group ?? "Ungrouped") === group && device.status !== "disabled").map((device) => `device-${device.id}`));
  const links = relationships.flatMap((link) => {
    const [a, b] = [`device-${link.source_device_id}`, `device-${link.target_device_id}`];
    return own.has(a) === own.has(b) ? [] : [own.has(a) ? { inner: a, outer: b } : { inner: b, outer: a }];
  }).filter(({ inner, outer }) => before[inner] && before[outer]);
  const covered = (places: Record<string, Point>) => links.reduce((sum, { inner, outer }) => sum
    + [...own].filter((id) => id !== inner && places[id] && touches(places[outer], places[inner], places[id], ICON_REACH)).length, 0);
  if (covered(kept) <= covered(before)) return kept;

  const boxes = groupBoxes({ ...move, before: after });
  const target = boxes.find((box) => box.id === groupId(group));
  if (!target) return kept;
  const { width, height, centre } = target.now;
  const x = links.reduce((sum, { outer }) => sum + after[outer].x, 0) / links.length;
  const inWay = boxes.filter((box) => box !== target && Math.abs(box.now.centre.x - x) < (box.now.width + width) / 2 + GROUP_GAP).map((box) => box.now);
  if (inWay.length === 0) return kept;
  const above = Math.min(...inWay.map((box) => box.centre.y - box.height / 2)) - DRAWN_GAPS.height - height / 2;
  const below = Math.max(...inWay.map((box) => box.centre.y + box.height / 2)) + DRAWN_GAPS.height + height / 2;
  let best = kept;
  for (const y of [below, above]) {
    const next = { ...after };
    for (const id of [target.id, ...target.own.map((device) => `device-${device.id}`)]) {
      if (after[id]) next[id] = { x: Math.round(after[id].x + x - centre.x), y: Math.round(after[id].y + y - centre.y) };
    }
    if (covered(next) < covered(best)) best = next;
  }
  return best;
}
