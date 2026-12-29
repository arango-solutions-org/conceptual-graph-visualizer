/**
 * Renderer-agnostic effect core.
 * (DisplaySpec, GraphView, OntologyModel, theme, optional frozen positions)
 *   -> deterministic ResolvedVisualState.
 * Renderers (Sigma, SVG, etc.) ONLY paint this output and never re-implement style semantics.
 *
 * The rules live in the Rust core. There are two ways to call them:
 *
 * - `resolveVisualState` sends the whole graph and gets an object per node and edge back.
 *   Simple, and right for tests, tools and small graphs.
 * - `GraphSession` keeps the graph inside the core, so a repaint sends only the spec, and
 *   `resolveColumns` returns one array per field instead of an object per node. A canvas
 *   that repaints on every control change should use these: at 5,000 nodes and 15,000 edges
 *   a repaint takes about 6 ms this way against about 64 ms through `resolveVisualState`.
 */

import { type Point2D } from "./layout.js";
import { type OntologyModel } from "./ontology.js";
import { type ThemeMode } from "./palette.js";
import {
  type Arrow,
  type DisplaySpec,
  type ResolvedEdgeVisual,
  type HoverRow,
  type ResolvedNodeVisual,
  type ResolvedVisualState,
} from "./spec.js";
import { type GraphView } from "./view.js";
import { call } from "./wasm.js";

export interface ResolveOptions {
  theme?: ThemeMode;
  /** Frozen coordinates to preserve across paint-only updates. */
  frozenPositions?: ReadonlyMap<string, Point2D>;
}

const positionsObject = (positions: ReadonlyMap<string, Point2D> | undefined): Record<string, Point2D> | undefined =>
  positions ? Object.fromEntries(positions) : undefined;

/**
 * Computes the complete, canonical, renderer-agnostic ResolvedVisualState.
 */
export function resolveVisualState(
  spec: DisplaySpec,
  view: GraphView,
  ontology: OntologyModel,
  options: ResolveOptions = {}
): ResolvedVisualState {
  return call("resolveVisualState", {
    spec,
    view,
    ontology,
    theme: options.theme,
    frozenPositions: positionsObject(options.frozenPositions),
  });
}

/**
 * The resolved state as columns: one array per field, in canonical order. Text fields hold
 * indices into `strings`; flags are 0 or 1; `icon` and `resolvedClass` are -1 where there is none.
 */
export interface ResolvedColumns {
  specId: string;
  theme: ThemeMode;
  abstractionLevel: ResolvedVisualState["abstractionLevel"];
  diagnostics: ResolvedVisualState["diagnostics"];
  strings: string[];
  nodes: {
    color: number[];
    borderColor: number[];
    shape: number[];
    icon: number[];
    size: number[];
    opacity: number[];
    hidden: number[];
    label: number[];
    /** Left out when no node has hover information. */
    hoverInfo?: HoverRow[][];
    resolvedClass: number[];
    status: number[];
    isProposed: number[];
    confidence: number[];
    x: number[];
    y: number[];
  };
  edges: {
    color: number[];
    width: number[];
    lineStyle: number[];
    /** -1 for a head at the target. Left out when every edge has that. */
    arrow?: number[];
    opacity: number[];
    hidden: number[];
    label: number[];
    status: number[];
  };
  /** Small, so it is plain text and not indices into `strings`. */
  legend: ResolvedVisualState["legend"];
}

/** Which input node and edge each column position stands for. */
export interface CanonicalOrder {
  /** `nodeOrder[i]` is the index in `view.nodes` of the node at column position i. */
  nodeOrder: number[];
  /** `edgeOrder[i]` is the index in `view.edges` of the edge at column position i. Dangling edges are left out. */
  edgeOrder: number[];
  droppedEdges: number;
}

/**
 * Resolves in one call and returns columns, together with the order they are in.
 */
export function resolveColumns(
  spec: DisplaySpec,
  view: GraphView,
  ontology: OntologyModel,
  options: ResolveOptions = {}
): ResolvedColumns & CanonicalOrder {
  return call("resolveColumns", {
    spec,
    view,
    ontology,
    theme: options.theme,
    frozenPositions: positionsObject(options.frozenPositions),
  });
}

/**
 * Rebuilds the object-per-node shape of `resolveVisualState` from a column answer. A renderer
 * should read the columns directly; this is for callers that want the object shape.
 * `order` is the session's, or the column answer itself when it came from `resolveColumns`.
 */
export function expandColumns(
  columns: ResolvedColumns,
  view: GraphView,
  order: Pick<CanonicalOrder, "nodeOrder" | "edgeOrder">
): ResolvedVisualState {
  const { strings, nodes: n, edges: e } = columns;
  const nodes: Record<string, ResolvedNodeVisual> = {};
  order.nodeOrder.forEach((inputIndex, i) => {
    const id = view.nodes[inputIndex]!.id;
    const icon = n.icon[i]!;
    const resolvedClass = n.resolvedClass[i]!;
    nodes[id] = {
      id,
      color: strings[n.color[i]!]!,
      borderColor: strings[n.borderColor[i]!]!,
      shape: strings[n.shape[i]!] as ResolvedNodeVisual["shape"],
      ...(icon >= 0 ? { icon: strings[icon]! } : {}),
      size: n.size[i]!,
      opacity: n.opacity[i]!,
      hidden: n.hidden[i] === 1,
      label: strings[n.label[i]!]!,
      hoverInfo: n.hoverInfo ? n.hoverInfo[i]! : [],
      resolvedClass: resolvedClass >= 0 ? strings[resolvedClass]! : null,
      status: strings[n.status[i]!] as ResolvedNodeVisual["status"],
      isProposed: n.isProposed[i] === 1,
      confidence: n.confidence[i]!,
      x: n.x[i]!,
      y: n.y[i]!,
    };
  });
  const edges: Record<string, ResolvedEdgeVisual> = {};
  order.edgeOrder.forEach((inputIndex, i) => {
    const edge = view.edges[inputIndex]!;
    edges[edge.id] = {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      color: strings[e.color[i]!]!,
      width: e.width[i]!,
      lineStyle: strings[e.lineStyle[i]!] as ResolvedEdgeVisual["lineStyle"],
      ...(e.arrow && e.arrow[i]! >= 0 ? { arrow: strings[e.arrow[i]!] as Arrow } : {}),
      opacity: e.opacity[i]!,
      hidden: e.hidden[i] === 1,
      label: strings[e.label[i]!]!,
      status: strings[e.status[i]!] as ResolvedEdgeVisual["status"],
    };
  });
  return {
    specId: columns.specId,
    theme: columns.theme,
    abstractionLevel: columns.abstractionLevel,
    nodes,
    edges,
    diagnostics: columns.diagnostics,
    legend: columns.legend,
  };
}

/**
 * A graph held inside the core. Open one when the data arrives; every repaint after that
 * sends only the spec. A graph that changes has to be opened again.
 *
 * Close it when the graph is replaced: the core keeps the graph in memory until then, and
 * nothing closes it for you.
 */
export class GraphSession implements CanonicalOrder {
  readonly view: GraphView;
  readonly nodeOrder: number[];
  readonly edgeOrder: number[];
  readonly droppedEdges: number;
  readonly #handle: number;
  #open = true;

  constructor(view: GraphView, ontology: OntologyModel) {
    const opened = call<CanonicalOrder & { handle: number }>("openGraph", { view, ontology });
    this.view = view;
    this.#handle = opened.handle;
    this.nodeOrder = opened.nodeOrder;
    this.edgeOrder = opened.edgeOrder;
    this.droppedEdges = opened.droppedEdges;
  }

  /** Pins nodes where the host has put them; `null` returns to the layout the spec declares. */
  setPositions(positions: ReadonlyMap<string, Point2D> | null): void {
    call("setPositions", { handle: this.#handle, positions: positions ? Object.fromEntries(positions) : null });
  }

  /** The repaint call: columns in canonical order, aligned with `nodeOrder` and `edgeOrder`. */
  resolveColumns(spec: DisplaySpec, options: Pick<ResolveOptions, "theme"> = {}): ResolvedColumns {
    return call("resolveGraph", { handle: this.#handle, spec, theme: options.theme });
  }

  /** The same answer as `resolveVisualState`, as one object per node and edge. */
  resolve(spec: DisplaySpec, options: Pick<ResolveOptions, "theme"> = {}): ResolvedVisualState {
    return call("resolveGraph", { handle: this.#handle, spec, theme: options.theme, shape: "objects" });
  }

  /** Releases the graph inside the core. Calling it again does nothing. */
  close(): void {
    if (!this.#open) return;
    this.#open = false;
    call("closeGraph", { handle: this.#handle });
  }
}
