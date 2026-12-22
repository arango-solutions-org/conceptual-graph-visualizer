// Camera targets, as pure functions of the graph. Sigma scales the view box by its longer side
// and centres it in [0, 1] camera space, so the default state shows everything and a node's
// camera position is its place in that square.

import type { CanvasGraph } from "./graph.js";
import { extentOf, type ViewBox } from "./viewBox.js";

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

/**
 * Where the camera goes to centre on a node, or null for a node the graph does not hold or does
 * not show. `box` is the view box in force; without one, the box around the shown nodes.
 */
export function focusState(graph: CanvasGraph, nodeId: string, box: ViewBox | null = extentOf(graph)): CameraTarget | null {
  if (!box || !graph.hasNode(nodeId) || graph.getNodeAttribute(nodeId, "hidden")) return null;
  const { x, y } = graph.getNodeAttributes(nodeId);
  // A single node has no extent.
  const side = Math.max(box.x[1] - box.x[0], box.y[1] - box.y[0]) || 1;
  const cx = 0.5 + (x - (box.x[0] + box.x[1]) / 2) / side;
  const cy = 0.5 + (y - (box.y[0] + box.y[1]) / 2) / side;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  return { x: cx, y: cy, ratio: FOCUS_RATIO, angle: 0 };
}
