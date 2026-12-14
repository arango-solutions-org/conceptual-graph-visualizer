// Camera targets, as pure functions of the graph. Sigma (autoRescale, its default) normalises the
// graph's bounding box to [0, 1] camera space, so the default state shows everything and a
// node's camera position is its place in the box.

import type { CanvasGraph } from "./graph.js";

export interface CameraTarget {
  x: number;
  y: number;
  ratio: number;
  angle: number;
}

/** How far focusNode zooms in. */
export const FOCUS_RATIO = 0.35;

export function fitState(): CameraTarget {
  return { x: 0.5, y: 0.5, ratio: 1, angle: 0 };
}

/** Where the camera goes to centre on a node, or null for a node the graph does not hold or does not show. */
export function focusState(graph: CanvasGraph, nodeId: string): CameraTarget | null {
  if (!graph.hasNode(nodeId) || graph.getNodeAttribute(nodeId, "hidden")) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  graph.forEachNode((_n, a) => {
    if (a.hidden) return;
    minX = Math.min(minX, a.x);
    maxX = Math.max(maxX, a.x);
    minY = Math.min(minY, a.y);
    maxY = Math.max(maxY, a.y);
  });
  const { x, y } = graph.getNodeAttributes(nodeId);
  // A single node, or a row of them, has no extent on that axis: centre it.
  const cx = maxX > minX ? (x - minX) / (maxX - minX) : 0.5;
  const cy = maxY > minY ? (y - minY) / (maxY - minY) : 0.5;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  return { x: cx, y: cy, ratio: FOCUS_RATIO, angle: 0 };
}
