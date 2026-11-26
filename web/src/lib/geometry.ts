/** Shared geometry helpers, used by activity / decompose / calibration (avoids circular imports). */

export interface Point {
  x: number;
  y: number;
}

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Palm reference size: max of wrist(0)-middle MCP(9) and index MCP(5)-pinky MCP(17). */
export const palmSize = (p: Point[]) =>
  Math.max(distance(p[0]!, p[9]!), distance(p[5]!, p[17]!), 1e-3);

/** Centroid of the given landmark indices. */
export function centroid(pts: Point[], idx: readonly number[]): Point {
  let x = 0;
  let y = 0;
  for (const i of idx) {
    x += pts[i]!.x;
    y += pts[i]!.y;
  }
  return { x: x / idx.length, y: y / idx.length };
}

/** Percentile of an already ascending-sorted array (p=0.5 is the median). */
export function percentileSorted(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const i = Math.min(sortedAsc.length - 1, Math.max(0, Math.round((sortedAsc.length - 1) * p)));
  return sortedAsc[i]!;
}
