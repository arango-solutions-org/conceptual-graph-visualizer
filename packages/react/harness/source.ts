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

export interface ClassNode {
  node: GraphNode;
  /** How many instances it has, or null if they could not be counted. */
  count: number | null;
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
  /** The classes, if the page opens on them: one node for each, its id the class's IRI. */
  classes: ReadonlyMap<string, ClassNode>;
  /** What the summary said of itself, for when the page goes back to it. */
  summary: () => GraphViewMeta | undefined;
  /** Some instances of a class. */
  instances: (classIri: string) => Promise<Found>;
  /** What the button of an empty page says. */
  startLabel: string;
  start: () => Promise<Found & { select?: string }>;
  /** The neighbours of some nodes, or where one relationship leads from them. */
  around: (ids: readonly string[], property?: string) => Promise<Found>;
  /** Whether a node's neighbours, or those along one relationship, are known: all, maybe not
   *  all, or not asked for yet. */
  known: (id: string, property?: string) => "all" | "first" | "no";
  /** Whether the source can be asked about a node at all. */
  canAsk: (id: string) => boolean;
  /** What one of `actions` finds from a node or an edge. */
  act: (action: string, id: string) => string[];
}

/** What two answers together leave out: what either of them does. A refusal is of its own answer only. */
export function merged(before: GraphViewMeta | undefined, said: GraphViewMeta): GraphViewMeta {
  if (!before) return said;
  const truncated = before.truncated ?? said.truncated;
  // Which sources they were is not said, so they may be the same ones.
  const withheld = Math.max(before.withheldSources ?? 0, said.withheldSources ?? 0);
  const failed = [...new Set([...(before.failedSources ?? []), ...(said.failedSources ?? [])])];
  const stale = new Map([...(before.staleSources ?? []), ...(said.staleSources ?? [])].map((each) => [each.source, each]));
  return {
    ...said,
    ...(truncated ? { truncated } : {}),
    ...(before.partial || said.partial ? { partial: true } : {}),
    ...(withheld > 0 ? { withheldSources: withheld } : {}),
    ...(failed.length > 0 ? { failedSources: failed } : {}),
    ...(stale.size > 0 ? { staleSources: [...stale.values()] } : {}),
  };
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
    classes: new Map(),
    summary: () => undefined,
    instances: async () => ({ ids: [] }),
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

const INSTANCES = 100;
/** The most that one load is asked for. */
const MOST = 1000;
const NEIGHBOURS = 100;

const SUB_CLASS_OF = "http://www.w3.org/2000/01/rdf-schema#subClassOf";
/** Set on the nodes that stand for a class, so that the style can tell them from instances. */
export const WHOLE_CLASS = "wholeClass";

const failed = (meta: GraphViewMeta | undefined) =>
  meta?.refusal !== undefined || meta?.admissionRefusal !== undefined || (meta?.failedSources ?? []).length > 0;

export function live(service: GraphService, sourceId: string, ontology: OntologyModel): GraphSource {
  const known = new Known();
  const classes = new Map<string, ClassNode>();
  let summary: GraphViewMeta | undefined;
  const opened = new Map<string, Found>();
  /** Not all of it came: it was cut short, or the source could not look everywhere. */
  const incomplete = (said: GraphViewMeta) => said.truncated !== undefined || said.partial === true;
  /** What each question about one node was answered with, by the node and the relationship. */
  const answers = new Map<string, GraphViewMeta>();
  const key = (id: string, property?: string) => JSON.stringify([id, property ?? null]);
  const answerTo = (id: string, property?: string): GraphViewMeta | undefined => {
    const whole = answers.get(key(id));
    // If maybe not all neighbours came, one relationship can still be asked for by itself.
    return property !== undefined && (!whole || incomplete(whole)) ? answers.get(key(id, property)) : whole;
  };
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
        styles: {
          defaults: { nodeSize: 10, nodeSizeByDegree: { factor: 0.3, max: 3 } },
          classes: {},
          relationships: { [SUB_CLASS_OF]: { lineStyle: "dotted" } },
          rules: [{ id: "class", label: "Whole class", scope: "node", when: { property: WHOLE_CLASS, op: "notNull" }, apply: { size: 14 } }],
        },
      }),
    },
    actions: [],
    nodes: known.nodes,
    edges: known.edges,
    touching: known.touching,
    total: null,
    classes,
    summary: () => summary,
    instances: async (classIri) => {
      const before = opened.get(classIri);
      if (before) return before;
      const others = [...opened.keys()];
      const [view, together] = await Promise.all([
        service.load(sourceId, { classIris: [classIri], limit: INSTANCES }),
        // An answer has the links among its own nodes. This one has those to the classes opened before.
        others.length === 0 ? null : service.load(sourceId, { classIris: [classIri, ...others], limit: Math.min(INSTANCES * (others.length + 1), MOST) }),
      ]);
      if (together) known.add(together);
      const found = take(view);
      if (together?.meta) found.meta = merged(found.meta, together.meta);
      if (!failed(found.meta)) opened.set(classIri, found);
      return found;
    },
    startLabel: "Show classes",
    start: async () => {
      const view = await service.load(sourceId, { abstractionLevel: "classSummary" });
      for (const node of view.nodes) {
        const count = node.attributes?.instanceCount;
        classes.set(node.id, { node, count: typeof count === "number" ? count : null });
      }
      summary = view.meta;
      return take(view);
    },
    around: async (ids, property) => {
      const open = ids.filter((id) => !answerTo(id, property) && locator(id) !== undefined);
      const found = (): Found => {
        const said = ids.flatMap((id) => answerTo(id, property) ?? []);
        return { ids: known.around(ids, property), ...(said.length > 0 ? { meta: said.reduce(merged) } : {}) };
      };
      if (open.length === 0) return found();
      const view = await service.expand(sourceId, {
        seeds: open.map((id) => locator(id)!),
        limit: NEIGHBOURS,
        ...(property === undefined ? {} : { propertyIris: [property], direction: "out" as const }),
      });
      take(view);
      const meta = view.meta ?? { abstractionLevel: "instance" as const };
      // Cut short, an answer about several nodes does not say which of them has more.
      // One that failed in part may succeed the next time.
      if (!failed(meta) && (open.length === 1 || !meta.truncated)) for (const id of open) answers.set(key(id, property), meta);
      const all = found();
      return { ids: all.ids, meta: all.meta ? merged(all.meta, meta) : meta };
    },
    known: (id, property) => {
      if (classes.has(id)) return "all";
      const said = answerTo(id, property);
      return !said ? "no" : incomplete(said) ? "first" : "all";
    },
    canAsk: (id) => locator(id) !== undefined,
    act: () => [],
  };
}
