import type { Device, Relationship } from "../api/client";
import { ipSortKey } from "./ip";
import { relationshipVisualSourceNodeId, relationshipVisualTargetNodeId } from "./relationship";
import { compareDevices, deviceHierarchyLevel } from "./sort";

type Point = { x: number; y: number };
/** Positions around a lead device at 0,0, with how far they reach either side of it. */
type Branch = { left: number; right: number; bottom: number; places: Map<string, Point> };

/** How much wider a group is drawn than the pitch the whole-map search was tuned with. */
export const ROOM = 1.22;
export const CELL_X = 126 * ROOM;
export const CELL_Y = 112 * ROOM;
const TIER_Y = 142 * ROOM;
const MIN_LABEL_WIDTH = 86;
const MAX_LABEL_WIDTH = 170;
const LABEL_CHAR_WIDTH = 8;
const MANY_LEAVES = 10;
/** From this many devices a block keeps to its columns; a smaller one centres its last row. */
const SEQUENCE_BLOCK = 12;
/** A chain of up to this many devices may stand top to bottom when nobody chose Per row. */
const LONGEST_LADDER = 3;

const LABEL_CLEARANCE = 75;
const LABEL_GAP = 50;

const nodeId = (id: number) => `device-${id}`;

function isGateway(device: Device, gateway: string | null) {
  if (gateway) return device.ip_address === gateway;
  return device.ip_address.endsWith(".1") || (device.device_type ?? "").toLowerCase().includes("gateway");
}

function shift(places: Map<string, Point>, dx: number, dy: number, into: Map<string, Point>) {
  for (const [id, place] of places) into.set(id, { x: place.x + dx, y: place.y + dy });
}

/**
 * Lays a group out the way its links read: the gateway at the top, whatever hangs
 * off it fanned out below, and devices without links in a block underneath.
 * `perRow` sets how wide the group may get; `mirrored` swaps the branches left to right.
 * A device linked to another group goes at the end of its row, on the right unless mirrored.
 * `exact` is for a Per row the user chose: plain rows of that number, however wide they get. Links only
 * decide who stands beside whom, and a device with several links under it ends its row.
 * A longer chain of links is always laid out in rows, as a tree would be a single column.
 */
export function layoutGroupDevices({ devices, relationships, perRow, spacingScale, gateway, mirrored = false, exact = false }: {
  devices: Device[];
  relationships: Relationship[];
  perRow: number;
  spacingScale: number;
  gateway: string | null;
  mirrored?: boolean;
  exact?: boolean;
}): Map<string, Point> {
  const labelScale = (ROOM * spacingScale) / 1.2;
  const cellX = CELL_X * spacingScale;
  const cellY = CELL_Y * spacingScale;
  const tierY = TIER_Y * spacingScale;
  const byId = new Map(devices.map((device) => [device.id, device]));
  const near = new Map<number, Map<number, number>>(devices.map((device) => [device.id, new Map()]));
  const fedBy = new Map<number, Set<number>>(devices.map((device) => [device.id, new Set()]));
  const reachesOut = new Map<number, number>();

  for (const link of relationships) {
    const { source_device_id: from, target_device_id: to } = link;
    if (from === to) continue;
    const label = Math.min(MAX_LABEL_WIDTH, Math.max(MIN_LABEL_WIDTH, link.relationship_type.length * LABEL_CHAR_WIDTH + 22));
    if (byId.has(from) && byId.has(to)) {
      near.get(from)!.set(to, Math.max(label, near.get(from)!.get(to) ?? 0));
      near.get(to)!.set(from, Math.max(label, near.get(to)!.get(from) ?? 0));
      fedBy.get(to)!.add(from);
    } else {
      const drawnFrom = [relationshipVisualSourceNodeId(link), relationshipVisualTargetNodeId(link)];
      for (const id of [from, to]) if (byId.has(id) && drawnFrom.includes(nodeId(id))) reachesOut.set(id, Math.max(label, reachesOut.get(id) ?? 0));
    }
  }

  const degree = (id: number) => near.get(id)!.size;
  const isLead = (device: Device) => isGateway(device, gateway) || deviceHierarchyLevel(device) <= 1
    || (degree(device.id) > 1 && /\bgateway\b/i.test(`${device.display_name ?? ""} ${device.hostname ?? ""}`));
  const feeders = (device: Device) => [...fedBy.get(device.id)!].filter((id) => isLead(byId.get(id)!) && !fedBy.get(id)!.has(device.id)).length;
  const pickRoot = (members: Device[]) => {
    const leads = members.filter(isLead);
    return [...(leads.length > 0 ? leads : members)].sort((a, b) =>
      (leads.length > 0 ? feeders(a) - feeders(b) || Number(isGateway(b, gateway)) - Number(isGateway(a, gateway)) : 0)
      || degree(b.id) - degree(a.id)
      || deviceHierarchyLevel(a) - deviceHierarchyLevel(b)
      || compareDevices(a, b))[0];
  };

  const seen = new Set<number>();
  const trees: Device[][] = [];
  const loose: Device[] = [];
  for (const device of devices) {
    if (seen.has(device.id)) continue;
    seen.add(device.id);
    const members = [device];
    for (const member of members) {
      for (const id of near.get(member.id)!.keys()) {
        if (seen.has(id)) continue;
        seen.add(id);
        members.push(byId.get(id)!);
      }
    }
    if (members.length > 1) trees.push(members);
    else loose.push(device);
  }

  const width = Math.max(1, perRow - 1) * cellX;
  const stepFor = (labels: number[]) => Math.max(cellX, 2 * (Math.max(MIN_LABEL_WIDTH, ...labels) + LABEL_GAP) * labelScale);

  const inRows = (list: Device[], step: number, rowY: number, limit: number, onColumns = false): Branch => {
    const places = new Map<string, Point>();
    const rowCount = Math.ceil(list.length / Math.max(1, limit));
    const each = Math.ceil(list.length / rowCount);
    list.forEach((device, index) => {
      const row = Math.floor(index / each);
      const inRow = onColumns ? each : Math.min(each, list.length - row * each);
      places.set(nodeId(device.id), { x: ((index % each) - (inRow - 1) / 2) * step, y: row * rowY });
    });
    const half = ((Math.min(each, list.length) - 1) / 2) * step;
    return { left: half, right: half, bottom: (rowCount - 1) * rowY, places };
  };

  const inOrder = <T,>(list: T[]) => (mirrored ? [...list].reverse() : list);
  /** Two columns either side of the lead, so links to lower rows run between them. */
  const inPairs = (list: Device[], reach: number): Branch => {
    const places = new Map<string, Point>();
    list.forEach((device, index) => {
      const alone = index === list.length - 1 && index % 2 === 0;
      places.set(nodeId(device.id), { x: alone ? 0 : index % 2 === 0 ? -reach : reach, y: Math.floor(index / 2) * tierY * 0.9 });
    });
    return { left: reach, right: reach, bottom: (Math.ceil(list.length / 2) - 1) * tierY * 0.9, places };
  };

  const childrenFrom = (root: Device) => {
    const children = new Map<number, Device[]>([[root.id, []]]);
    for (const [id, own] of children) {
      const next = [...near.get(id)!.keys()].filter((other) => !children.has(other)).map((other) => byId.get(other)!).sort(compareDevices);
      for (const child of next) {
        own.push(child);
        children.set(child.id, []);
      }
    }
    return children;
  };

  /** Rows of linked devices: a chain runs along them, and whatever hangs off a branching device starts below it. */
  const linkedRuns = (members: Device[]): Device[][] => {
    const root = pickRoot(members);
    const children = childrenFrom(root);
    const runFrom = (device: Device) => {
      const run = [device];
      for (let own = children.get(device.id)!; own.length === 1; own = children.get(own[0].id)!) run.push(own[0]);
      return run;
    };
    const branches = (device: Device) => children.get(device.id)!.length > 1;
    const arms = children.get(root.id)!.map(runFrom).sort((a, b) => a.length - b.length);
    if (arms.length === 2 && !arms.some((arm) => branches(arm[arm.length - 1]))) return [[...arms[0]].reverse().concat(root, arms[1])];
    const first = runFrom(root);
    const runs = [first];
    const waiting = [first[first.length - 1]];
    for (const device of waiting) {
      const own = children.get(device.id)!.map(runFrom).sort((a, b) => a.length - b.length);
      if (own.length > 0) runs.push(own.flat());
      waiting.push(...own.map((run) => run[run.length - 1]).filter(branches));
    }
    return runs;
  };

  const plainRows = (runs: Device[][], step: number, rowY: number): Map<string, Point> => {
    const each = Math.max(1, perRow);
    const rows = runs.flatMap((run) => Array.from({ length: Math.ceil(run.length / each) }, (_, row) => run.slice(row * each, (row + 1) * each)));
    const onColumns = runs.length === 1 && devices.length >= SEQUENCE_BLOCK;
    const widest = Math.max(...rows.map((row) => row.length));
    const places = new Map<string, Point>();
    let end = { x: 0, back: mirrored };
    rows.forEach((row, index) => {
      const above = rows[index - 1];
      // A chain that carries on below turns back, so its link drops straight down.
      const turns = above !== undefined && !runs.some((run) => run[0] === row[0]) && near.get(above[above.length - 1].id)!.has(row[0].id);
      const back = turns ? !end.back : mirrored;
      const way = back ? -1 : 1;
      const from = turns ? end.x : -way * (((onColumns ? widest : row.length) - 1) / 2) * step;
      row.forEach((device, column) => places.set(nodeId(device.id), { x: from + way * column * step, y: index * rowY }));
      end = { x: from + way * (row.length - 1) * step, back };
    });
    return places;
  };

  const buildTree = (members: Device[]): Branch => {
    const root = pickRoot(members);
    const children = childrenFrom(root);
    const grow = (device: Device): Branch => {
      const own = children.get(device.id)!;
      const places = new Map<string, Point>([[nodeId(device.id), { x: 0, y: 0 }]]);
      if (own.length === 0) return { left: 0, right: 0, bottom: 0, places };
      const leaves = own.filter((child) => children.get(child.id)!.length === 0);
      const forks = own.filter((child) => children.get(child.id)!.length > 0).map(grow);
      const labels = own.map((child) => near.get(device.id)!.get(child.id)!);
      const step = stepFor(labels);
      const parts = inOrder(forks);
      if (leaves.length > 0) {
        const pairReach = (Math.max(...labels) + LABEL_CLEARANCE) * labelScale;
        const fits = (leaves.length - 1) * step <= Math.max(width, step);
        parts.splice(Math.ceil(forks.length / 2), 0, leaves.length > MANY_LEAVES
          ? inRows(inOrder(leaves), cellX, cellY, perRow)
          : fits ? inRows(inOrder(leaves), step, tierY, leaves.length) : inPairs(inOrder(leaves), pairReach));
      }
      let cursor = 0;
      const centres = parts.map((part, index) => {
        if (index > 0) cursor += parts[index - 1].right + step + part.left;
        return cursor;
      });
      const middle = (centres[0] - parts[0].left + centres[centres.length - 1] + parts[parts.length - 1].right) / 2;
      parts.forEach((part, index) => shift(part.places, centres[index] - middle, tierY, places));
      const half = middle - centres[0] + parts[0].left;
      return { left: half, right: half, bottom: tierY + Math.max(...parts.map((part) => part.bottom)), places };
    };
    return grow(root);
  };

  const gatewayFirst = [...trees].sort((a, b) => Number(b.some((d) => isGateway(d, gateway))) - Number(a.some((d) => isGateway(d, gateway))) || b.length - a.length);
  const headTree = gatewayFirst[0]?.some((device) => isGateway(device, gateway)) ? gatewayFirst.shift()! : null;
  const headDevice = headTree ? null : loose.find((device) => isGateway(device, gateway)) ?? null;
  const rest = loose.filter((device) => device !== headDevice)
    .sort((a, b) => ipSortKey(a.ip_address).localeCompare(ipSortKey(b.ip_address)) || a.id - b.id);
  const entries = rest.filter((device) => reachesOut.has(device.id));
  const spreadEntries = entries.length > 1 && entries.length <= MANY_LEAVES;
  const block = rest.filter((device) => !spreadEntries || !reachesOut.has(device.id));
  if (entries.length === 1) {
    block.splice(block.indexOf(entries[0]), 1);
    const firstRow = Math.ceil((block.length + 1) / Math.ceil((block.length + 1) / Math.max(1, perRow)));
    block.splice(mirrored ? 0 : firstRow - 1, 0, entries[0]);
  }

  const allTrees = headTree ? [headTree, ...gatewayFirst] : gatewayFirst;
  const isChain = (members: Device[]) => {
    const runs = linkedRuns(members);
    return members.length > LONGEST_LADDER && runs.length === 1 && runs[0][0] === pickRoot(members);
  };
  if (exact || (allTrees.length > 0 && allTrees.every(isChain))) {
    const others = [...(headDevice ? [headDevice] : []), ...(spreadEntries ? entries : []), ...block];
    const runs: Device[][] = [];
    const branched = (run: Device[][]) => run.length > 1;
    const linked = allTrees.map(linkedRuns).sort((a, b) => Number(branched(b)) - Number(branched(a)));
    linked.forEach((own, index) => {
      if (index > 0 && !branched(own)) runs[runs.length - 1].push(...own[0]);
      else runs.push(...own.map((run) => [...run]));
    });
    if (runs.length > 0) runs[runs.length - 1].push(...others);
    else runs.push(others);
    const inside = Math.max(MIN_LABEL_WIDTH, ...[...near.values()].flatMap((own) => [...own.values()]));
    const step = Math.max(
      spreadEntries ? stepFor(entries.map((device) => reachesOut.get(device.id)!)) : cellX,
      linked.some(branched) ? stepFor([inside]) : (inside + LABEL_GAP) * labelScale,
    );
    return plainRows(runs, step, linked.length > 0 ? tierY : cellY);
  }

  const result = new Map<string, Point>();
  let y = 0;
  const add = (part: Branch, gap: number) => {
    shift(part.places, (part.left - part.right) / 2, y, result);
    y += part.bottom + gap;
  };
  if (headTree) add(buildTree(headTree), cellY);
  if (headDevice) add({ left: 0, right: 0, bottom: 0, places: new Map([[nodeId(headDevice.id), { x: 0, y: 0 }]]) }, cellY);
  let line: Branch | null = null;
  for (const members of inOrder(gatewayFirst)) {
    const tree = buildTree(members);
    if (line && line.left + line.right + cellX + tree.left + tree.right > width) {
      add(line, cellY);
      line = null;
    }
    if (!line) {
      line = tree;
      continue;
    }
    const places: Map<string, Point> = new Map(line.places);
    shift(tree.places, line.right + cellX + tree.left, 0, places);
    line = { left: line.left, right: line.right + cellX + tree.left + tree.right, bottom: Math.max(line.bottom, tree.bottom), places };
  }
  if (line) add(line, cellY);
  if (spreadEntries) {
    const step = stepFor(entries.map((device) => reachesOut.get(device.id)!));
    add(inRows(inOrder(entries), step, cellY, Math.max(Math.min(2, entries.length - 1), Math.floor(width / step) + 1)), cellY);
  }
  if (block.length > 0) add(inRows(block, cellX, cellY, perRow, block.length >= SEQUENCE_BLOCK), cellY);
  return result;
}
