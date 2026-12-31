// Which edge is under a point. Sigma can pick edges itself, but only at the pixels it drew: it
// misses the gaps of a dashed line, and a line one pixel wide is hard to hit. This measures the
// distance instead, once per question.

import type { CanvasGraph } from "./graph.js";
import { distanceToLoop, loopsOf } from "./loops.js";

type Point = { x: number; y: number };

/** How far beside a line, in pixels, still counts as on it. */
const REACH = 6;

function distanceToLine(p: Point, a: Point, b: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = dx * dx + dy * dy;
  const along = length === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - a.x - along * dx, p.y - a.y - along * dy);
}

/**
 * The drawn edge nearest to `point`, or null if none is within reach. `toScreen` takes a place in
 * the graph to pixels, and `widthOf` the size of an edge or a node to the pixels it is drawn with.
 */
export function edgeAt(graph: CanvasGraph, point: Point, toScreen: (at: Point) => Point, widthOf: (size: number) => number = (size) => size): string | null {
  const ends = new Map<string, Point>();
  graph.forEachNode((id, { x, y, hidden }) => {
    if (!hidden) ends.set(id, toScreen({ x, y }));
  });
  let nearest: string | null = null;
  let least = REACH;
  const loops = new Map(loopsOf(graph, toScreen, widthOf).map((loop) => [loop.edge, loop]));
  graph.forEachEdge((id, { hidden, size }, source, target) => {
    const [a, b, loop] = [ends.get(source), ends.get(target), loops.get(id)];
    if (hidden || !a || !b) return;
    const away = Math.max(0, (loop ? distanceToLoop(point, loop) : distanceToLine(point, a, b)) - widthOf(size) / 2);
    // Of two on the same spot, the later one is drawn on top.
    if (away <= least) {
      nearest = id;
      least = away;
    }
  });
  return nearest;
}
