// The part of the graph that the fitted camera shows. Sigma would work it out again from the
// nodes on every frame, so a running layout made the whole picture jump. Here the canvas owns
// it: it eases toward the graph while the layout runs, and holds still while someone pans,
// zooms, or drags.

import type { CanvasGraph } from "./graph.js";

export interface ViewBox {
  x: [number, number];
  y: [number, number];
}

/** The box around every node that is shown, or null if none is. */
export function extentOf(graph: CanvasGraph): ViewBox | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  graph.forEachNode((_id, a) => {
    if (a.hidden) return;
    minX = Math.min(minX, a.x);
    maxX = Math.max(maxX, a.x);
    minY = Math.min(minY, a.y);
    maxY = Math.max(maxY, a.y);
  });
  return minX <= maxX && minY <= maxY ? { x: [minX, maxX], y: [minY, maxY] } : null;
}

export const reducedMotion = (): boolean =>
  typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const widened = ([low, high]: [number, number], least: number): [number, number] => {
  const short = (least - (high - low)) / 2;
  return short > 0 ? [low - short, high + short] : [low, high];
};

/** `box`, grown around its centre to at least `width` by `height`. */
export function atLeast(box: ViewBox, width: number, height: number): ViewBox {
  return { x: widened(box.x, width), y: widened(box.y, height) };
}

/** A step from one box toward another: `amount` 0 stays, 1 arrives. Arrives once the rest of the way is too small to see. */
export function approach(from: ViewBox, to: ViewBox, amount: number): ViewBox {
  const size = Math.max(to.x[1] - to.x[0], to.y[1] - to.y[0], 1e-9);
  const gap = Math.max(...[0, 1].flatMap((i) => [Math.abs(to.x[i]! - from.x[i]!), Math.abs(to.y[i]! - from.y[i]!)]));
  if (amount >= 1 || gap < size * 0.002) return to;
  const step = (a: [number, number], b: [number, number]): [number, number] => [
    a[0] + (b[0] - a[0]) * amount,
    a[1] + (b[1] - a[1]) * amount,
  ];
  return { x: step(from.x, to.x), y: step(from.y, to.y) };
}
