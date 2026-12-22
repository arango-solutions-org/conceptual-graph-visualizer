/**
 * Canonical graph ordering and deterministic seeded layout.
 * Identical conceptual graphs arriving in different physical store orders get identical
 * coordinates under a given seed. The rules live in the Rust core; these are the typed calls.
 */

import { type GraphView } from "./view.js";
import { call } from "./wasm.js";

export interface Point2D {
  x: number;
  y: number;
}

/** Only ids cross into the core; the caller's node and edge objects never leave JavaScript. */
function idsOf(view: GraphView): { nodes: string[]; edges: [string, string, string][] } {
  return {
    nodes: view.nodes.map((n) => n.id),
    edges: view.edges.map((e) => [e.id, e.source, e.target]),
  };
}

/**
 * Returns a canonically ordered shallow copy of a GraphView: nodes sorted by conceptual id,
 * edges by (id, source, target), both by Unicode code point. Edges whose endpoints are
 * absent are dropped and counted.
 */
export function canonicalizeGraphView(view: GraphView): {
  view: GraphView;
  droppedEdges: number;
} {
  const order = call<{ nodeOrder: number[]; edgeOrder: number[]; droppedEdges: number }>("canonicalOrder", idsOf(view));
  return {
    view: {
      nodes: order.nodeOrder.map((i) => view.nodes[i]!),
      edges: order.edgeOrder.map((i) => view.edges[i]!),
      meta: view.meta,
    },
    droppedEdges: order.droppedEdges,
  };
}

/**
 * - `forceAtlas2`, `circular`, `grid`: the seeded Phase 0 layouts. `forceAtlas2` here is the
 *   pairwise seeded force layout whose recorded answers are pinned.
 * - `barnesHut`: ForceAtlas2 with a Barnes-Hut quadtree.
 * - `linLog`: the same in LinLog mode, with hub dissuasion. `linLog` and `dissuadeHubs` switch
 *   either mode on or off for `barnesHut` and `linLog`; `strongGravity` keeps nodes with no
 *   edges near the rest.
 * - `radial`, `layeredDag`: anchored rings and longest-path layers.
 */
export type LayoutAlgorithm =
  | "forceAtlas2"
  | "circular"
  | "grid"
  | "barnesHut"
  | "linLog"
  | "radial"
  | "layeredDag";

/**
 * Computes deterministic 2D coordinates keyed on canonically sorted conceptual node ids and
 * a declared integer seed. The Map iterates in canonical order.
 */
export function computeDeterministicLayout(
  view: GraphView,
  options: { algorithm?: LayoutAlgorithm; seed?: number; linLog?: boolean; dissuadeHubs?: boolean; strongGravity?: boolean } = {}
): Map<string, Point2D> {
  const placed = call<{ ids: string[]; xy: number[] }>("layout", {
    ...idsOf(view),
    algorithm: options.algorithm,
    seed: options.seed,
    linLog: options.linLog,
    dissuadeHubs: options.dissuadeHubs,
    strongGravity: options.strongGravity,
  });
  return new Map(placed.ids.map((id, i) => [id, { x: placed.xy[2 * i]!, y: placed.xy[2 * i + 1]! }]));
}
