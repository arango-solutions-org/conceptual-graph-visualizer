// Where the arena page's graph comes from: made-up data, or a database behind the backend's API.
// Either way the page knows some nodes and edges, shows some of those, and asks for more.

import {
  type ConceptualActionDef,
  type DisplaySpec,
  type EntityLocator,
  type GraphEdge,
  type GraphNode,
  type GraphService,
  type GraphView,
  type GraphViewMeta,
  type OntologyModel,
} from "@cgv/core";

import { accountSpec, actions, answer, makeView, ontology as accounts, specs, type LayoutName } from "./data.js";

/** Nodes to show, all of them known by now. */
export interface Found {
  ids: string[];
  /** What the source says of its answer. */
  meta?: GraphViewMeta;
}

export interface GraphSource {
  ontology: OntologyModel;
  styles: Record<string, (layout: LayoutName) => DisplaySpec>;
  actions: ConceptualActionDef[];
  /** What is known so far, on screen or not. */
  nodes: ReadonlyMap<string, GraphNode>;
  edges: ReadonlyMap<string, GraphEdge>;
  touching: ReadonlyMap<string, readonly GraphEdge[]>;
  /** How many nodes there are, if that is known. */
  total: number | null;
  /** What the button of an empty page says. */
  startLabel: string;
  start: () => Promise<Found & { select?: string }>;
  /** The neighbours of some nodes, or where one relationship leads from them. */
  around: (ids: readonly string[], property?: string) => Promise<Found>;
  /** Whether a node's neighbours are known: all, only the first ones, or not asked for yet. */
  known: (id: string) => "all" | "first" | "no";
  /** Whether the source can be asked about a node at all. */
  canAsk: (id: string) => boolean;
  /** What one of `actions` finds from a node or an edge. */
  act: (action: string, id: string) => string[];
}

/** Nodes and edges by id, and the edges at each node. Later answers add to it. */
class Known {
  readonly nodes = new Map<string, GraphNode>();
  readonly edges = new Map<string, GraphEdge>();
  readonly touching = new Map<string, GraphEdge[]>();

  add(view: GraphView): void {
    for (const node of view.nodes) this.nodes.set(node.id, node);
    for (const edge of view.edges) {
      if (this.edges.has(edge.id)) continue;
      this.edges.set(edge.id, edge);
      for (const end of new Set([edge.source, edge.target])) {
        this.touching.set(end, [...(this.touching.get(end) ?? []), edge]);
      }
    }
  }

  around(ids: readonly string[], property?: string): string[] {
    const found = new Set<string>();
    for (const id of ids) {
      for (const edge of this.touching.get(id) ?? []) {
        if (property === undefined) found.add(edge.source === id ? edge.target : edge.source);
        else if (edge.source === id && edge.property === property) found.add(edge.target);
      }
    }
    return [...found];
  }
}

export function madeUp(size: number): GraphSource {
  const known = new Known();
  const view = makeView(size);
  known.add(view);
  return {
    ontology: accounts,
    styles: { "Accounts by risk": accountSpec, ...specs },
    actions,
    nodes: known.nodes,
    edges: known.edges,
    touching: known.touching,
    total: view.nodes.length,
    startLabel: "Add first bank",
    // The first bank and the accounts held there.
    start: async () => {
      const bank = view.nodes.find((node) => node.class === "Bank")!.id;
      return { ids: [bank, ...known.around([bank])], select: bank };
    },
    around: async (ids, property) => ({ ids: known.around(ids, property) }),
    known: () => "all",
    canAsk: () => true,
    act: (action, id) => answer(action, id, view.edges),
  };
}

const FIRST_LOAD = 100;
const NEIGHBOURS = 100;

export function live(service: GraphService, sourceId: string, ontology: OntologyModel): GraphSource {
  const known = new Known();
  const asked = new Map<string, "all" | "first">();
  const locator = (id: string): EntityLocator | undefined => known.nodes.get(id)?.locator;
  const take = (view: GraphView): Found => {
    known.add(view);
    return { ids: view.nodes.map((node) => node.id), ...(view.meta ? { meta: view.meta } : {}) };
  };
  return {
    ontology,
    styles: {
      "Class colors": (algorithm) => ({
        specVersion: "1.0",
        id: "classes",
        label: "Class colors",
        ontologyRef: ontology.ref,
        palette: { mode: "treeColors", theme: "dark", seed: 7 },
        layout: { algorithm, seed: 7 },
        styles: { defaults: { nodeSize: 10, nodeSizeByDegree: { factor: 0.3, max: 3 } }, classes: {}, relationships: {}, rules: [] },
      }),
    },
    actions: [],
    nodes: known.nodes,
    edges: known.edges,
    touching: known.touching,
    total: null,
    startLabel: "Load graph",
    start: async () => take(await service.load(sourceId, { limit: FIRST_LOAD })),
    around: async (ids, property) => {
      const open = ids.filter((id) => asked.get(id) === undefined && locator(id) !== undefined);
      if (open.length === 0) return { ids: known.around(ids, property) };
      const view = await service.expand(sourceId, {
        seeds: open.map((id) => locator(id)!),
        limit: NEIGHBOURS,
        ...(property === undefined ? {} : { propertyIris: [property], direction: "out" as const }),
      });
      const { meta } = take(view);
      if (property === undefined) for (const id of open) asked.set(id, view.meta?.truncated ? "first" : "all");
      return { ids: known.around(ids, property), ...(meta ? { meta } : {}) };
    },
    known: (id) => asked.get(id) ?? "no",
    canAsk: (id) => locator(id) !== undefined,
    act: () => [],
  };
}
