/// <reference types="vite/client" />
// The arena page: a graph browsed a neighbourhood at a time, from the same made-up data or, with
// the backend's API behind the page, from a database, starting at its classes. The graph lives in
// an arena in the core and the layout runs in steps, on a worker where the page allows one.
// Expand, collapse, drag to pin, select one or several, details with their sources, a right-click
// menu, a box to ask the source in, what the result leaves out, undo and redo.

import "@fontsource-variable/inter";
import "@fontsource-variable/geist-mono";

import { buildContextMenu, browserDrafts, browserQueries, browserThemes, getNodeClasses, graphService, identityKeys, isSubclassOf, layerSpecs, queryActions, resolveEffectiveClass, typeLinks, type ArenaEdgeDelta, type ArenaNodeDelta, type ContextMenuItem, type EdgeEnd, type GraphDelta, type GraphEdge, type GraphNode, type GraphView, type GraphViewMeta, type OntologyModel, type QueryInput, type RefusalInfo, type ListedSource, type ThemeMode, type ThemeStore } from "@cgv/core";
import wasmUrl from "@cgv/core/cgv_core.wasm?url";
import { CircleMinus, CirclePlus, Copy, Info, LocateFixed, Maximize2, MessageCircleQuestion, Minimize2, Moon, Network, Pin, PinOff, Plus, Redo2, Scan, Search, Shapes, SquareDashedMousePointer, Sun, Trash2, Undo2 } from "lucide-react";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";

import {
  GraphCanvas,
  GraphContextMenu,
  GraphDetailPanel,
  GraphLegend,
  GraphStatusBanner,
  isForceLayout,
  loadCore,
  useCoreReady,
  useGraphArena,
  useSavedQueries,
  type QueryEntry,
  useThemes,
  type ArenaLayout,
  type ContextRequest,
  type GraphCanvasHandle,
  type GraphMenuCommand,
  type GraphMenuContext,
  type LegendEditing,
  type Look,
  type Themes,
} from "../src/index.js";
import "./tokens.css";
import "./arena.css";
import logoReversed from "./assets/arango-logo-reversed.svg";
import logo from "./assets/arango-logo.svg";
import { IconButton, PanelBorder, Select, usePanelWidth } from "./controls.js";
import { RESULTS } from "./data.js";
import { describedEdge, NodePanel, QueryList, SelectionPanel, type OfferedQuery } from "./NodePanel.js";
import { ActionForm, QuestionBox, useAsking, type Remark } from "./QuestionBox.js";
import { live, madeUp, merged, SUB_CLASS_OF, WHOLE_CLASS, type ClassNode, type Found, type GraphSource, type PageMeta, type Start } from "./source.js";
import { ThemeCard } from "./ThemeCard.js";

/** Set by vite.config.ts when CGV_API_URL says where the backend is. */
declare const __CGV_API__: boolean;
const service = __CGV_API__ || new URLSearchParams(location.search).has("live")
  ? graphService("/api/v1", (url, init) => fetch(url, init))
  : null;

// One fetch: the bytes load the core on this thread and start the worker.
const bytes = fetch(wasmUrl).then((response) => response.arrayBuffer());
const loading = loadCore(bytes.then((b) => b.slice(0)));
// The canvas cannot wait for a font once it draws, so ask for it first.
const fonts = document.fonts.load('500 13px "Inter Variable"').catch(() => []);

// Follows the OS setting until someone picks a mode, then remembers it.
const THEME_KEY = "arango-theme";
function firstMode(): "light" | "dark" {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Storage can be blocked; the OS setting still works.
  }
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
const initialMode = firstMode();
document.documentElement.classList.toggle("dark", initialMode === "dark");

declare global {
  interface Window {
    /** For the browser check (harness/check.mjs). */
    __cgvArena?: {
      positions: () => Array<[string, number, number]>;
      nodes: number;
      edges: number;
      settled: boolean;
      canUndo: boolean;
      canRedo: boolean;
      pinned: string[];
      usingWorker: boolean;
      error: string | null;
      /** Where a node is on screen, relative to the page. */
      screen: (id: string) => { x: number; y: number } | null;
      select: (id: string | null) => void;
      selected: string[];
      selectedEdge: string | null;
      /** How many edges are selected. */
      selectedEdges: number;
      /** A point on an edge, relative to the page. */
      edgeMiddle: (id: string) => { x: number; y: number } | null;
      edgeList: () => Array<{ id: string; source: string; target: string }>;
      ids: () => string[];
      edgeEnds: () => Array<{ source: string; target: string }>;
    };
  }
}

const nodeDelta = (node: GraphNode): ArenaNodeDelta => ({
  id: node.id,
  label: node.label,
  ...(node.class ? { class: node.class } : {}),
  ...(node.classes ? { classes: node.classes } : {}),
  ...(node.attributes ? { attributes: node.attributes } : {}),
  ...(node.attributeState ? { attributeState: node.attributeState } : {}),
});

/** A class, with how many instances it has. */
const classDelta = ({ node, count }: ClassNode): ArenaNodeDelta => ({
  ...nodeDelta(node),
  label: count === null ? node.label : `${node.label} (${count.toLocaleString("en-US")})`,
  attributes: { ...node.attributes, [WHOLE_CLASS]: true },
});

/** Places around a point, evenly spread, so that nodes start where what they replace was. */
const spread = (at: { x: number; y: number }, i: number) => {
  const [far, turn] = [16 * Math.sqrt(i + 0.5), i * 2.399963];
  return { x: at.x + far * Math.cos(turn), y: at.y + far * Math.sin(turn) };
};

/** What an edge is called. One between two classes says how many links it stands for, as they do. */
const edgeName = (edge: GraphEdge, ontology: OntologyModel): string => edge.label ?? ontology.properties.find((p) => p.iri === edge.property)?.label ?? "";
const edgeDelta = (edge: GraphEdge, ontology: OntologyModel): ArenaEdgeDelta => ({
  id: edge.id,
  source: edge.source,
  target: edge.target,
  label: typeof edge.attributes?.instanceCount === "number" ? `${edgeName(edge, ontology)} (${edge.attributes.instanceCount.toLocaleString("en-US")})` : edgeName(edge, ontology),
  ...(edge.property ? { property: edge.property } : {}),
  ...(edge.attributes ? { attributes: edge.attributes } : {}),
  ...(edge.synthetic ? { synthetic: edge.synthetic } : {}),
});

/** The same whatever order its fields are in: the core gives them back sorted. */
const asText = (value: unknown): string =>
  JSON.stringify(value, (_, part: unknown) => (part && typeof part === "object" && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part)) ?? "";

const refusalOf = (thrown: unknown): RefusalInfo => ({ code: "FAILED", message: thrown instanceof Error ? thrown.message : String(thrown) });

function Skeleton() {
  return (
    <div className="workspace" aria-busy="true" aria-label="Loading">
      <main className="stage" style={{ padding: 12 }}><div className="skeleton" style={{ height: "100%" }} /></main>
      <aside className="inspector">
        <div className="skeleton" style={{ height: 280 }} />
        <div className="skeleton" style={{ height: 200 }} />
      </aside>
    </div>
  );
}

function Failure({ text }: { text: string }) {
  return (
    <div className="message error" role="alert">
      <p id="status">{text}</p>
      <button type="button" className="button secondary" onClick={() => location.reload()}>Reload page</button>
    </div>
  );
}

const LAYOUTS: ReadonlyArray<readonly [ArenaLayout, string]> = [
  ["barnesHut", "Force directed"],
  ["linLog", "Force directed, clustered"],
  ["radial", "Radial"],
  ["circular", "Circular"],
  ["grid", "Grid"],
  ["layeredDag", "Layered"],
  ["random", "Random"],
];

const NO_EDGES: ReadonlySet<string> = new Set();
const isSame = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((each) => b.has(each));

/** The settings that undo covers. How fast the layout runs and light or dark mode are not among them. */
interface Settings {
  layout: ArenaLayout;
  /** The theme, and changes to it that are not saved. */
  look: Look;
  gravity: "strong" | "ordinary";
}

/** Where themes are kept. A browser can block that, and then says so when it is used. */
const storage = {
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
  removeItem: (key: string) => localStorage.removeItem(key),
};
const saved = browserThemes(storage);
/** How long a save takes, in milliseconds, as on a server far away. For the checks. */
const saveTime = Number(new URLSearchParams(location.search).get("saveTime"));
const themeStore: ThemeStore = !saveTime ? saved : {
  ...saved,
  put: async (about, theme) => {
    await new Promise((done) => setTimeout(done, saveTime));
    await saved.put(about, theme);
  },
};
const themeDrafts = browserDrafts(storage);
const queryStore = browserQueries(storage);

/** An action that was chosen. */
interface Started {
  query: QueryEntry;
  each: Start[];
  /** What it was chosen on: what it finds is placed around these. */
  around: string[];
  /** What the reader has to say. */
  asks: QueryInput[];
  title: string;
}

/** Some nodes, an edge, or with neither the empty canvas. */
interface Target {
  nodes?: GraphNode[];
  edge?: GraphEdge;
}

/** What a node or an edge gives an action. An input that is left out is not there. */
const givenBy = (values: Record<string, string | null> = {}) => Object.fromEntries(Object.entries(values).flatMap(([name, value]) => (value === null ? [] : [[name, value]])));

const ENDS = ["source", "target"] as const;
/** The nodes of an edge that an action takes. */
const endsInto = (inputs: Partial<Record<EdgeEnd, string>>, edge: GraphEdge) => ENDS.flatMap((end) => (inputs[end] ? [edge[end]] : []));

interface DemoProps {
  source: GraphSource;
  wasm: ArrayBuffer;
  theme: ThemeMode;
}

/** Waits for the saved themes, so that the page starts in the default one. */
function Demo(props: DemoProps) {
  const { ontology, themes: provided } = props.source;
  const themes = useThemes({ ontology, provided, store: themeStore, drafts: themeDrafts });
  return themes.loading ? <Skeleton /> : <Workspace {...props} themes={themes} />;
}

interface Selection {
  nodes: ReadonlySet<string>;
  edges: ReadonlySet<string>;
}

/** A change to the graph: the nodes and edges that it added and removed, and what was selected before it. */
interface Step {
  added: ReadonlySet<string>;
  removed: ReadonlySet<string>;
  before: Selection;
}

/** As many as the arena can undo. */
const MOST_STEPS = 100;

function Workspace({ source, wasm, theme, themes }: DemoProps & { themes: Themes }) {
  const { ontology } = source;
  const [layout, setLayout] = useState<ArenaLayout>("barnesHut");
  const [speed, setSpeed] = useState("1");
  const [gravity, setGravity] = useState<"strong" | "ordinary">("strong");
  const [panelWidth, setPanelWidth] = usePanelWidth();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  /** The selected node, if there is just one. */
  const selected = chosen.size === 1 ? [...chosen][0]! : null;
  const [chosenEdges, setChosenEdges] = useState<ReadonlySet<string>>(NO_EDGES);
  const setSelected = useCallback((id: string | null) => {
    setChosen(new Set(id === null ? [] : [id]));
    setChosenEdges(NO_EDGES);
  }, []);
  const selectEdge = useCallback((id: string) => {
    setChosen(new Set());
    setChosenEdges(new Set([id]));
  }, []);
  // Edges are selected without nodes.
  useEffect(() => {
    if (chosen.size > 0) setChosenEdges(NO_EDGES);
  }, [chosen]);
  /** What was asked for, and what was selected before it. */
  const [menu, setMenu] = useState<(ContextRequest & { before: ReadonlySet<string> }) | null>(null);

  /** Questions to the source that have no answer yet. */
  const [waiting, setWaiting] = useState(0);
  /** Why the last question had no answer. */
  const [problem, setProblem] = useState<RefusalInfo | null>(null);
  /** What to know about the last answer, if it is no problem. */
  const [note, setNote] = useState("");
  // New nodes arrive on rings around the node they came from, or on a circle; then the force
  // layout takes over.
  const spec = useMemo(() => layerSpecs([source.base("circular"), ...themes.layers], ontology), [source, themes.layers, ontology]);
  const arena = useGraphArena({
    wasm, ontology, spec, theme, layout, ticksPerFrame: Number(speed), strongGravity: gravity === "strong",
    view: { layout, look: themes.look, gravity } satisfies Settings,
    onView: (view) => {
      const back = view as Settings;
      setLayout(back.layout);
      themes.recall(back.look);
      setGravity(back.gravity);
    },
  });
  const canvas = useRef<GraphCanvasHandle>(null);

  const shown = useMemo(() => new Set(arena.graph?.view.nodes.map((node) => node.id) ?? []), [arena.graph]);

  /** The class that each node is drawn as. */
  const drawnClasses = useRef(new Map<string, string>());
  useEffect(() => {
    const { view, columns } = arena.graph ?? {};
    drawnClasses.current = new Map(view?.nodes.map((node, i) => [node.id, columns!.strings[columns!.nodes.resolvedClass[i]!] ?? ""]) ?? []);
  }, [arena.graph]);

  const shownEdges = useMemo(() => new Set(arena.graph?.view.edges.map((edge) => edge.id) ?? []), [arena.graph]);
  const meta = arena.graph?.view.meta as PageMeta | undefined;
  const nodeOf = useCallback((id: string) => {
    const whole = source.classes.get(id);
    return whole ? classDelta(whole) : nodeDelta(source.nodes.get(id)!);
  }, [source]);

  const selection = useRef<Selection>({ nodes: chosen, edges: chosenEdges });
  selection.current = { nodes: chosen, edges: chosenEdges };
  /** What was selected until all of it went, and the empty selection that this left. */
  const lost = useRef<{ ids: readonly string[]; left: ReadonlySet<string> } | null>(null);
  /** The changes to the graph that added or removed something, in the order of the arena's history. */
  const steps = useRef<{ done: Step[]; undone: Step[] }>({ done: [], undone: [] });
  const keepStep = useCallback((step: Step) => {
    if (step.added.size + step.removed.size > 0) steps.current = { done: [...steps.current.done.slice(1 - MOST_STEPS), step], undone: [] };
  }, []);
  /** As the arena's. Every change of this page to the graph goes through these, so that an undo knows what was selected. */
  const apply = useCallback(async (delta: Parameters<typeof arena.apply>[0]) => {
    let step: Step | undefined;
    const receipt = await arena.apply((graph) => {
      const wanted = typeof delta === "function" ? delta(graph) : delta;
      const here = new Set([...graph.nodes, ...graph.edges].map(({ id }) => id));
      const gone = new Set(wanted?.removeNodeIds);
      const cut = graph.edges.filter((edge) => gone.has(edge.source) || gone.has(edge.target)).map(({ id }) => id);
      step = {
        added: new Set([...(wanted?.upsertNodes ?? []), ...(wanted?.upsertEdges ?? [])].map(({ id }) => id).filter((id) => !here.has(id))),
        removed: new Set([...gone, ...cut, ...(wanted?.removeEdgeIds ?? [])].filter((id) => here.has(id))),
        before: selection.current,
      };
      return wanted;
    });
    if (step && receipt && !receipt.refused) keepStep(step);
    return receipt;
  }, [arena.apply, keepStep]);
  const collapse = useCallback(async (id: string) => {
    const before = selection.current;
    const receipt = await arena.collapse(id);
    if (receipt) keepStep({ added: new Set(), removed: new Set([...receipt.removedNodeIds, ...receipt.removedEdgeIds]), before });
  }, [arena.collapse, keepStep]);
  /** If this takes away all that is selected, or brings back what was, then what was selected before the change is selected. */
  const undo = useCallback(async () => {
    const delta = (await arena.undo())?.delta;
    const step = steps.current.done.at(-1);
    if (!delta || !step) return;
    const went = new Set([...delta.removeNodeIds, ...delta.removeEdgeIds]);
    const came = new Set([...delta.upsertNodes, ...delta.upsertEdges].map(({ id }) => id as string));
    // One that only moved or pinned something, or changed the layout, is not among the steps.
    if (![...step.added].some((id) => went.has(id)) && ![...step.removed].some((id) => came.has(id))) return;
    steps.current = { done: steps.current.done.slice(0, -1), undone: [...steps.current.undone, step] };
    const { nodes, edges } = selection.current;
    const now = [...nodes, ...edges];
    if (now.some((id) => !went.has(id))) return;
    const gone = now.length === 0 && lost.current?.left === nodes ? lost.current.ids : now;
    if (!gone.some((id) => went.has(id)) && ![...step.before.nodes, ...step.before.edges].some((id) => step.removed.has(id))) return;
    // At once, for an undo that follows before this is drawn.
    selection.current = step.before;
    setChosen(step.before.nodes);
    setChosenEdges(step.before.edges);
  }, [arena.undo]);
  const redo = useCallback(async () => {
    const delta = (await arena.redo())?.delta;
    const step = steps.current.undone.at(-1);
    if (!delta || !step) return;
    const went = new Set([...delta.removeNodeIds, ...delta.removeEdgeIds]);
    if (![...step.removed].some((id) => went.has(id)) && ![...delta.upsertNodes, ...delta.upsertEdges].some(({ id }) => step.added.has(id as string))) return;
    steps.current = { done: [...steps.current.done, step], undone: steps.current.undone.slice(0, -1) };
  }, [arena.redo]);

  /** The edges from instances to their classes that were on the page, by id. The source has none of them. */
  const typeEdges = useRef(new Map<string, GraphEdge>());
  const edgeOf = useCallback((id: string) => source.edges.get(id) ?? typeEdges.current.get(id), [source]);
  /** Whether classes are shown with their instances. */
  const withClasses = meta?.brought !== undefined;
  /**
   * As the arena's `apply`. If classes are shown with their instances, what is added gets its classes and the links to
   * them. `turn` switches that on or off. `make` gets the graph's `meta` without what this keeps there, which is the
   * classes that would not be on the page without it. If that is on, it gets those too, and can give others in `meta`.
   */
  const applyTyped = useCallback((make: (graph: GraphView, brought?: readonly string[]) => GraphDelta | null, turn?: boolean) => apply((graph) => {
    const { brought: before, ...meta } = (graph.meta ?? { abstractionLevel: "instance" }) as PageMeta;
    const here = new Set(graph.nodes.map(({ id }) => id));
    // One that the reader has removed since, and that comes back, is there for itself.
    const was = before?.filter((iri) => here.has(iri));
    const on = turn ?? was !== undefined;
    const delta = make({ ...graph, meta }, on ? was ?? [] : undefined);
    if (!on && was === undefined) return delta;
    const known = graph.edges.filter(({ id }) => typeEdges.current.has(id)).map(({ id }) => id);
    const gone = new Set(delta?.removeNodeIds);
    const after = new Set([...[...here].filter((id) => !gone.has(id)), ...(delta?.upsertNodes ?? []).map(({ id }) => id)]);
    const instances = [...after].flatMap((id) => (source.classes.has(id) ? [] : source.nodes.get(id) ?? []));
    const { brought: held = was ?? [], ...kept } = (delta?.meta ?? meta) as PageMeta;
    if (!on) {
      const leave = held.filter((iri) => after.has(iri));
      return { ...delta, removeNodeIds: [...gone, ...leave], removeEdgeIds: [...(delta?.removeEdgeIds ?? []), ...known], meta: kept };
    }
    const wanted = typeLinks(ontology, instances).filter(({ target }) => source.classes.has(target));
    const members = new Map<string, Set<string>>();
    // The classes above them too. Those link to each other in the source.
    const join = (iri: string, from: string) => {
      const those = members.get(iri) ?? new Set();
      if (those.has(from)) return;
      members.set(iri, those.add(from));
      for (const edge of source.touching.get(iri) ?? []) if (edge.property === SUB_CLASS_OF && edge.source === iri && source.classes.has(edge.target)) join(edge.target, from);
    };
    for (const { source: from, target } of wanted) join(target, from);
    const back = [...members.keys()].filter((iri) => gone.delete(iri));
    const fresh = [...members.keys()].filter((iri) => !after.has(iri) && !here.has(iri));
    for (const iri of [...back, ...fresh]) after.add(iri);
    const [brought, places] = [new Set([...held.filter((iri) => after.has(iri)), ...back, ...fresh]), canvas.current?.positions()];
    /** Amid its instances, if they have a place. */
    const middle = (iri: string) => {
      const at = [...members.get(iri)!].flatMap((id) => places?.get(id) ?? []);
      return at.length === 0 ? {} : { x: at.reduce((sum, { x }) => sum + x, 0) / at.length, y: at.reduce((sum, { y }) => sum + y, 0) / at.length, provisional: true };
    };
    const linked = new Set([...graph.edges.map(({ id }) => id), ...(delta?.upsertEdges ?? []).map(({ id }) => id)]);
    const between = [...back, ...fresh].flatMap((iri) => source.touching.get(iri) ?? []).filter((edge) => !linked.has(edge.id) && after.has(edge.source) && after.has(edge.target));
    for (const edge of wanted) typeEdges.current.set(edge.id, edge);
    const ids = new Set(wanted.map(({ id }) => id));
    const [unlinked, stale] = [wanted.filter(({ id }) => !linked.has(id)), known.filter((id) => !ids.has(id))];
    // An undo step that undoes nothing would also cost what can be redone.
    if (!delta && was && fresh.length + unlinked.length + stale.length === 0) return null;
    return {
      ...delta,
      removeNodeIds: [...gone],
      removeEdgeIds: [...(delta?.removeEdgeIds ?? []), ...stale],
      upsertNodes: [...(delta?.upsertNodes ?? []), ...fresh.map((iri) => ({ ...nodeOf(iri), ...middle(iri) }))],
      upsertEdges: [
        ...(delta?.upsertEdges ?? []), ...[...new Set(between)].map((edge) => edgeDelta(edge, ontology)),
        // The legend names them once. So many labels would hide the others.
        ...unlinked.map((edge) => ({ ...edgeDelta(edge, ontology), label: "" })),
      ],
      meta: { ...kept, brought: [...brought] },
    };
  }), [source, ontology, apply, nodeOf]);

  /**
   * Adds `ids` and every known edge between them and what is in the graph by then. `instead` are
   * nodes that they replace: the new ones start from there.
   */
  const add = useCallback(
    /** Says whether any of it was new, and which nodes were. */
    async (ids: string[], anchors: string[], said?: PageMeta, instead: string[] = []): Promise<{ isNew: boolean; fresh: string[] }> => {
      let isNew = false;
      let fresh: string[] = [];
      const receipt = await applyTyped(({ nodes, edges, meta }, brought) => {
        const [present, linked] = [new Set(nodes.map((node) => node.id)), new Set(edges.map((edge) => edge.id))];
        const opened = instead.filter((id) => present.has(id));
        // A class that is shown with its instances stays among them until that is switched off.
        const gone = brought ? [] : opened.filter((id) => present.delete(id));
        const newly = brought ? opened.filter((id) => !brought.includes(id)) : [];
        const place = opened[0] === undefined ? undefined : canvas.current?.positions().get(opened[0]);
        fresh = ids.filter((id) => !present.has(id) && source.nodes.has(id));
        // A node that a query found may have had no name until now.
        const labels = new Map(nodes.map((node) => [node.id, node.label]));
        // Or only a class further up than its own.
        const drawn = drawnClasses.current;
        const moved = (id: string) => {
          const [was, now] = [drawn.get(id), resolveEffectiveClass(ontology, getNodeClasses(source.nodes.get(id)!)).primaryClass];
          return was !== undefined && now !== null && was !== now && ontology.classes.some((each) => each.iri === now);
        };
        const renamed = ids.filter((id) => present.has(id) && source.nodes.has(id) && (nodeOf(id).label !== labels.get(id) || moved(id)));
        for (const id of fresh) present.add(id);
        const links = new Map<string, GraphEdge>();
        // An answer can also link nodes that were here before it.
        for (const edge of source.edges.values()) {
          if (!linked.has(edge.id) && present.has(edge.source) && present.has(edge.target)) links.set(edge.id, edge);
        }
        // What was left out of nodes that are all gone says nothing about these.
        const held = nodes.some(({ id }) => !source.classes.has(id));
        isNew = fresh.length > 0 || links.size > 0 || renamed.length > 0;
        const both = said ? merged(held ? meta : undefined, said) : meta;
        const news = asText(both) !== asText(meta);
        if (fresh.length === 0 && links.size === 0 && gone.length === 0 && newly.length === 0 && renamed.length === 0 && !news) return null;
        return {
          removeNodeIds: gone,
          upsertNodes: [...fresh.map((id, i) => ({ ...nodeOf(id), ...(place ? { ...spread(place, i), provisional: true } : {}) })), ...renamed.map(nodeOf)],
          upsertEdges: [...links.values()].map((edge) => edgeDelta(edge, ontology)),
          anchorSeedIds: anchors.filter((id) => present.has(id)),
          ...(brought && newly.length > 0 ? { meta: { ...both, brought: [...brought, ...newly] } } : news ? { meta: { ...both } } : {}),
        };
      });
      return { isNew, fresh: receipt && !receipt.refused ? fresh : [] };
    },
    [source, ontology, applyTyped, nodeOf],
  );

  /** What the last answer selected. */
  const byAnswer = useRef<ReadonlySet<string> | null>(null);
  /** To call with a question. Says at its answer whether the reader has selected something else since. */
  const watchSelection = useCallback(() => {
    const was = selection.current;
    return () => {
      const { nodes, edges } = selection.current;
      return nodes !== byAnswer.current && !(isSame(nodes, was.nodes) && isSame(edges, was.edges));
    };
  }, []);
  /**
   * As `add`, and what is new is then selected, to go on from. If nothing is, or if the reader has
   * selected something else while waiting, the selection stays.
   */
  const addAndSelect = useCallback(async (hasMoved: () => boolean, ...those: Parameters<typeof add>) => {
    const added = await add(...those);
    if (added.fresh.length > 0 && !hasMoved()) {
      byAnswer.current = new Set(added.fresh);
      setChosen(byAnswer.current);
      setChosenEdges(NO_EDGES);
    }
    return added;
  }, [add]);

  /** Back to the classes alone. Undo returns to what was there. */
  const showOverview = useCallback(() => applyTyped(({ nodes, edges }, brought) => {
    const [present, linked] = [new Set(nodes.map((node) => node.id)), new Set(edges.map((edge) => edge.id))];
    const between = [...source.edges.values()].filter((edge) => source.classes.has(edge.source) && source.classes.has(edge.target));
    const gone = [...present].filter((id) => !source.classes.has(id));
    const back = [...source.classes.keys()].filter((id) => !present.has(id));
    if (gone.length === 0 && back.length === 0) return null;
    return {
      removeNodeIds: gone,
      upsertNodes: back.map(nodeOf),
      upsertEdges: between.filter((edge) => !linked.has(edge.id)).map((edge) => edgeDelta(edge, ontology)),
      // All of them belong here, also without the switch.
      meta: { ...source.summary(), ...(brought ? { brought: [] } : {}) },
    };
  }), [source, ontology, applyTyped, nodeOf]);

  /** The answer to a query in the place of what is shown. Undo returns to that. */
  const showAnswer = useCallback(async ({ ids, meta: said }: Found) => {
    await applyTyped(({ nodes, edges }, brought) => {
      const [on, linked, wanted] = [new Set(nodes.map((node) => node.id)), new Set(edges.map((edge) => edge.id)), new Set(ids)];
      return {
        removeNodeIds: [...on].filter((id) => !wanted.has(id)),
        upsertNodes: ids.map(nodeOf),
        upsertEdges: [...source.edges.values()].filter((edge) => !linked.has(edge.id) && wanted.has(edge.source) && wanted.has(edge.target)).map((edge) => edgeDelta(edge, ontology)),
        meta: { ...said, ...(brought ? { brought: [] } : {}) },
      };
    });
    setProblem(null);
    setNote("");
    setSelected(null);
    canvas.current?.fitAll();
  }, [source, ontology, applyTyped, nodeOf, setSelected]);
  const [boxOpen, setBoxOpen] = useState(false);
  const queries = useSavedQueries({ ontologyId: ontology.ref.ontology_id, store: queryStore, service: source.questions?.service ?? null, theme: themes.queries, carried: ontology.queries });
  const asking = useAsking<Found & Remark>(source.questions, queries.all, (query) => source.questions!.run(query), showAnswer);
  /** What the saved queries, also those of the ontology, let a menu do. One that is no template cannot be filled. */
  const actions = useMemo(() => [...source.actions, ...queries.all.flatMap((query) => (query.plain === null ? queryActions(query) : []))], [source, queries.all]);
  /** An action that waits for the values it asks for. */
  const [action, setAction] = useState<Started | null>(null);
  /** The example that the box was opened with, which another may replace. */
  const given = useRef("");
  const toggleAsking = () => {
    if (boxOpen) asking.cancel();
    // An empty box under a question had no answer to show. An example would look like one.
    else if (asking.saved === null && (asking.sparql.trim() === "" ? asking.words.trim() === "" : asking.sparql === given.current)) {
      const node = selected === null ? undefined : source.nodes.get(selected);
      given.current = source.questions!.example(node && (source.classes.has(node.id) ? node.id : node.class ?? node.classes?.[0]));
      asking.write({ sparql: given.current, answers: "" });
    }
    setBoxOpen(!boxOpen);
  };

  /** Asks the source, and says on the page that it is being asked and why it had no answer. */
  const ask = useCallback(async <T extends Found>(question: () => Promise<T>): Promise<T | null> => {
    setWaiting((n) => n + 1);
    setNote("");
    try {
      const found = await question();
      setProblem(null);
      return found;
    } catch (thrown) {
      setProblem(refusalOf(thrown));
      return null;
    } finally {
      setWaiting((n) => n - 1);
    }
  }, []);

  /** The known nodes one edge away from any of `ids`, on screen or not. */
  const around = useCallback(
    (ids: readonly string[]) => [...new Set(ids.flatMap((id) => (source.touching.get(id) ?? []).map((edge) => (edge.source === id ? edge.target : edge.source))))],
    [source],
  );
  /** Adds what an action finds. */
  const act = async ({ query, each, around: ids }: Started, given: { inputs: Record<string, string>; nodes: Record<string, string> } = { inputs: {}, nodes: {} }) => {
    const hasMoved = watchSelection();
    const found = await ask(() => source.questions!.act({ template: query.turtle, ...given }, each));
    if (!found) return false;
    const isNew = found.ids.length > 0 && (await addAndSelect(hasMoved, [...new Set([...ids, ...found.ids])], ids, found.meta)).isNew;
    // Without a word, a query that ran would look like one that did not.
    const notes = [...(isNew ? [] : ["This query found only what is already in the graph."]), ...(found.note ? [found.note] : [])];
    if (found.problem) setProblem(found.problem);
    else setNote(notes.join(" "));
    return true;
  };
  const expand = useCallback(async (...all: string[]) => {
    const ids = all.filter((id) => !source.classes.has(id));
    const hasMoved = watchSelection();
    const found = await ask(() => source.around(ids));
    if (found) await addAndSelect(hasMoved, [...new Set([...ids, ...found.ids])], ids, found.meta);
  }, [ask, source, addAndSelect, watchSelection]);

  /** Puts some of its instances in the place of each class. */
  const opening = useRef<Promise<void>>(Promise.resolve());
  const openNow = useCallback(async (iris: readonly string[], hasMoved: () => boolean) => {
    // As the arena has it, which can be ahead of what is rendered.
    let on: ReadonlySet<string> = new Set();
    await arena.apply(({ nodes }) => {
      on = new Set(nodes.map((node) => node.id));
      return null;
    });
    const found = await ask(() => source.instances(iris, on));
    if (!found) return;
    const { ids, missing, meta: said } = found;
    if (ids.length > 0) await addAndSelect(hasMoved, ids, [], said, iris.filter((iri) => !missing.includes(iri)));
    if (missing.length === 0) return;
    const withheld = said?.withheldSources ?? 0;
    const names = missing.map((iri) => source.nodes.get(iri)?.label ?? iri).join(", ");
    setProblem(said?.refusal ?? said?.admissionRefusal ?? {
      code: "NO_INSTANCES",
      message: said?.failedSources?.length ? `Instances of ${names} could not be loaded. No answer from ${said.failedSources.join(", ")}.`
        : withheld > 0 ? `No instances of ${names} to show, with ${withheld} ${withheld === 1 ? "source" : "sources"} withheld by policy.`
        : said?.partial || said?.truncated ? `The answer was incomplete and had no instances of ${names}.`
        : `There are no instances of ${names} to show.`,
    });
  }, [ask, source, addAndSelect, arena.apply]);
  /** One opening at a time, so that each links to what the one before it has shown. */
  const open = useCallback((...iris: string[]) => {
    const hasMoved = watchSelection();
    opening.current = opening.current.then(() => openNow(iris, hasMoved)).catch((thrown: unknown) => setProblem(refusalOf(thrown)));
    return opening.current;
  }, [openNow, watchSelection]);

  const begin = useCallback(async () => {
    const found = await ask(source.start);
    if (!found) return;
    await add(found.ids, found.select ? [found.select] : [], found.meta);
    setSelected(found.select ?? null);
    if (found.problem) setProblem(found.problem);
  }, [ask, source, add, setSelected]);

  /** Selects a neighbour and centres on it, adding it first if it is not on screen. */
  const goTo = async (id: string) => {
    if (!shown.has(id)) await add([id], selected ? [selected] : []);
    else canvas.current?.focusNode(id);
    setSelected(id);
  };

  const started = useRef(false);
  useEffect(() => {
    if (started.current || arena.loading || arena.error || arena.graph === null) return;
    started.current = true;
    void begin();
  }, [arena.loading, arena.error, arena.graph, begin]);

  /** Every node that is drawn. What a style hides stays out, as it does from a box. */
  const selectAll = useCallback(() => {
    const { view, order, columns } = arena.graph!;
    setChosen(new Set(order.nodeOrder.filter((_, i) => !columns.nodes.hidden[i]).map((at) => view.nodes[at]!.id)));
  }, [arena.graph]);

  // Ctrl+Z undoes, Ctrl+Shift+Z and Ctrl+Y redo, Ctrl+A selects every node (Cmd on a Mac).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A text has its own undo, and its own select all.
      if (event.target instanceof HTMLElement && event.target.matches("input:not([type=range], [type=color]), textarea")) return;
      if (event.key === "Escape") return setSelected(null);
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) void undo();
      else if ((key === "z" && event.shiftKey) || key === "y") void redo();
      else if (key === "a" && !event.shiftKey && !event.altKey) {
        setMenu(null);
        if (arena.graph) selectAll();
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, arena.graph, setSelected, selectAll]);

  // What has gone is no longer selected, unless something else is by now.
  useEffect(() => {
    if (!arena.graph || ([...chosen].every((id) => shown.has(id)) && [...chosenEdges].every((id) => shownEdges.has(id)))) return;
    const nodes = new Set([...chosen].filter((id) => shown.has(id)));
    const edges = new Set([...chosenEdges].filter((id) => shownEdges.has(id)));
    if (nodes.size + edges.size === 0) lost.current = { ids: [...chosen, ...chosenEdges], left: nodes };
    setChosen((now) => (now === chosen ? nodes : now));
    setChosenEdges((now) => (now === chosenEdges ? edges : now));
  }, [chosen, chosenEdges, shown, shownEdges, arena.graph]);

  const drawnEdges = useMemo(() => new Set([...chosenEdges].filter((id) => shownEdges.has(id))), [chosenEdges, shownEdges]);
  const edge = drawnEdges.size === 1 ? edgeOf([...drawnEdges][0]!) : undefined;
  const editing: LegendEditing = {
    spec,
    edits: themes.edits,
    onEdit: themes.edit,
    onSelect: (found) => {
      setChosen(new Set("nodes" in found ? found.nodes : []));
      setChosenEdges(new Set("edges" in found ? found.edges : []));
    },
    edgeOf,
    nodeOf: (id) => source.nodes.get(id),
    fixedRules: source.base("circular").styles.rules?.map(({ id }) => id) ?? [],
  };
  const result = !meta ? "whole" : meta.refusal ? "refused" : meta.partial ? "partial" : meta.withheldSources ? "withheld" : meta.staleSources ? "stale" : "whole";

  useEffect(() => {
    window.__cgvArena = {
      positions: () => [...(canvas.current?.positions() ?? [])].map(([id, at]) => [id, at.x, at.y]),
      nodes: arena.graph?.view.nodes.length ?? 0,
      edges: arena.graph?.view.edges.length ?? 0,
      settled: arena.settled,
      canUndo: arena.canUndo,
      canRedo: arena.canRedo,
      pinned: [...arena.pinned],
      usingWorker: arena.usingWorker,
      error: arena.error?.message ?? null,
      screen: (id) => {
        const at = canvas.current?.nodeViewport(id);
        const box = document.querySelector(".canvas")?.getBoundingClientRect();
        return at && box ? { x: box.left + at.x, y: box.top + at.y } : null;
      },
      select: setSelected,
      selected: [...chosen],
      selectedEdge: edge?.id ?? null,
      selectedEdges: drawnEdges.size,
      edgeMiddle: (id) => {
        const [found, box] = [edgeOf(id), document.querySelector(".canvas")?.getBoundingClientRect()];
        const [from, to] = [found && canvas.current?.nodeViewport(found.source), found && canvas.current?.nodeViewport(found.target)];
        return from && to && box ? { x: box.left + (from.x + to.x) / 2, y: box.top + (from.y + to.y) / 2 } : null;
      },
      edgeList: () => arena.graph?.view.edges.map(({ id, source, target }) => ({ id, source, target })) ?? [],
      ids: () => arena.graph?.view.nodes.map((node) => node.id) ?? [],
      edgeEnds: () => arena.graph?.view.edges.map(({ source, target }) => ({ source, target })) ?? [],
    };
  }, [arena.graph, arena.settled, arena.canUndo, arena.canRedo, arena.pinned, arena.usingWorker, arena.error, chosen, setSelected, edge, drawnEdges, source]);

  const menuNode = menu?.target === "node" ? source.nodes.get(menu.id) : undefined;
  const menuEdge = menu?.target === "edge" ? edgeOf(menu.id) : undefined;
  /** The menu's nodes: all that are selected, if it was opened on one of them. */
  const menuNodes = useMemo(
    () => !menuNode ? [] : chosen.has(menuNode.id) ? [...chosen].flatMap((id) => source.nodes.get(id) ?? []) : [menuNode],
    [menuNode, chosen, source],
  );
  /** What a menu or the panel offers something for. */
  const menuTarget: Target | null = !menu ? null : menuNodes.length > 0 ? { nodes: menuNodes } : menuEdge ? { edge: menuEdge } : {};
  const contextOf = ({ nodes, edge: on }: Target): GraphMenuContext =>
    nodes ? { target: "node", nodes }
      : on ? { target: "edge", ...(on.property ? { edgeProperty: on.property } : {}), ends: { source: source.nodes.get(on.source)!, target: source.nodes.get(on.target)! }, ...(on.attributes ? { attributes: on.attributes } : {}), ...(on.attributeState ? { attributeState: on.attributeState } : {}) }
      : { target: "canvas" };
  // It stays the same while the menu is open, which works out its commands from it.
  const context = useMemo(() => contextOf(menuTarget ?? {}), [menuNodes, menuEdge, source]);
  const menuGone = (menuNode && !shown.has(menuNode.id)) || (menuEdge && !(shown.has(menuEdge.source) && shown.has(menuEdge.target)));
  useEffect(() => {
    if (menuGone) setMenu(null);
  }, [menuGone]);

  if (arena.loading) return <Skeleton />;
  const remaining = source.total === null ? 0 : source.total - shown.size;
  const addAll = () => void add([...source.nodes.keys()], []);
  const addAllLabel = `Add all ${(source.total ?? 0).toLocaleString("en-US")}`;
  const arrange = (next: ArenaLayout) => {
    setLayout(next);
    canvas.current?.fitAll();
  };
  const copy = (id: string): GraphMenuCommand => ({ id: "copy", label: "Copy ID", icon: <Copy size={16} />, run: () => void navigator.clipboard?.writeText(id).catch(() => {}) });
  const nameOf = (id: string) => source.nodes.get(id)?.label ?? id;
  const edgeTitle = (of: GraphEdge) => `${nameOf(of.source)} ${edgeName(of, ontology).toLowerCase() || "linked to"} ${nameOf(of.target)}`;
  const pinHere = (ids: readonly string[]) => {
    const at = canvas.current?.positions();
    if (at) void arena.pinAll(Object.fromEntries(ids.flatMap((id) => { const place = at.get(id); return place ? [[id, place]] : []; })));
  };
  /** There are neighbours to add, or there may be. */
  const canExpand = (ids: readonly string[]) =>
    ids.some((id) => !source.classes.has(id) && source.known(id) === "no" && source.canAsk(id)) || around(ids.filter((id) => !source.classes.has(id))).some((id) => !shown.has(id));
  /** Classes that are shown as one node and may have instances. */
  const canOpen = (ids: readonly string[]) => ids.some((id) => source.classes.has(id) && !source.classes.get(id)!.empty);
  const allClasses = (ids: readonly string[]) => ids.length > 0 && ids.every((id) => source.classes.has(id));
  const openCommand = (ids: readonly string[]): GraphMenuCommand => ({
    id: "open", label: "Show instances", icon: <Maximize2 size={16} />, disabled: !canOpen(ids), disabledReason: "It has no instances", run: () => void open(...ids.filter((id) => canOpen([id]))),
  });
  const whyNot = (ids: readonly string[]) =>
    !ids.every((id) => source.canAsk(id)) ? (ids.some((id) => !source.canAsk(id) && getNodeClasses(source.nodes.get(id)!).some((iri) => identityKeys(ontology, iri).keys.length > 0)) ? "The query did not select its key" : "The ontology gives this node no key")
      : ids.some((id) => source.known(id) === "first") ? "It has more neighbors than can be added"
      : "All neighbors are shown";
  const toggle = (id: string) => setChosen((was) => {
    const next = new Set(was);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const commandsFor = (): GraphMenuCommand[] => {
    if (menu && menuNode && menuNodes.length > 1) {
      const ids = menuNodes.map((node) => node.id);
      const loose = ids.filter((id) => !arena.pinned.has(id));
      return [
        allClasses(ids) ? openCommand(ids)
          : { id: "expand", label: "Expand", icon: <Maximize2 size={16} />, disabled: !canExpand(ids), disabledReason: whyNot(ids), run: () => void expand(...ids) },
        loose.length > 0
          ? { id: "pin", label: "Pin", icon: <Pin size={16} />, run: () => pinHere(loose) }
          : { id: "unpin", label: "Unpin", icon: <PinOff size={16} />, run: () => void arena.unpin(ids) },
        { id: "deselect", label: "Remove from selection", icon: <CircleMinus size={16} />, run: () => toggle(menuNode.id) },
        { id: "remove", label: "Remove from view", icon: <Trash2 size={16} />, run: () => void apply({ removeNodeIds: ids }) },
      ];
    }
    if (menuNode) {
      const { id } = menuNode;
      const near = around([id]).filter((other) => other !== id && shown.has(other)).length;
      const pinned = arena.pinned.has(id);
      const before = menu?.before ?? chosen;
      return [
        ...(before.size > 0 && !before.has(id) ? [{ id: "select", label: "Add to selection", icon: <CirclePlus size={16} />, run: () => setChosen(new Set([...before, id])) }] : []),
        ...(source.classes.has(id) ? [openCommand([id])] : [
          { id: "expand", label: "Expand", icon: <Maximize2 size={16} />, disabled: !canExpand([id]), disabledReason: whyNot([id]), run: () => void expand(id) },
          { id: "collapse", label: "Collapse", icon: <Minimize2 size={16} />, disabled: near === 0, disabledReason: "No neighbors are shown", run: () => void collapse(id) },
        ]),
        pinned
          ? { id: "unpin", label: "Unpin", icon: <PinOff size={16} />, run: () => void arena.unpin([id]) }
          : { id: "pin", label: "Pin", icon: <Pin size={16} />, run: () => pinHere([id]) },
        { id: "center", label: "Center", icon: <LocateFixed size={16} />, run: () => canvas.current?.focusNode(id) },
        copy(id),
        { id: "remove", label: "Remove from view", icon: <Trash2 size={16} />, run: () => void apply({ removeNodeIds: [id] }) },
      ];
    }
    if (menuEdge) {
      return [
        { id: "details", label: "Show details", icon: <Info size={16} />, run: () => selectEdge(menuEdge.id) },
        ...[...new Set([menuEdge.source, menuEdge.target])].map((id) => ({ id: `go:${id}`, label: `Go to ${nameOf(id)}`, icon: <LocateFixed size={16} />, run: () => void goTo(id) })),
        copy(menuEdge.id),
      ];
    }
    return [
      { id: "fit", label: "Fit to screen", icon: <Scan size={16} />, run: () => canvas.current?.fitAll() },
      ...(shown.size > 0 ? [{ id: "select", label: "Select all", icon: <SquareDashedMousePointer size={16} />, run: selectAll }] : []),
      ...(arena.pinned.size > 0 ? [{ id: "unpin", label: "Unpin all", icon: <PinOff size={16} />, run: () => void arena.unpin([...arena.pinned]) }] : []),
      ...(remaining > 0 ? [{ id: "all", label: addAllLabel, icon: <Plus size={16} />, run: addAll }] : []),
      ...(shown.size > 0 ? LAYOUTS.map(([value, label]) => ({ id: `layout:${value}`, label, group: "Layout", checked: value === layout, run: () => arrange(value) })) : []),
    ];
  };
  const hasClass = ({ nodes = [], edge: on }: Target) => [...nodes.map(({ id }) => id), ...(on ? [on.source, on.target] : [])].some((id) => source.classes.has(id));
  const refineFor = (target: Target) => (item: ContextMenuItem): ContextMenuItem | null => {
    const { nodes = [], edge: on } = target;
    if (hasClass(target)) {
      // A class is no node to start from: the form asks for one. The rest of what the ontology offers is for instances.
      return item.kind === "action" && queries.all.some(({ iri }) => iri === item.id) ? { kind: "action", id: item.id, label: item.label } : null;
    }
    const from = item.nodeInput ? nodes.map(({ id }) => id) : on && item.edgeInputs ? endsInto(item.edgeInputs, on) : [];
    if (item.kind === "action" && !item.disabled && !from.every((id) => source.canAsk(id))) return { ...item, disabled: true, disabledReason: whyNot(from.filter((id) => !source.canAsk(id))) };
    if (item.kind !== "expand" || item.disabled) return item;
    const unknown = nodes.filter(({ id }) => source.known(id, item.propertyIri) === "no");
    if (unknown.length > 0) return unknown.some(({ id }) => source.canAsk(id)) ? item : { ...item, disabled: true, disabledReason: whyNot(unknown.map(({ id }) => id)) };
    const ends = nodes.flatMap(({ id }) => (source.touching.get(id) ?? []).filter((each) => each.source === id && each.property === item.propertyIri).map((each) => each.target));
    if (ends.length === 0) return null;
    return ends.every((id) => shown.has(id)) ? { ...item, disabled: true, disabledReason: nodes.some(({ id }) => source.known(id, item.propertyIri) === "first") ? "It has more neighbors than can be added" : "Already shown" } : item;
  };
  const chooseFor = async (target: Target, item: ContextMenuItem) => {
    const { nodes, edge: on } = target;
    const from = on ? [on.target] : (nodes ?? []).map((node) => node.id);
    if (item.kind === "expand") {
      const hasMoved = watchSelection();
      const found = await ask(() => source.around(from, item.propertyIri));
      if (found) await addAndSelect(hasMoved, [...from, ...found.ids], from, found.meta);
      return;
    }
    const query = queries.all.find(({ iri }) => iri === item.id);
    if (query) {
      const { nodeInput, edgeInputs = {}, values = [] } = item;
      const asked = query.inputs.filter(({ name }) => name !== nodeInput && !Object.hasOwn(values[0] ?? {}, name));
      const start: Started = hasClass(target) || (!nodes && !on)
        ? { query, each: [{ nodes: {}, inputs: {} }], asks: asked, around: [], title: query.label }
        : nodes ? {
          query, each: from.map((id, i) => ({ nodes: nodeInput ? { [nodeInput]: id } : {}, inputs: givenBy(values[i]) })), asks: asked, around: from,
          title: `${query.label}: ${from.length === 1 ? nameOf(from[0]!) : `${from.length} nodes`}`,
        } : {
          query, each: [{ nodes: Object.fromEntries(ENDS.flatMap((end) => (edgeInputs[end] ? [[edgeInputs[end], on![end]]] : []))), inputs: givenBy(values[0]) }],
          // One for a node that does not fit is left out.
          asks: asked.filter(({ end }) => !end), around: [on!.source, on!.target], title: `${query.label}: ${edgeTitle(on!)}`,
        };
      if (start.asks.length > 0) setAction(start);
      else await act(start);
    } else if (nodes || on) {
      await addAndSelect(() => false, [...new Set((on ? [on.id] : from).flatMap((id) => source.act(item.id, id)))], from);
    }
  };
  /** The queries for the one node or edge that is selected. */
  const offered = (target: Target): OfferedQuery[] =>
    buildContextMenu(ontology, actions, contextOf(target)).flatMap((each) => {
      const item = refineFor(target)(each);
      const query = item && queries.all.find(({ iri }) => iri === item.id);
      return !item || !query ? [] : [{ id: item.id, label: item.label, ...(query.description ? { description: query.description } : {}), ...(item.disabled ? { whyNot: item.disabledReason ?? "It cannot run here" } : {}), run: () => void chooseFor(target, item) }];
    });
  /** As the menu of the node would give them, if the query were in it: the form lists nodes of the class that it takes, which can be another than it is offered on. */
  const valuesFrom = (query: QueryEntry, id: string) => {
    const anywhere = queryActions(query).filter(({ target }) => target === "node").map((each) => ({ ...each, applicableTypes: [] }));
    const item = buildContextMenu(ontology, anywhere, contextOf({ nodes: [source.nodes.get(id)!] })).find((each) => each.id === query.iri);
    return { values: item?.values?.[0] ?? {}, ...(item?.disabled ? { whyNot: item.disabledReason ?? "It cannot run here" } : {}) };
  };
  const instancesOf = async (iri: string) => {
    const { meta: said } = await source.instances([iri], shown);
    const below = new Set(ontology.classes.map((each) => each.iri).filter((each) => isSubclassOf(ontology, each, iri)));
    const nodes = [...source.nodes.values()]
      .filter((node) => !source.classes.has(node.id) && source.canAsk(node.id) && getNodeClasses(node).some((each) => below.has(each)))
      .map(({ id, label }) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label));
    return { nodes, more: said?.truncated !== undefined };
  };
  /** The node that an input can take. */
  const selectedNode = selected !== null && !source.classes.has(selected) && source.canAsk(selected) ? source.nodes.get(selected) ?? null : null;
  const empty = started.current && arena.graph !== null && shown.size === 0 && waiting === 0;
  const wholes = [...shown].filter((id) => source.classes.has(id)).length;
  const single = shown.size - wholes;
  // How many are shown changes with every change to the graph, not only with an answer.
  const banner = wholes > 0 && single === 0 ? source.summary() ?? null
    : meta && { ...meta, ...(meta.truncated ? { truncated: { shown: single, reason: meta.truncated.reason } } : {}), ...(meta.linksMissing ? { partial: true } : {}) };
  const count = (n: number) => n.toLocaleString("en-US");
  const status = [
    ...(wholes > 0 ? [`${count(wholes)} ${wholes === 1 ? "class" : "classes"}`] : []),
    ...(wholes > 0 && single === 0 ? [] : [`${count(single)}${source.total === null ? "" : ` of ${count(source.total)}`} ${single === 1 && source.total === null ? "node" : "nodes"}`]),
    `${count(shownEdges.size)} ${shownEdges.size === 1 ? "edge" : "edges"}`,
    ...(waiting > 0 ? ["loading"] : []),
    ...(arena.settled ? [] : ["arranging"]),
  ].join(", ");
  return (
    <div className="workspace">
      <main className="stage">
        <div className="toolbar" role="toolbar" aria-label="Graph">
          <IconButton label="Undo" disabled={!arena.canUndo} onClick={() => void undo()}><Undo2 /></IconButton>
          <IconButton label="Redo" disabled={!arena.canRedo} onClick={() => void redo()}><Redo2 /></IconButton>
          <span className="rule" />
          <IconButton label="Fit to screen" onClick={() => canvas.current?.fitAll()}><Scan /></IconButton>
          <Select label="Layout" hideLabel value={layout} options={LAYOUTS} onChange={arrange} />
          {source.classes.size > 0 && (
            <button type="button" className="button" disabled={single === 0 && wholes === source.classes.size} onClick={() => { setSelected(null); void showOverview(); }}><Shapes />Class overview</button>
          )}
          {source.classes.size > 0 && (
            <button type="button" className="button" aria-pressed={withClasses} onClick={() => void applyTyped(() => null, !withClasses)}><Network />Show classes</button>
          )}
          {source.questions && (
            <button type="button" className="button" aria-expanded={boxOpen} onClick={toggleAsking}><MessageCircleQuestion />Ask</button>
          )}
          {remaining > 0 && (
            <button type="button" className="button" onClick={addAll}><Plus />{addAllLabel}</button>
          )}
        </div>
        {boxOpen && source.questions && <QuestionBox asking={asking} queries={queries} ontology={ontology} selected={selectedNode} themeName={themes.current.name} inWords={source.questions.words} onClose={toggleAsking} theme={theme} />}
        {action && <ActionForm key={action.query.iri + JSON.stringify(action.each)} title={action.title} inputs={action.asks} ontology={ontology} selected={selectedNode} instancesOf={instancesOf} valuesFrom={(id) => valuesFrom(action.query, id)} busy={waiting > 0} onClose={() => setAction(null)}
          onRun={(given) => void act(action, given).then((done) => { if (done) setAction((now) => (now === action ? null : now)); })} />}
        <GraphStatusBanner className="banner" meta={banner} refused={problem ?? arena.refused} theme={theme} />
        <div className="remark" role="status">{note && <p><Info aria-hidden />{note}</p>}</div>
        <div className="canvas">
          <GraphCanvas
            ref={canvas}
            graph={arena.graph}
            ontology={ontology}
            incremental
            nodeScale="graph"
            positions={arena.positions}
            selected={chosen}
            pinned={arena.pinned}
            emptyMessage=""
            onSelect={(id, { add: more }) => (more ? toggle(id) : setSelected(id))}
            onSelectBox={(ids) => setChosen(new Set([...chosen, ...ids]))}
            onClearSelection={() => setSelected(null)}
            selectedEdge={drawnEdges}
            onSelectEdge={selectEdge}
            onNodeDrop={arena.pin}
            onContextMenu={(request) => {
              if (request.target === "node" && !chosen.has(request.id)) setSelected(request.id);
              setMenu({ ...request, before: chosen });
            }}
          />
          {empty && !arena.error && (
            <div className="message">
              <p>No nodes shown.</p>
              <button type="button" className="button secondary" onClick={() => void begin()}><Plus />{source.startLabel}</button>
            </div>
          )}
        </div>
        {menu && !menuGone && (
          <GraphContextMenu
            at={menu}
            context={context}
            ontology={ontology}
            actions={actions}
            commands={commandsFor()}
            actionsTitle={source.questions ? "Queries" : "Actions"}
            actionIcon={<Search size={16} />}
            refine={refineFor(menuTarget ?? {})}
            onChoose={(item) => void (menuTarget && chooseFor(menuTarget, item))}
            onClose={() => setMenu(null)}
            theme={theme}
            {...(menuNodes.length > 1 ? { title: `${menuNodes.length.toLocaleString("en-US")} nodes` }
              : menuNode ? { title: menuNode.label }
              : menuEdge ? { title: edgeTitle(menuEdge) } : {})}
          />
        )}
        {arena.error && <Failure text={`The graph stopped: ${arena.error.message}`} />}
        {!arena.error && (
          <p className="status" id="status" role="status">
            {status}
          </p>
        )}
      </main>
      <PanelBorder width={panelWidth} onChange={setPanelWidth} />
      <aside className="inspector" aria-label="Details" style={{ "--panel-width": `${panelWidth}px` } as CSSProperties}>
        {chosen.size > 1 ? (
          <SelectionPanel
            ids={chosen}
            graph={arena.graph}
            ontology={ontology}
            nodes={source.nodes}
            canExpand={allClasses([...chosen]) ? canOpen([...chosen]) : canExpand([...chosen])}
            classes={allClasses([...chosen])}
            allPinned={[...chosen].every((id) => arena.pinned.has(id))}
            onExpand={() => void (allClasses([...chosen]) ? open(...[...chosen].filter((id) => canOpen([id]))) : expand(...chosen))}
            onPin={() => pinHere([...chosen].filter((id) => !arena.pinned.has(id)))}
            onUnpin={() => void arena.unpin([...chosen])}
            onClear={() => setSelected(null)}
            onSelect={setSelected}
          />
        ) : edge ? (
          <section className="card" aria-label="Edge">
            <GraphDetailPanel element={describedEdge(edge)} ontology={ontology} theme={theme} nameOf={nameOf} onSelectNode={(id) => void goTo(id)} />
            <QueryList queries={offered({ edge })} />
          </section>
        ) : drawnEdges.size > 1 ? (
          <section className="card" aria-label="Selection">
            <h2 className="node-name">{count(drawnEdges.size)} edges</h2>
            <div className="actions"><button type="button" className="button secondary" onClick={() => setSelected(null)}>Clear selection</button></div>
          </section>
        ) : <NodePanel
          node={selected ? source.nodes.get(selected) : undefined}
          graph={arena.graph}
          ontology={ontology}
          nodes={source.nodes}
          touching={source.touching}
          known={selected ? source.known(selected) : "all"}
          whole={selected !== null ? source.classes.get(selected) : undefined}
          canExpand={selected !== null && (source.classes.has(selected) ? canOpen([selected]) : canExpand([selected]))}
          pinned={selected !== null && arena.pinned.has(selected)}
          queries={selected !== null && source.nodes.has(selected) ? offered({ nodes: [source.nodes.get(selected)!] }) : []}
          onExpand={(id) => void (source.classes.has(id) ? open(id) : expand(id))}
          onCollapse={(id) => void collapse(id)}
          onUnpin={(id) => void arena.unpin([id])}
          onGoTo={(id) => void goTo(id)}
        />}
        <ThemeCard themes={themes} />
        {shown.size > 0 && <section className="card"><GraphLegend graph={arena.graph} ontology={ontology} editing={editing} style={{ color: "inherit" }} /></section>}
        {(source.total !== null || isForceLayout(layout)) && <details className="card">
          <summary>Settings</summary>
          <div className="settings">
            {source.total !== null && <Select label="Result" value={result} options={RESULTS.map(({ id, label }) => [id, label] as const)}
              onChange={(id) => void apply({ meta: { ...RESULTS.find((each) => each.id === id)!.meta } })} />}
            {isForceLayout(layout) && (
              <>
                <Select label="Gravity" value={gravity} options={[["strong", "Strong"], ["ordinary", "Ordinary"]]} onChange={setGravity} />
                <Select label="Ticks per frame" value={speed} options={["1", "3", "10"]} onChange={setSpeed} />
              </>
            )}
          </div>
        </details>}
      </aside>
    </div>
  );
}

/** A source behind the backend's API, once its ontology is there. */
function LiveDemo({ listed, wasm, theme }: { listed: ListedSource; wasm: ArrayBuffer; theme: ThemeMode }) {
  const [source, setSource] = useState<GraphSource | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    service!.ontology(listed.sourceId).then(
      (ontology) => { if (!gone) setSource(live(service!, listed, ontology)); },
      (thrown: unknown) => { if (!gone) setFailed(refusalOf(thrown).message); },
    );
    return () => { gone = true; };
  }, [listed]);
  if (failed) return <main className="stage"><Failure text={failed} /></main>;
  return source ? <Demo source={source} wasm={wasm} theme={theme} /> : <Skeleton />;
}

function MadeUpDemo({ size, ...rest }: { size: number; wasm: ArrayBuffer; theme: ThemeMode }) {
  const source = useMemo(() => madeUp(size), [size]);
  return <Demo source={source} {...rest} />;
}

const SIZES = [["60", "60 nodes"], ["300", "300 nodes"], ["1500", "1,500 nodes"], ["5000", "5,000 nodes"]] as const;

function App() {
  const ready = useCoreReady();
  const [wasm, setWasm] = useState<ArrayBuffer | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** A size of the made-up graph, or a source's id. */
  const [choice, setChoice] = useState<{ size: string } | { source: string }>({ size: "300" });
  /** Why the sources are not here. */
  const [unlisted, setUnlisted] = useState<RefusalInfo | null>(null);
  /** Null until they are here. */
  const [sources, setSources] = useState<ListedSource[] | null>(service ? null : []);
  const [mode, setMode] = useState(initialMode);
  useEffect(() => {
    void Promise.all([bytes, loading, fonts])
      .then(([b]) => setWasm(b))
      .catch((e: unknown) => setFailed(`The graph engine did not load: ${refusalOf(e).message}`));
  }, []);
  useEffect(() => {
    service?.sources().then(
      (found) => {
        setSources(found);
        if (found[0]) setChoice({ source: found[0].sourceId });
      },
      (thrown: unknown) => {
        // The made-up graphs need no service.
        setSources([]);
        setUnlisted(refusalOf(thrown));
      },
    );
  }, []);
  const chosen = "source" in choice ? sources?.find((each) => each.sourceId === choice.source) : undefined;
  const theme: ThemeMode = mode === "dark" ? "arangoDark" : "arango";
  const toggleMode = () => {
    const next = mode === "dark" ? "light" : "dark";
    document.documentElement.classList.toggle("dark", next === "dark");
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Not remembered, but still switched.
    }
    setMode(next);
  };
  return (
    <div className="app">
      <header className="topbar">
        <img className="logo-light" src={logo} alt="Arango" />
        <img className="logo-dark" src={logoReversed} alt="Arango" />
        <span className="rule" />
        <h1>{chosen?.displayName ?? "Account graph"}</h1>
        <span className="spacer" />
        <a className="button wide" href="./index.html">Spec explorer</a>
        <Select
          label="Graph to show"
          hideLabel
          value={"source" in choice ? `source:${choice.source}` : choice.size}
          options={[
            ...(sources ?? []).map((each) => [`source:${each.sourceId}`, each.displayName] as const),
            ...SIZES.map(([size, text]) => [size, sources?.length ? `Sample, ${text}` : text] as const),
          ]}
          onChange={(next) => setChoice(next.startsWith("source:") ? { source: next.slice("source:".length) } : { size: next })}
        />
        <IconButton label={mode === "dark" ? "Switch to light mode" : "Switch to dark mode"} onClick={toggleMode}>
          {mode === "dark" ? <Sun /> : <Moon />}
        </IconButton>
      </header>
      {unlisted && <GraphStatusBanner className="banner unlisted" refused={unlisted} theme={theme} />}
      {failed ? <main className="stage"><Failure text={failed} /></main>
        : !ready || !wasm || sources === null ? <Skeleton />
        : chosen ? <LiveDemo key={chosen.sourceId} listed={chosen} wasm={wasm} theme={theme} />
        : <MadeUpDemo key={"size" in choice ? choice.size : ""} size={"size" in choice ? Number(choice.size) : 300} wasm={wasm} theme={theme} />}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
