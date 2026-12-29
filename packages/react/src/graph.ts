// The resolved graph as a graphology graph for sigma. Ids are kept as the graph's keys, so what the renderer reports back (a hovered or
// clicked node) is the host's own id, and nothing is invented.
//
// Every visual attribute here is copied from the column answer of @cgv/core. Nothing about
// how a node should look is decided in this file.

import { type Arrow, type CanonicalOrder, type GraphView, type LineStyle, type ResolvedColumns } from "@cgv/core";
import { MultiDirectedGraph } from "graphology";

import { inkOn, paintColor } from "./color.js";
import { ICON_NAMES } from "./icons.js";

/** The shapes the resolver can name, in the order the node program numbers them. */
export const SHAPES = ["circle", "square", "diamond", "hexagon", "triangle"] as const;

export interface NodeAttributes {
  label: string | null;
  x: number;
  y: number;
  size: number;
  color: string;
  borderColor: string;
  /** Index into `SHAPES`. */
  shape: number;
  /** Index into `ICON_NAMES`, or -1 for none. */
  icon: number;
  /** Whether the icon is drawn white and not black. From the node's own colour, also while it is faded. */
  lightIcon: boolean;
  type: "shape";
  hidden: boolean;
  /** Set while the pointer is over the node. */
  highlighted?: boolean;
  /** Set by the canvas for the selected node: the colour of the ring around it. */
  ringColor?: string;
  /** Set by the canvas for a pinned node: the colour of the dot in its middle. */
  pinColor?: string;
  resolvedClass: string | null;
  status: string;
  /** The properties that its class shows on hover, for a node that has any of them. */
  hoverInfo?: Record<string, unknown>;
}

export interface EdgeAttributes {
  label: string | null;
  color: string;
  size: number;
  hidden: boolean;
  type: "arrow";
  lineStyle: LineStyle;
  /** The ends that have a head. */
  arrow: Arrow;
}

export type CanvasGraph = MultiDirectedGraph<NodeAttributes, EdgeAttributes>;

/** A view, the canonical order of its nodes and edges, and what the core resolved for them. */
export interface ResolvedGraph {
  view: GraphView;
  /** `nodeOrder[i]` is the index in `view.nodes` of the node at column position i; edges likewise. */
  order: CanonicalOrder;
  columns: ResolvedColumns;
}

function nodeAttributes(columns: ResolvedColumns, i: number, highlighted: boolean | undefined): NodeAttributes {
  const { strings, nodes: n } = columns;
  const opacity = n.opacity[i]!;
  const resolvedClass = n.resolvedClass[i]!;
  const shape = SHAPES.indexOf(strings[n.shape[i]!] as (typeof SHAPES)[number]);
  return {
    label: strings[n.label[i]!] || null,
    x: n.x[i]!,
    y: n.y[i]!,
    size: n.size[i]!,
    color: paintColor(strings[n.color[i]!]!, opacity),
    borderColor: paintColor(strings[n.borderColor[i]!]!, opacity),
    shape: shape < 0 ? 0 : shape,
    // A name that the set lacks draws nothing. The validator has a warning for it.
    icon: n.icon[i]! < 0 ? -1 : ICON_NAMES.indexOf(strings[n.icon[i]!]!),
    lightIcon: inkOn(strings[n.color[i]!]!) !== "#000000",
    type: "shape",
    hidden: n.hidden[i] === 1,
    ...(highlighted ? { highlighted } : {}),
    resolvedClass: resolvedClass >= 0 ? strings[resolvedClass]! : null,
    status: strings[n.status[i]!]!,
    ...(n.hoverInfo && Object.keys(n.hoverInfo[i]!).length > 0 ? { hoverInfo: n.hoverInfo[i]! } : {}),
  };
}

function edgeAttributes(columns: ResolvedColumns, i: number): EdgeAttributes {
  const { strings, edges: e } = columns;
  return {
    label: strings[e.label[i]!] || null,
    color: paintColor(strings[e.color[i]!]!, e.opacity[i]!),
    size: e.width[i]!,
    hidden: e.hidden[i] === 1,
    type: "arrow",
    lineStyle: strings[e.lineStyle[i]!] as LineStyle,
    arrow: e.arrow && e.arrow[i]! >= 0 ? (strings[e.arrow[i]!] as Arrow) : "target",
  };
}

/** Drops past this many go through `syncGraph`'s `dropMany`. */
const MANY = 20;

function checkAligned(resolved: ResolvedGraph): void {
  const { order, columns } = resolved;
  if (order.nodeOrder.length !== columns.nodes.x.length || order.edgeOrder.length !== columns.edges.width.length) {
    throw new Error("@cgv/react: the resolved columns do not belong to this view");
  }
}

/**
 * Builds the graph sigma draws: nodes and edges in canonical order, keyed by the view's own
 * ids, with their resolved look. Edges the core dropped (an endpoint is not in the view) are
 * left out.
 */
export function buildGraph(resolved: ResolvedGraph): CanvasGraph {
  checkAligned(resolved);
  const { view, order, columns } = resolved;
  const graph: CanvasGraph = new MultiDirectedGraph({ allowSelfLoops: true });
  order.nodeOrder.forEach((inputIndex, i) => {
    const id = view.nodes[inputIndex]!.id;
    if (graph.hasNode(id)) throw new Error(`@cgv/react: duplicate node id in graph view: ${id}`);
    graph.addNode(id, nodeAttributes(columns, i, undefined));
  });
  order.edgeOrder.forEach((inputIndex, i) => {
    const edge = view.edges[inputIndex]!;
    if (graph.hasEdge(edge.id)) throw new Error(`@cgv/react: duplicate edge id in graph view: ${edge.id}`);
    graph.addDirectedEdgeWithKey(edge.id, edge.source, edge.target, edgeAttributes(columns, i));
  });
  return graph;
}

/**
 * Repaints a graph built from the same view with a new answer from the core: every node and
 * edge keeps its key, and takes its look and its position from the columns. The set of nodes
 * and edges never changes here, so a change of style or theme cannot disturb the layout; a
 * node moves only if the core says so.
 */
export function paintGraph(graph: CanvasGraph, resolved: ResolvedGraph): void {
  checkAligned(resolved);
  const { columns } = resolved;
  if (graph.order !== columns.nodes.x.length || graph.size !== columns.edges.width.length) {
    throw new Error("@cgv/react: the graph was built from a different view");
  }
  // By id: a graph that has grown in place holds its nodes in the order they arrived, which is
  // not the order of the columns.
  const { view, order } = resolved;
  const nodeRow = new Map(order.nodeOrder.map((input, i) => [view.nodes[input]!.id, i]));
  const edgeRow = new Map(order.edgeOrder.map((input, i) => [view.edges[input]!.id, i]));
  const rowOf = (rows: Map<string, number>, id: string): number => {
    const row = rows.get(id);
    if (row === undefined) throw new Error("@cgv/react: the graph was built from a different view");
    return row;
  };
  graph.updateEachNodeAttributes((id, attributes) => nodeAttributes(columns, rowOf(nodeRow, id), attributes.highlighted));
  graph.updateEachEdgeAttributes((id) => edgeAttributes(columns, rowOf(edgeRow, id)));
}

/**
 * Brings a graph in line with a new answer whose nodes and edges may differ: nodes and edges
 * the answer no longer has are dropped, new ones are added, and every one that stays takes
 * its look and position from the columns. Sigma keeps its camera, so a graph that grows or
 * shrinks in place (an arena) does not jump back to a fitted view on every change.
 *
 * Sigma reads the whole graph again for every node or edge dropped. `dropMany`, if given, runs
 * the drops when there are more than `MANY`, so that the caller can have sigma look away.
 */
export function syncGraph(graph: CanvasGraph, resolved: ResolvedGraph, dropMany: (drop: () => void) => void = (drop) => drop()): void {
  checkAligned(resolved);
  const { view, order, columns } = resolved;
  const nodeIds = new Set<string>();
  order.nodeOrder.forEach((inputIndex, i) => {
    const id = view.nodes[inputIndex]!.id;
    if (nodeIds.has(id)) throw new Error(`@cgv/react: duplicate node id in graph view: ${id}`);
    nodeIds.add(id);
    if (graph.hasNode(id)) {
      graph.replaceNodeAttributes(id, nodeAttributes(columns, i, graph.getNodeAttribute(id, "highlighted")));
    } else {
      graph.addNode(id, nodeAttributes(columns, i, undefined));
    }
  });
  const edgeIds = new Set<string>();
  // An edge whose ends have changed has to go and come back.
  const rewired = new Set<string>();
  for (const inputIndex of order.edgeOrder) {
    const edge = view.edges[inputIndex]!;
    if (edgeIds.has(edge.id)) throw new Error(`@cgv/react: duplicate edge id in graph view: ${edge.id}`);
    edgeIds.add(edge.id);
    if (graph.hasEdge(edge.id) && (graph.source(edge.id) !== edge.source || graph.target(edge.id) !== edge.target)) {
      rewired.add(edge.id);
    }
  }
  const edges = graph.filterEdges((id) => !edgeIds.has(id) || rewired.has(id));
  const nodes = graph.filterNodes((id) => !nodeIds.has(id));
  const drop = () => {
    for (const id of edges) graph.dropEdge(id);
    for (const id of nodes) graph.dropNode(id);
  };
  if (edges.length + nodes.length > MANY) dropMany(drop);
  else drop();
  order.edgeOrder.forEach((inputIndex, i) => {
    const edge = view.edges[inputIndex]!;
    if (graph.hasEdge(edge.id)) graph.replaceEdgeAttributes(edge.id, edgeAttributes(columns, i));
    else graph.addDirectedEdgeWithKey(edge.id, edge.source, edge.target, edgeAttributes(columns, i));
  });
}
