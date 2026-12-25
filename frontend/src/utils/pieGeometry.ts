/** Pure layout for pie charts; drawing and interaction live in components/PieChart.tsx. */
export type PieItem = { label: string; value: number; color: string; parts?: PieItem[] };
export type PieSlice<T extends PieItem = PieItem> = T & { start: number; end: number; mid: number };
export type PieCallout = { index: number; right: boolean; x: number; y: number; line: string };
type Point = [number, number];

export const PIE_SIZE = 152;
export const PIE_RADIUS = PIE_SIZE / 2 - 3;
export const PIE_MAX_SLICES = 8;
const GAP = 2, MIN_ARC = 5, LABEL_HEIGHT = 32, TOP = 14;

/** Past the limit, the smallest slices become one grey Other slice; the rest keep their order. */
export function groupSmallSlices(items: PieItem[]): PieItem[] {
  const live = items.filter(item => item.value > 0);
  if (live.length <= PIE_MAX_SLICES) return items;
  const kept = new Set([...live].sort((a, b) => b.value - a.value).slice(0, PIE_MAX_SLICES - 1));
  const parts = live.filter(item => !kept.has(item));
  return [...live.filter(item => kept.has(item)), { label: `Other (${parts.length})`, value: parts.reduce((sum, item) => sum + item.value, 0), color: "var(--dash-muted)", parts }];
}

/** The second and later uses of a colour get a tint, so equal-coloured slices stay distinct. */
export function tintRepeats(items: PieItem[]): PieItem[] {
  const seen = new Map<string, number>();
  return items.map(item => {
    const key = item.color.toLowerCase(), used = seen.get(key) ?? 0;
    if (item.value <= 0) return item;
    seen.set(key, used + 1);
    return used ? { ...item, color: `color-mix(in srgb, ${item.color} ${Math.max(30, 82 - used * 20)}%, var(--nm-chart-gap))` } : item;
  });
}

/** Slices start at 12 o'clock. Very small ones are widened to a visible minimum, taken from the larger ones. */
export function pieSlices<T extends PieItem>(items: T[], radius = PIE_RADIUS): PieSlice<T>[] {
  const live = items.filter(item => item.value > 0), total = live.reduce((sum, item) => sum + item.value, 0);
  const smallest = live.length > 1 ? (MIN_ARC + GAP) / radius : 0;
  const raw = live.map(item => item.value / total * 2 * Math.PI);
  const missing = raw.reduce((sum, angle) => sum + Math.max(0, smallest - angle), 0);
  const spare = raw.reduce((sum, angle) => sum + Math.max(0, angle - smallest), 0) || 1;
  let at = -Math.PI / 2;
  return live.map((item, i) => {
    const angle = raw[i] < smallest ? smallest : raw[i] - missing * (raw[i] - smallest) / spare, start = at;
    at += angle;
    return { ...item, start, end: at, mid: live.length === 1 ? 0 : start + angle / 2 };
  });
}

export const pointAt = (centre: Point, radius: number, angle: number): Point => [centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)];

export function slicePath(centre: Point, radius: number, start: number, end: number) {
  if (end - start > 2 * Math.PI - 1e-6) return `M${centre[0] - radius},${centre[1]}a${radius},${radius} 0 1,1 ${2 * radius},0a${radius},${radius} 0 1,1 ${-2 * radius},0Z`;
  return `M${centre}L${pointAt(centre, radius, start)}A${radius},${radius} 0 ${end - start > Math.PI ? 1 : 0},1 ${pointAt(centre, radius, end)}Z`;
}

/** A wider invisible target over a slice too small to point at. */
export function sliceTarget(centre: Point, radius: number, slice: PieSlice) {
  const half = 8 / radius;
  if (slice.end - slice.start >= half * 2) return null;
  const from = slice.mid - half, to = slice.mid + half, outer = radius + 6;
  return `M${pointAt(centre, radius * .55, from)}L${pointAt(centre, outer, from)}A${outer},${outer} 0 0,1 ${pointAt(centre, outer, to)}L${pointAt(centre, radius * .55, to)}Z`;
}

/** Labels either side of the pie, or null when they do not fit or a line would cross a slice. */
export function placeCallouts(slices: PieSlice[], centre: Point, radius: number, height: number): PieCallout[] | null {
  const placed: PieCallout[] = [];
  for (const right of [false, true]) {
    const side = slices.map((slice, index) => ({ index, mid: slice.mid, y: pointAt(centre, radius, slice.mid)[1] }))
      .filter(entry => Math.cos(entry.mid) >= -1e-9 === right).sort((a, b) => a.y - b.y);
    side.forEach((entry, i) => { entry.y = Math.max(entry.y, i ? side[i - 1].y + LABEL_HEIGHT : TOP); });
    for (let i = side.length - 1, floor = height - TOP; i >= 0; i--) { side[i].y = Math.min(side[i].y, floor); floor = side[i].y - LABEL_HEIGHT; }
    if (side.length && side[0].y < TOP) return null;
    for (const { index, mid, y } of side) {
      const out = right ? 1 : -1, from = pointAt(centre, radius + 2, mid), elbow: Point = [centre[0] + out * (radius + 9), y];
      for (let t = .1; t < 1; t += .1) if (Math.hypot(from[0] + (elbow[0] - from[0]) * t - centre[0], from[1] + (elbow[1] - from[1]) * t - centre[1]) < radius) return null;
      const end = centre[0] + out * (radius + 17);
      placed.push({ index, right, x: end + out * 6, y, line: `M${from}L${elbow}L${end},${y}` });
    }
  }
  return placed.sort((a, b) => a.index - b.index);
}

export function shareText(value: number, total: number) {
  const share = total ? value / total * 100 : 0;
  return share > 0 && share < 1 ? "<1%" : share > 99 && share < 100 ? ">99%" : `${Math.round(share)}%`;
}
