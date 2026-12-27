export type Rect = { x1: number; y1: number; x2: number; y2: number };
type Point = { x: number; y: number };

const TITLE_HEIGHT = 20;
const TITLE_INSET = 12;
const TITLE_TOP = 10;
const TITLE_GAP = 6;
const PILL_EXTRA = 26;
const CELL = 120;
/** Places along a link to try for its label, nearest the middle first. */
const STOPS = Array.from({ length: 29 }, (_, i) => 0.5 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.025);
const COARSE_STOPS = STOPS.filter((_, i) => i % 4 === 0 || i % 4 === 3);
/** Above this many links the map is too full for every label to find room, so less time goes on looking. */
const MANY_LINKS = 150;

let context: CanvasRenderingContext2D | null = null;
let family = "";
const widths = new Map<string, number>();

function textWidth(text: string, size: number, weight: number) {
  const key = `${weight} ${size} ${text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  context ??= document.createElement("canvas").getContext("2d");
  family ||= getComputedStyle(document.body).fontFamily;
  if (!context) return text.length * size * 0.6;
  context.font = `${weight} ${size}px ${family}`;
  const width = context.measureText(text).width;
  if (widths.size > 5000) widths.clear();
  // A web font still loading would leave the fallback font's width behind.
  if (document.fonts.status === "loaded") widths.set(key, width);
  return width;
}

const overlapArea = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));

export type TitleBox = Rect & { label: string; online: number; down: number };
export type Title = { x: number; y: number; width: number; above: boolean };

const nameWidth = (box: TitleBox) => 21 + textWidth(box.label, 12, 700);
const countsWidth = (box: TitleBox) => 14 + textWidth(String(box.online), 12, 700) + (box.down > 0 ? PILL_EXTRA + textWidth(`${box.down} down`, 12, 700) : 0);

/**
 * Titles keep their size on screen while boxes shrink with the zoom. A title sits
 * inside its box while it fits there clear of the devices, and just above it otherwise.
 */
export function placeTitles(boxes: TitleBox[], devices: Rect[]): Title[] {
  const titles: Title[] = new Array(boxes.length);
  const outside: { index: number; needed: number; centre: number; y: number }[] = [];
  boxes.forEach((box, index) => {
    const needed = Math.ceil(nameWidth(box) + 12 + countsWidth(box)) + 4;
    const inner = box.x2 - box.x1 - TITLE_INSET * 2;
    const row = { x1: box.x1, x2: box.x2, y1: box.y1, y2: box.y1 + TITLE_TOP + TITLE_HEIGHT };
    if (inner >= needed && !devices.some((device) => overlapArea(row, device) > 0)) {
      titles[index] = { x: box.x1 + TITLE_INSET, y: box.y1 + TITLE_TOP, width: inner, above: false };
    } else {
      outside.push({ index, needed: Math.max(needed, box.x2 - box.x1), centre: (box.x1 + box.x2) / 2, y: box.y1 - TITLE_HEIGHT });
    }
  });
  outside.sort((a, b) => a.centre - b.centre || a.index - b.index);
  const sameRow = (a: { y: number }, b: { y: number }) => Math.abs(a.y - b.y) < TITLE_HEIGHT;
  // Neighbouring titles that would meet share the shift between them.
  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    outside.forEach((title, i) => {
      for (const next of outside.slice(i + 1)) {
        const short = (title.needed + next.needed) / 2 + TITLE_GAP - (next.centre - title.centre);
        if (short <= 0.5 || !sameRow(title, next)) continue;
        title.centre -= short / 2;
        next.centre += short / 2;
        moved = true;
      }
    });
    if (!moved) break;
  }
  const taken: Rect[] = [];
  for (const { index, needed, centre, y } of outside) {
    const box = boxes[index];
    const middle = (box.x1 + box.x2) / 2;
    let left = -Infinity;
    let right = Infinity;
    for (const other of [...boxes.filter((candidate) => candidate !== box), ...taken]) {
      if (other.y1 >= box.y1 || other.y2 <= y) continue;
      if ((other.x1 + other.x2) / 2 < middle) left = Math.max(left, other.x2 + TITLE_GAP);
      else right = Math.min(right, other.x1 - TITLE_GAP);
    }
    const width = Math.max(40, Math.min(needed, right - left));
    const x = Math.max(left, Math.min(right - width, centre - width / 2));
    titles[index] = { x, y, width, above: true };
    taken.push({ x1: x, x2: x + width, y1: y, y2: box.y1 });
  }
  return titles;
}

/** The parts of a title that hold text, so a link label may still use the gap between them. */
export function titleRects(title: Title, box: TitleBox): Rect[] {
  const y1 = title.y - 2;
  const y2 = title.y + TITLE_HEIGHT;
  const name = Math.min(title.width, nameWidth(box));
  const counts = countsWidth(box);
  return [
    { x1: title.x, x2: title.x + name + 4, y1, y2 },
    { x1: title.x + title.width - counts - 4, x2: title.x + title.width, y1, y2 },
  ];
}

export type LinkLabel = { from: Point; to: Point; middle: Point; label: string; speed: string | null };

/** Slides each label along its own link to the spot nearest the middle that covers the least, or beside the link when nowhere on it is free. */
export function placeLinkLabels(links: LinkLabel[], obstacles: Rect[], fontSize: number, scale: number): Point[] {
  const many = links.length > MANY_LINKS;
  const stops = many ? COARSE_STOPS : STOPS;
  const grid = new Map<number, Rect[]>();
  const cells = (rect: Rect) => {
    const keys: number[] = [];
    for (let x = Math.floor(rect.x1 / CELL); x <= Math.floor(rect.x2 / CELL); x++) {
      for (let y = Math.floor(rect.y1 / CELL); y <= Math.floor(rect.y2 / CELL); y++) keys.push(x * 100003 + y);
    }
    return keys;
  };
  const block = (rect: Rect) => {
    for (const key of cells(rect)) {
      const cell = grid.get(key);
      if (cell) cell.push(rect);
      else grid.set(key, [rect]);
    }
  };
  const unblock = (rect: Rect) => {
    for (const key of cells(rect)) grid.set(key, (grid.get(key) ?? []).filter((other) => other !== rect));
  };
  obstacles.forEach(block);
  const covered = (rect: Rect) => {
    let area = 0;
    for (const key of cells(rect)) for (const other of grid.get(key) ?? []) area += overlapArea(rect, other);
    return area;
  };
  const spots: Point[] = new Array(links.length);
  const length = ({ from, to }: LinkLabel) => Math.hypot(to.x - from.x, to.y - from.y);
  // Short links have the least choice, so they go first.
  const order = links.map((_, index) => index).sort((a, b) => length(links[a]) - length(links[b]) || a - b);
  const placed: Rect[] = new Array(links.length);
  const place = (index: number) => {
    const { from, to, middle, label, speed } = links[index];
    const width = (Math.max(86, 22 + Math.max(textWidth(label, fontSize, 600), speed ? textWidth(speed, fontSize, 700) : 0)) * scale) / 2 + 2;
    const height = ((16 + fontSize * 1.1 * (speed ? 2 : 1) + (speed ? 5 : 0)) * scale) / 2 + 2;
    const rectAt = ({ x, y }: Point) => ({ x1: x - width, x2: x + width, y1: y - height, y2: y + height });
    const bow = { x: middle.x - (from.x + to.x) / 2, y: middle.y - (from.y + to.y) / 2 };
    let best = middle;
    let least = Infinity;
    const span = length(links[index]) || 1;
    const across = { x: -(to.y - from.y) / span, y: (to.x - from.x) / span };
    const beside = Math.abs(across.x) * width + Math.abs(across.y) * height;
    for (const shift of many ? [0] : [0, beside, -beside]) {
      for (const stop of stops) {
        const bend = 4 * stop * (1 - stop);
        const spot = {
          x: from.x + (to.x - from.x) * stop + bow.x * bend + across.x * shift,
          y: from.y + (to.y - from.y) * stop + bow.y * bend + across.y * shift,
        };
        const area = covered(rectAt(spot));
        if (area < least - 1) [best, least] = [spot, area];
        if (least === 0) break;
      }
      if (least === 0) break;
    }
    spots[index] = best;
    placed[index] = rectAt(best);
    block(placed[index]);
  };
  order.forEach(place);
  // A label that still covers something, or is covered, gets another go now the rest have settled.
  for (let pass = 0; pass < (many ? 0 : 3); pass++) {
    let clear = true;
    for (const index of order) {
      unblock(placed[index]);
      if (covered(placed[index]) > 0) {
        clear = false;
        place(index);
      } else block(placed[index]);
    }
    if (clear) break;
  }
  return spots;
}
