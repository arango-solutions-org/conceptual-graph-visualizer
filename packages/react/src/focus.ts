// What stands out while the pointer is on a node: the node, its neighbours, and the edges
// between them. Everything else fades. This is a state of the view, like the selection; it
// changes nothing the core resolved.

import type { CanvasGraph } from "./graph.js";

export interface Focus {
  node: string;
  /** The node and every node one edge away. */
  near: ReadonlySet<string>;
}

/** How much of its opacity a node or an edge outside the focus keeps. */
export const FADED_NODE = 0.18;
export const FADED_EDGE = 0.1;

export function focusOn(graph: CanvasGraph, node: string | null): Focus | null {
  if (node === null || !graph.hasNode(node)) return null;
  return { node, near: new Set([node, ...graph.neighbors(node)]) };
}
