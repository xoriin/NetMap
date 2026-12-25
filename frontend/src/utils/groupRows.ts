type Point = { x: number; y: number };

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const gaps = (values: number[]) => values.slice(1).map((value, index) => value - values[index]);

/** Evens out a group's rows without changing which device sits where: same rows, same order along each row. */
export function straightenRows(places: Record<string, Point>, { cellX, cellY }: { cellX: number; cellY: number }): Record<string, Point> {
  const entries = Object.entries(places).sort(([, a], [, b]) => a.y - b.y || a.x - b.x);
  if (entries.length < 2) return places;

  const rows: Array<Array<[string, Point]>> = [];
  for (const entry of entries) {
    const row = rows[rows.length - 1];
    if (row && entry[1].y - average(row.map(([, place]) => place.y)) <= cellY / 2) row.push(entry);
    else rows.push([entry]);
  }
  for (const row of rows) row.sort(([, a], [, b]) => a.x - b.x);

  const steps = rows.flatMap((row) => gaps(row.map(([, place]) => place.x)));
  const oldX = steps.length > 0 ? Math.max(1, median(steps)) : cellX;
  const pitchX = Math.round(Math.max(cellX, oldX) / 2) * 2;
  const heights = rows.map((row) => average(row.map(([, place]) => place.y)));
  const pitchY = Math.round(rows.length > 1 ? Math.max(cellY, median(gaps(heights))) : cellY);

  const middles = rows.map((row) => (row[0][1].x + row[row.length - 1][1].x) / 2);
  const widest = rows.reduce((best, row, index) => (row.length > rows[best].length ? index : best), 0);
  const anchor = Math.round(middles[widest]);
  const top = Math.round(heights[0]);

  return Object.fromEntries(rows.flatMap((row, index) => {
    // Whole cells for rows that share columns with the widest row, half cells for rows that sit between them.
    const centre = anchor + Math.round((middles[index] - middles[widest]) / (oldX / 2)) * (pitchX / 2);
    return row.map(([id], column) => [id, { x: centre + (column - (row.length - 1) / 2) * pitchX, y: top + index * pitchY }]);
  }));
}
