// Where the arena page's graph comes from: made-up data, or a database behind the backend's API.
// Either way the page knows some nodes and edges, shows some of those, and asks for more.

import {
  classSummary,
  getNodeClasses,
  identityKeys,
  isSubclassOf,
  type ConceptualActionDef,
  type DisplaySpec,
  type EntityLocator,
  type GraphEdge,
  type GraphNode,
  type GraphService,
  type GraphView,
  type GraphViewMeta,
  type ListedSource,
  type OntologyModel,
  type RefusalInfo,
  type SparqlProjection,
  type Theme,
  type TranslatedQuestion,
} from "@cgv/core";

import { accountSpec, actions, answer, makeView, ontology as accounts, specs, type LayoutName } from "./data.js";

/** What the page keeps with the graph, so that undo covers it. */
export interface PageMeta extends GraphViewMeta {
  /** Instances of different classes are shown, and maybe not all links between them. */
  linksMissing?: boolean;
  /** There if classes are shown with their instances: those that are on the page only for that. It is kept with the graph, so undo covers it. */
  brought?: string[];
}

/** Nodes to show, all of them known by now. */
export interface Found {
  ids: string[];
  /** What the source says of its answer. */
  meta?: PageMeta;
}

export interface ClassNode {
  node: GraphNode;
  /** How many instances it has, or null if they could not be counted. */
  count: number | null;
  /** Neither it nor a class below it has any. */
  empty: boolean;
}

/** A query as it is written, or as a template with the values that it asks for. */
/** What one run of an action takes from the graph, by the name of its input: nodes by id, and values. */
export interface Start {
  nodes: Record<string, string>;
  inputs: Record<string, string>;
}

export type Runnable = { query: string } | { template: string; inputs: Record<string, string>; /** Nodes, by id, for inputs that take one. */ nodes?: Record<string, string> };

export interface Questions {
  /** Writes and reads the queries that are saved. */
  service: Pick<GraphService, "readQueries" | "writeQuery">;
  /** Also in words, not only in SPARQL. */
  words: boolean;
  /** A query to begin with: some instances of a class, by name. */
  example: (classIri?: string) => string;
  /** The SPARQL that a question in words comes to. */
  translate: (question: string) => Promise<TranslatedQuestion>;
  /** Everything that a query finds. `problem` says why that is nothing, and `note` what the query lacks. */
  run: (query: Runnable) => Promise<Found & { problem?: RefusalInfo; note?: string }>;
  /** What an action finds. It runs once for `each`, what goes into its inputs by name: nodes, and values of their own. */
  act: (action: { template: string; inputs: Record<string, string>; nodes: Record<string, string> }, each: readonly Start[]) => Promise<Found & { problem?: RefusalInfo; note?: string }>;
}

export interface GraphSource {
  ontology: OntologyModel;
  /** What every theme lies on: the layout, and what the page itself wants to be seen. */
  base: (layout: LayoutName) => DisplaySpec;
  themes: readonly [Theme, ...Theme[]];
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
  /**
   * Some instances of these classes, and their links to those `on` screen that came the same way.
   * `missing` are the classes that it has none of.
   */
  instances: (classIris: readonly string[], on: ReadonlySet<string>) => Promise<Found & { missing: string[] }>;
  /** What the button of an empty page says. */
  startLabel: string;
  start: () => Promise<Found & { select?: string; problem?: RefusalInfo }>;
  /** The neighbours of some nodes, or where one relationship leads from them. */
  around: (ids: readonly string[], property?: string) => Promise<Found>;
  /** Whether a node's neighbours, or those along one relationship, are known: all, maybe not
   *  all, or not asked for yet. */
  known: (id: string, property?: string) => "all" | "first" | "no";
  /** Whether the source can be asked about a node at all. */
  canAsk: (id: string) => boolean;
  /** How it takes a question that someone writes. Nothing, if it does not. */
  questions?: Questions;
  /** What one of `actions` finds from a node or an edge. */
  act: (action: string, id: string) => string[];
}

/** What two answers together leave out: what either of them does. A refusal is of its own answer only. */
export function merged(before: PageMeta | undefined, said: PageMeta): PageMeta {
  if (!before) return said;
  const truncated = before.truncated ?? said.truncated;
  // Which sources they were is not said, so they may be the same ones.
  const withheld = Math.max(before.withheldSources ?? 0, said.withheldSources ?? 0);
  const failed = [...new Set([...(before.failedSources ?? []), ...(said.failedSources ?? [])])];
  const stale = new Map([...(before.staleSources ?? []), ...(said.staleSources ?? [])].map((each) => [each.source, each]));
  return {
    ...said,
    // The newest answer about links is about all that is shown.
    ...(said.linksMissing === undefined && before.linksMissing !== undefined ? { linksMissing: before.linksMissing } : {}),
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

  constructor(private readonly ontology: OntologyModel) {}

  /** An answer can have only what its query selects. What was known besides stays, as in the arena. */
  add(view: GraphView): void {
    const names = new Set(this.ontology.classes.flatMap((each) => each.labelProperty ?? []));
    for (const node of view.nodes) this.nodes.set(node.id, this.with(node, names));
    for (const edge of view.edges) {
      if (this.edges.has(edge.id)) continue;
      this.edges.set(edge.id, edge);
      for (const end of new Set([edge.source, edge.target])) {
        this.touching.set(end, [...(this.touching.get(end) ?? []), edge]);
      }
    }
  }

  /** A node with what is known of it already. `names` are the properties that name nodes. */
  private with(node: GraphNode, names: ReadonlySet<string>): GraphNode {
    const before = this.nodes.get(node.id);
    if (!before) return node;
    const attributes = { ...before.attributes, ...node.attributes };
    const given = node.attributes ?? {};
    const attributeState = Object.fromEntries(Object.entries(before.attributeState ?? {}).filter(([name]) => !(name in given)));
    for (const [name, state] of Object.entries(node.attributeState ?? {})) {
      // That it was not read this time takes nothing away. That a policy hides it does.
      if (state !== "partial" || name in given || !(name in attributes || name in attributeState)) attributeState[name] = state;
      if (state === "masked") delete attributes[name];
    }
    // If the query does not select the name, the label is only a stand-in for it.
    const named = [...names].some((name) => String(before.attributes?.[name] ?? "") === before.label && !(name in (node.attributes ?? {})) && node.attributeState?.[name] === "partial");
    // An answer can name a class further up than the one that is known.
    const all = [...new Set([...getNodeClasses(before), ...getNodeClasses(node)])];
    const classes = all.filter((iri) => !all.some((other) => other !== iri && isSubclassOf(this.ontology, other, iri)));
    const { class: _, classes: __, ...rest } = { ...before, ...node };
    const closer = before.locator && node.locator && isSubclassOf(this.ontology, before.locator.classIri, node.locator.classIri);
    return {
      ...rest,
      ...(classes.length === 1 ? { class: classes[0]! } : classes.length > 1 ? { classes } : {}),
      ...(named ? { label: before.label } : {}),
      ...(closer ? { locator: before.locator! } : {}),
      attributes,
      attributeState,
    };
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

const asTheme = (label: string, spec: (layout: LayoutName) => DisplaySpec): Theme => {
  const { layout: _, ...rest } = spec("circular");
  return { themeVersion: "1.0", spec: { ...rest, label } };
};

export function madeUp(size: number): GraphSource {
  const known = new Known(accounts);
  const view = makeView(size);
  known.add(view);
  return {
    ontology: accounts,
    base: (algorithm) => ({ specVersion: "1.0", id: "accounts", ontologyRef: accounts.ref, layout: { algorithm, seed: 7 }, styles: {} }),
    themes: [asTheme("Accounts by risk", accountSpec), ...Object.entries(specs).map(([name, spec]) => asTheme(name, spec))],
    actions,
    nodes: known.nodes,
    edges: known.edges,
    touching: known.touching,
    total: view.nodes.length,
    classes: new Map(),
    summary: () => undefined,
    instances: async () => ({ ids: [], missing: [] }),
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
const MOST = 2000;
const NEIGHBOURS = 100;
/** The most nodes of one query. */
const ANSWERED = 500;
/** How long someone who asks may wait, as they can also stop it: the longest that the backend allows. */
const PATIENCE = 60_000;

const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
export const SUB_CLASS_OF = "http://www.w3.org/2000/01/rdf-schema#subClassOf";
/** Set on the nodes that stand for a class, so that the style can tell them from instances. */
export const WHOLE_CLASS = "wholeClass";

const failed = (meta: GraphViewMeta | undefined) =>
  meta?.refusal !== undefined || meta?.admissionRefusal !== undefined || (meta?.failedSources ?? []).length > 0;

/** An IRI as SPARQL writes it, with `:` for the namespace if it is in that. */
const short = (iri: string, namespace: string): string => {
  const name = namespace !== "" && iri.startsWith(namespace) ? iri.slice(namespace.length) : "";
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? `:${name}` : `<${iri}>`;
};

function example(ontology: OntologyModel, classIri: string): string {
  const namespace = classIri.slice(0, Math.max(classIri.lastIndexOf("#"), classIri.lastIndexOf("/")) + 1);
  // A label property can be declared further up.
  const named = (iri: string, seen = new Set<string>()): string | undefined => {
    if (seen.has(iri)) return undefined;
    seen.add(iri);
    const own = ontology.classes.find((each) => each.iri === iri)?.labelProperty;
    return own ?? (ontology.subClassEdges ?? []).filter((edge) => edge.subClass === iri).map((edge) => named(edge.superClass, seen)).find(Boolean);
  };
  const [keys, name] = [identityKeys(ontology, classIri).keys, named(classIri)];
  const wanted = [...new Set([...keys, ...(name ? [name] : [])])];
  // Called what the property is called, if that can be the name of a variable.
  const local = wanted.map((iri) => /[A-Za-z][A-Za-z0-9_]*$/.exec(iri)?.[0] ?? "");
  const variables = local.map((name, i) => (name === "" || name === "item" || local.indexOf(name) !== i ? `?value${i + 1}` : `?${name}`));
  const lines = wanted.map((iri, i) => {
    const triple = `?item ${short(iri, namespace)} ${variables[i]}`;
    return keys.includes(iri) ? `  ${triple} .` : `  OPTIONAL { ${triple} }`;
  });
  return [
    ...(namespace ? [`PREFIX : <${namespace}>`] : []),
    `SELECT ${["?item", ...variables].join(" ")} WHERE {`,
    `  ?item a ${short(classIri, namespace)} .`,
    ...lines,
    "}",
    "LIMIT 25",
  ].join("\n");
}

const list = new Intl.ListFormat("en-US", { type: "conjunction" });

/** Why a query's answer has nothing to draw. */
function nothingFound(meta: GraphViewMeta | undefined, why: string | undefined): RefusalInfo {
  const refused = meta?.refusal ?? meta?.admissionRefusal;
  if (refused) return refused;
  const withheld = meta?.withheldSources ?? 0;
  return {
    code: "NO_RESULTS",
    message: meta?.failedSources?.length ? `Nothing to show. No answer from ${list.format(meta.failedSources)}.`
      : withheld > 0 ? `Nothing to show, with ${withheld} ${withheld === 1 ? "source" : "sources"} withheld by policy.`
      : meta?.partial || meta?.truncated ? "Nothing to show. The answer was incomplete."
      : why || "Nothing matches this query.",
  };
}

/** Queries of one action that run at the same time. */
const AT_ONCE = 4;

export function live(service: GraphService, listed: ListedSource, ontology: OntologyModel): GraphSource {
  const { sourceId } = listed;
  const known = new Known(ontology);
  const classes = new Map<string, ClassNode>();
  let summary: GraphViewMeta | undefined;
  /** The classes whose instances have been asked for, and what came. */
  const opened = new Map<string, Set<string>>();
  /** The most rows that one of those answers can have of one class. */
  let deepest = INSTANCES;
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
  const below = (iri: string): Set<string> => {
    const found = new Set([iri]);
    // A set also goes through what is added to it on the way.
    for (const each of found) for (const edge of ontology.subClassEdges ?? []) if (edge.superClass === each) found.add(edge.subClass);
    return found;
  };
  /**
   * The links between the instances of several classes: an answer has only those among its own
   * nodes. Returns the nodes whose links are known now, and what the answer leaves out.
   */
  const link = async (all: readonly string[]): Promise<Found> => {
    // The backend shares the limit among the classes and their subclasses.
    const shares = new Set(all.flatMap((iri) => [...below(iri)])).size;
    try {
      const view = await service.load(sourceId, { classIris: [...all], limit: Math.min(deepest * shares, MOST) });
      const found = take(view);
      return failed(view.meta) || view.meta?.partial ? { ...found, ids: [] } : found;
    } catch {
      return { ids: [] };
    }
  };
  const instances = async (iris: readonly string[], on: ReadonlySet<string>): Promise<Found & { missing: string[] }> => {
    const limit = Math.min(INSTANCES * iris.length, MOST);
    deepest = Math.max(deepest, limit);
    const others = [...opened].filter(([iri, ids]) => !iris.includes(iri) && [...ids].some((id) => on.has(id)));
    const [view, links] = await Promise.all([
      service.load(sourceId, { classIris: [...iris], limit }),
      others.length === 0 ? null : link([...others.map(([iri]) => iri), ...iris]),
    ]);
    const { ids, meta: said = { abstractionLevel: "instance" as const } } = take(view);
    const missing: string[] = [];
    for (const iri of iris) {
      const kinds = below(iri);
      const own = view.nodes.filter((node) => getNodeClasses(node).some((each) => kinds.has(each))).map((node) => node.id);
      if (own.length === 0) missing.push(iri);
      else opened.set(iri, new Set([...(opened.get(iri) ?? []), ...own]));
    }
    if (!links) return { ids, missing, meta: { ...said, linksMissing: false } };
    const linked = new Set(links.ids);
    const linksMissing = [...ids, ...others.flatMap(([, held]) => [...held].filter((id) => on.has(id)))].some((id) => !linked.has(id));
    const { withheldSources: withheld = 0, staleSources: stale } = links.meta ?? {};
    const notes = { abstractionLevel: "instance" as const, ...(withheld > 0 ? { withheldSources: withheld } : {}), ...(stale ? { staleSources: stale } : {}) };
    // A refusal is of the instances themselves, so theirs is the one to keep.
    return { ids, missing, meta: { ...merged(notes, said), linksMissing } };
  };
  const find = async (query: Runnable, isAction: boolean): ReturnType<Questions["run"]> => {
    const located = Object.entries(("template" in query && query.nodes) || {}).map(([name, id]) => {
      const at = locator(id);
      if (!at) throw new Error(`"${known.nodes.get(id)?.label ?? id}" has no key to find it by.`);
      return [name, at] as const;
    });
    const view = await service.query(sourceId, { ...("template" in query ? { template: query.template, inputs: query.inputs, ...(isAction || located.length > 0 ? { nodes: Object.fromEntries(located) } : {}) } : query), limit: ANSWERED, timeoutMs: PATIENCE });
    const report: { unidentified?: SparqlProjection["report"]["unidentified"]; emptyReason?: string } = (view as Partial<SparqlProjection>).report ?? {};
    if (view.nodes.length === 0) {
      // Beside the answers to other nodes, which sources gave none still counts. A refusal is the problem itself.
      const { refusal: _, admissionRefusal: __, seedless: ___, ...meta } = view.meta ?? { abstractionLevel: "instance" as const };
      return { ids: [], meta, problem: nothingFound(view.meta, report.emptyReason) };
    }
    known.add(view);
    const name = (iri: string) => ontology.classes.find((each) => each.iri === iri)?.label ?? iri;
    const property = (iri: string) => ontology.properties.find((each) => each.iri === iri)?.label ?? iri;
    const lacking = (report.unidentified ?? []).flatMap(({ class: iri, keys }) => (iri !== null && keys.length > 0 ? [`${list.format(keys.map(property))} of ${name(iri)}`] : []));
    return {
      ids: view.nodes.map((node) => node.id),
      meta: view.meta ?? { abstractionLevel: "instance" },
      ...(lacking.length > 0 ? { note: `To expand these nodes, also select ${list.format(lacking)}.` } : {}),
    };
  };
  const run: Questions["run"] = (query) => find(query, false);
  const act: Questions["act"] = async ({ template, inputs, nodes }, each) => {
    const answers: Awaited<ReturnType<Questions["run"]>>[] = [];
    const failures: unknown[] = [];
    for (let i = 0; i < each.length; i += AT_ONCE) {
      const some = await Promise.allSettled(each.slice(i, i + AT_ONCE).map((from) => find({ template, inputs: { ...inputs, ...from.inputs }, nodes: { ...nodes, ...from.nodes } }, true)));
      for (const one of some) {
        if (one.status === "fulfilled") answers.push(one.value);
        else failures.push(one.reason);
      }
    }
    // What was found from the others is still shown.
    if (answers.length === 0) throw failures[0];
    const failure = failures.map((thrown) => ({ code: "FAILED", message: thrown instanceof Error ? thrown.message : String(thrown) }))[0];
    const said = answers.flatMap(({ meta }) => meta ?? []);
    const problems = answers.flatMap(({ problem }) => problem ?? []);
    // That one of several nodes has nothing is no problem.
    const problem = failure ?? problems.find(({ code }) => code !== "NO_RESULTS") ?? (problems.length === answers.length ? problems[0] : undefined);
    const notes = [...new Set(answers.flatMap(({ note }) => note ?? []))];
    return { ids: [...new Set(answers.flatMap((each) => each.ids))], ...(said.length > 0 ? { meta: said.reduce(merged) } : {}), ...(problem ? { problem } : {}), ...(notes.length > 0 ? { note: notes.join(" ") } : {}) };
  };
  return {
    ontology,
    base: (algorithm) => ({
      specVersion: "1.0",
      id: "classes",
      ontologyRef: ontology.ref,
      layout: { algorithm, seed: 7 },
      styles: {
        defaults: { nodeSize: 10, nodeSizeByDegree: { factor: 0.3, max: 3 } },
        relationships: { [SUB_CLASS_OF]: { lineStyle: "dotted" }, [RDF_TYPE]: { lineStyle: "dashed", width: 1, opacity: 0.6, arrow: "none" } },
        rules: [{ id: "class", label: "Whole class", scope: "node", when: { property: WHOLE_CLASS, op: "notNull" }, apply: { size: 14 } },
          { id: "proposed", label: "Proposed", scope: "edge", when: { property: "proposed", op: "=", value: true }, apply: { lineStyle: "dashed", opacity: 0.5 } }],
      },
    }),
    themes: [{ themeVersion: "1.0", spec: { specVersion: "1.0", id: "automatic", label: "Automatic", ontologyRef: ontology.ref, styles: {} } }],
    actions: [],
    nodes: known.nodes,
    edges: known.edges,
    touching: known.touching,
    total: null,
    classes,
    summary: () => summary,
    instances,
    startLabel: "Class overview",
    start: async () => {
      let problem: RefusalInfo | undefined;
      const view: GraphView = await service.load(sourceId, { abstractionLevel: "classSummary" }).catch((thrown: unknown) => {
        // The classes are known without their counts, and can be opened all the same.
        problem = { code: "NOT_COUNTED", message: thrown instanceof Error ? thrown.message : String(thrown) };
        return classSummary(ontology);
      });
      const counts = new Map(view.nodes.map((node) => [node.id, node.attributes?.instanceCount]));
      for (const node of view.nodes) {
        const count = counts.get(node.id);
        classes.set(node.id, { node, count: typeof count === "number" ? count : null, empty: [...below(node.id)].every((iri) => counts.get(iri) === 0) });
      }
      summary = view.meta;
      return { ...take(view), ...(problem ? { problem } : {}) };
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
    ...(listed.queryLanguages?.includes("sparql") ? { questions: {
      service,
      words: listed.takesQuestions === true,
      example: (wanted) => {
        // A class with others below it may have no instances of its own, and then cannot be asked for by name.
        const usable = (iri: string) => below(iri).size === 1 && !ontology.classes.find((each) => each.iri === iri)?.abstract;
        const all = wanted === undefined ? [...classes.keys()] : [...below(wanted)];
        const leaves = all.filter((iri) => usable(iri) && !classes.get(iri)?.empty);
        const iri = leaves.find((each) => identityKeys(ontology, each).keys.length > 0) ?? leaves[0] ?? wanted ?? ontology.classes[0]?.iri;
        return iri === undefined ? "" : example(ontology, iri);
      },
      translate: (question) => service.translate(sourceId, question, { timeoutMs: PATIENCE }),
      run,
      act,
    } } : {}),
  };
}
