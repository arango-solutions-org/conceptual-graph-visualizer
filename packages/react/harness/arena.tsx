/// <reference types="vite/client" />
// The arena page: the same made-up data, browsed a neighbourhood at a time. The graph lives in
// an arena in the core and the layout runs in steps, on a worker where the page allows one.
// Expand, collapse, drag to pin, select one or several, details with their sources, a right-click
// menu, what the result leaves out, undo and redo.

import "@fontsource-variable/inter";
import "@fontsource-variable/geist-mono";

import type { ArenaEdgeDelta, ArenaNodeDelta, ContextMenuItem, GraphEdge, GraphNode, GraphView, RefusalInfo, ThemeMode } from "@cgv/core";
import wasmUrl from "@cgv/core/cgv_core.wasm?url";
import { ChevronDown, CircleMinus, CirclePlus, Copy, Info, LocateFixed, Maximize2, Minimize2, Moon, Pin, PinOff, Plus, Redo2, Scan, SquareDashedMousePointer, Sun, Trash2, Undo2 } from "lucide-react";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
  type ArenaLayout,
  type ContextRequest,
  type GraphCanvasHandle,
  type GraphMenuCommand,
  type GraphMenuContext,
} from "../src/index.js";
import "./tokens.css";
import "./arena.css";
import logoReversed from "./assets/arango-logo-reversed.svg";
import logo from "./assets/arango-logo.svg";
import { accountSpec, actions, answer, makeView, RESULTS, ontology, specs as otherSpecs } from "./data.js";
import { NodePanel, SelectionPanel } from "./NodePanel.js";

const specs = { "Accounts by risk": accountSpec, ...otherSpecs };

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

const edgeDelta = (edge: GraphEdge): ArenaEdgeDelta => ({
  id: edge.id,
  source: edge.source,
  target: edge.target,
  label: edge.label ?? ontology.properties.find((p) => p.iri === edge.property)?.label ?? "",
  ...(edge.property ? { property: edge.property } : {}),
  ...(edge.attributes ? { attributes: edge.attributes } : {}),
  ...(edge.synthetic ? { synthetic: edge.synthetic } : {}),
});

/** The full made-up graph, and what touches each node, to browse it a piece at a time. */
function indexOf(view: GraphView) {
  const nodes = new Map(view.nodes.map((node) => [node.id, node]));
  const touching = new Map<string, GraphEdge[]>();
  for (const edge of view.edges) {
    for (const end of [edge.source, edge.target]) {
      const list = touching.get(end) ?? [];
      list.push(edge);
      touching.set(end, list);
    }
  }
  return { nodes, touching, edges: new Map(view.edges.map((edge) => [edge.id, edge])) };
}

function Select<T extends string>({ label, value, options, onChange, hideLabel = false }: {
  label: string;
  value: T;
  /** Values, or values with the text to show. */
  options: ReadonlyArray<T | readonly [T, string]>;
  onChange: (value: T) => void;
  hideLabel?: boolean;
}) {
  return (
    <label>
      <span className={hideLabel ? "sr-only" : undefined}>{label}</span>
      <span className="select-box">
        <select className="select" value={value} onChange={(event) => onChange(event.target.value as T)}>
          {options.map((option) => {
            const [key, text] = typeof option === "string" ? [option, option] : option;
            return <option key={key} value={key}>{text}</option>;
          })}
        </select>
        <ChevronDown aria-hidden />
      </span>
    </label>
  );
}

function IconButton({ label, disabled = false, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="button icon" aria-label={label} title={label} disabled={disabled} onClick={onClick}>{children}</button>;
}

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

/** The settings that undo covers. How fast the layout runs and light or dark mode are not among them. */
interface Settings {
  layout: ArenaLayout;
  style: string;
  gravity: "strong" | "ordinary";
}

function Demo({ size, wasm, theme }: { size: number; wasm: ArrayBuffer; theme: ThemeMode }) {
  const [specName, setSpecName] = useState<string>(Object.keys(specs)[0]!);
  const [layout, setLayout] = useState<ArenaLayout>("barnesHut");
  const [speed, setSpeed] = useState("1");
  const [gravity, setGravity] = useState<"strong" | "ordinary">("strong");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  /** The selected node, if there is just one. */
  const selected = chosen.size === 1 ? [...chosen][0]! : null;
  const [edgeId, setEdgeId] = useState<string | null>(null);
  const setSelected = useCallback((id: string | null) => {
    setChosen(new Set(id === null ? [] : [id]));
    setEdgeId(null);
  }, []);
  const selectEdge = useCallback((id: string) => {
    setChosen(new Set());
    setEdgeId(id);
  }, []);
  // An edge is selected on its own.
  useEffect(() => {
    if (chosen.size > 0) setEdgeId(null);
  }, [chosen]);
  /** What was asked for, and what was selected before it. */
  const [menu, setMenu] = useState<(ContextRequest & { before: ReadonlySet<string> }) | null>(null);
  const [refusal, setRefusal] = useState<RefusalInfo | null>(null);

  const full = useMemo(() => makeView(size), [size]);
  const index = useMemo(() => indexOf(full), [full]);
  // New nodes arrive on rings around the node they came from, or on a circle; then the force
  // layout takes over.
  const spec = useMemo(() => (specs as typeof otherSpecs)[specName]!("circular"), [specName]);
  const arena = useGraphArena({
    wasm, ontology, spec, theme, layout, ticksPerFrame: Number(speed), strongGravity: gravity === "strong",
    view: { layout, style: specName, gravity } satisfies Settings,
    onView: (view) => {
      const back = view as Settings;
      setLayout(back.layout);
      setSpecName(back.style);
      setGravity(back.gravity);
    },
  });
  const canvas = useRef<GraphCanvasHandle>(null);

  const shown = useMemo(() => new Set(arena.graph?.view.nodes.map((node) => node.id) ?? []), [arena.graph]);

  /** Adds `ids` and every edge between them and what is already shown. */
  const add = useCallback(
    async (ids: string[], anchors: string[]) => {
      const fresh = ids.filter((id) => !shown.has(id));
      if (fresh.length === 0) return;
      const after = new Set([...shown, ...fresh]);
      const edges = new Map<string, GraphEdge>();
      for (const id of fresh) {
        for (const edge of index.touching.get(id) ?? []) {
          if (after.has(edge.source) && after.has(edge.target)) edges.set(edge.id, edge);
        }
      }
      const receipt = await arena.apply({
        upsertNodes: fresh.map((id) => nodeDelta(index.nodes.get(id)!)),
        upsertEdges: [...edges.values()].map(edgeDelta),
        anchorSeedIds: anchors,
      });
      setRefusal(receipt?.refused ?? null);
    },
    [shown, index, arena.apply],
  );

  /** The nodes one edge away from any of `ids`, on screen or not. */
  const around = useCallback(
    (ids: readonly string[]) => [...new Set(ids.flatMap((id) => (index.touching.get(id) ?? []).map((edge) => (edge.source === id ? edge.target : edge.source))))],
    [index],
  );
  const expand = useCallback((...ids: string[]) => add([...new Set([...ids, ...around(ids)])], ids), [around, add]);

  const begin = useCallback(async () => {
    const bank = full.nodes.find((node) => node.class === "Bank")!.id;
    await expand(bank);
    setSelected(bank);
  }, [full, expand]);

  /** Selects a neighbour and centres on it, adding it first if it is not on screen. */
  const goTo = async (id: string) => {
    if (!shown.has(id)) await add([id], selected ? [selected] : []);
    else canvas.current?.focusNode(id);
    setSelected(id);
  };

  // Start from the first bank and the accounts held there.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || arena.loading || arena.error || arena.graph === null) return;
    started.current = true;
    void begin();
  }, [arena.loading, arena.error, arena.graph, begin]);

  // Ctrl+Z undoes, Ctrl+Shift+Z and Ctrl+Y redo (Cmd on a Mac).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") return setSelected(null);
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) void arena.undo();
      else if ((key === "z" && event.shiftKey) || key === "y") void arena.redo();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [arena.undo, arena.redo, setSelected]);

  useEffect(() => {
    if (arena.graph && [...chosen].some((id) => !shown.has(id))) setChosen(new Set([...chosen].filter((id) => shown.has(id))));
  }, [chosen, shown, arena.graph]);

  const shownEdges = useMemo(() => new Set(arena.graph?.view.edges.map((edge) => edge.id) ?? []), [arena.graph]);
  const edge = edgeId !== null && shownEdges.has(edgeId) ? index.edges.get(edgeId) : undefined;
  const meta = arena.graph?.view.meta;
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
      edgeMiddle: (id) => {
        const [found, box] = [index.edges.get(id), document.querySelector(".canvas")?.getBoundingClientRect()];
        const [from, to] = [found && canvas.current?.nodeViewport(found.source), found && canvas.current?.nodeViewport(found.target)];
        return from && to && box ? { x: box.left + (from.x + to.x) / 2, y: box.top + (from.y + to.y) / 2 } : null;
      },
      edgeList: () => arena.graph?.view.edges.map(({ id, source, target }) => ({ id, source, target })) ?? [],
      ids: () => arena.graph?.view.nodes.map((node) => node.id) ?? [],
      edgeEnds: () => arena.graph?.view.edges.map(({ source, target }) => ({ source, target })) ?? [],
    };
  }, [arena.graph, arena.settled, arena.canUndo, arena.canRedo, arena.pinned, arena.usingWorker, arena.error, chosen, setSelected, edge, index]);

  const menuNode = menu?.target === "node" ? index.nodes.get(menu.id) : undefined;
  const menuEdge = menu?.target === "edge" ? index.edges.get(menu.id) : undefined;
  /** The menu's nodes: all that are selected, if it was opened on one of them. */
  const menuNodes = useMemo(
    () => !menuNode ? [] : chosen.has(menuNode.id) ? [...chosen].flatMap((id) => index.nodes.get(id) ?? []) : [menuNode],
    [menuNode, chosen, index],
  );
  const context = useMemo<GraphMenuContext>(
    () => menuNodes.length > 0 ? { target: "node", nodes: menuNodes }
      : menuEdge ? { target: "edge", ...(menuEdge.property ? { edgeProperty: menuEdge.property } : {}) }
      : { target: "canvas" },
    [menuNodes, menuEdge],
  );
  const menuGone = (menuNode && !shown.has(menuNode.id)) || (menuEdge && !(shown.has(menuEdge.source) && shown.has(menuEdge.target)));
  useEffect(() => {
    if (menuGone) setMenu(null);
  }, [menuGone]);

  if (arena.loading) return <Skeleton />;
  const remaining = full.nodes.length - shown.size;
  const addAll = () => void add(full.nodes.map((node) => node.id), []);
  const copy = (id: string): GraphMenuCommand => ({ id: "copy", label: "Copy ID", icon: <Copy size={16} />, run: () => void navigator.clipboard?.writeText(id).catch(() => {}) });
  const nameOf = (id: string) => index.nodes.get(id)?.label ?? id;
  const pinHere = (ids: readonly string[]) => {
    const at = canvas.current?.positions();
    if (at) void arena.pinAll(Object.fromEntries(ids.flatMap((id) => { const place = at.get(id); return place ? [[id, place]] : []; })));
  };
  const canExpand = (ids: readonly string[]) => around(ids).some((id) => !shown.has(id));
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
        { id: "expand", label: "Expand", icon: <Maximize2 size={16} />, disabled: !canExpand(ids), disabledReason: "All neighbors are shown", run: () => void expand(...ids) },
        loose.length > 0
          ? { id: "pin", label: "Pin", icon: <Pin size={16} />, run: () => pinHere(loose) }
          : { id: "unpin", label: "Unpin", icon: <PinOff size={16} />, run: () => void arena.unpin(ids) },
        { id: "deselect", label: "Remove from selection", icon: <CircleMinus size={16} />, run: () => toggle(menuNode.id) },
        { id: "remove", label: "Remove from view", icon: <Trash2 size={16} />, run: () => void arena.apply({ removeNodeIds: ids }) },
      ];
    }
    if (menuNode) {
      const { id } = menuNode;
      const near = around([id]).filter((other) => other !== id && shown.has(other)).length;
      const pinned = arena.pinned.has(id);
      const before = menu?.before ?? chosen;
      return [
        ...(before.size > 0 && !before.has(id) ? [{ id: "select", label: "Add to selection", icon: <CirclePlus size={16} />, run: () => setChosen(new Set([...before, id])) }] : []),
        { id: "expand", label: "Expand", icon: <Maximize2 size={16} />, disabled: !canExpand([id]), disabledReason: "All neighbors are shown", run: () => void expand(id) },
        { id: "collapse", label: "Collapse", icon: <Minimize2 size={16} />, disabled: near === 0, disabledReason: "No neighbors are shown", run: () => void arena.collapse(id) },
        pinned
          ? { id: "unpin", label: "Unpin", icon: <PinOff size={16} />, run: () => void arena.unpin([id]) }
          : { id: "pin", label: "Pin", icon: <Pin size={16} />, run: () => pinHere([id]) },
        { id: "center", label: "Center", icon: <LocateFixed size={16} />, run: () => canvas.current?.focusNode(id) },
        copy(id),
        { id: "remove", label: "Remove from view", icon: <Trash2 size={16} />, run: () => void arena.apply({ removeNodeIds: [id] }) },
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
      ...(shown.size > 0 ? [{ id: "select", label: "Select all", icon: <SquareDashedMousePointer size={16} />, run: () => setChosen(shown) }] : []),
      ...(arena.pinned.size > 0 ? [{ id: "unpin", label: "Unpin all", icon: <PinOff size={16} />, run: () => void arena.unpin([...arena.pinned]) }] : []),
      ...(remaining > 0 ? [{ id: "all", label: `Add all ${full.nodes.length.toLocaleString("en-US")}`, icon: <Plus size={16} />, run: addAll }] : []),
    ];
  };
  /** Where a relationship leads from the menu's nodes. */
  const along = (property: string | undefined) =>
    menuNodes.flatMap(({ id }) => (index.touching.get(id) ?? []).filter((edge) => edge.source === id && edge.property === property).map((edge) => edge.target));
  const refine = (item: ContextMenuItem): ContextMenuItem | null => {
    if (item.kind !== "expand" || item.disabled) return item;
    const ends = along(item.propertyIri);
    if (ends.length === 0) return null;
    return ends.every((id) => shown.has(id)) ? { ...item, disabled: true, disabledReason: "Already shown" } : item;
  };
  const choose = (item: ContextMenuItem) => {
    if (menu === null || menu.target === "canvas") return;
    const from = menuEdge ? [menuEdge.target] : menuNodes.map((node) => node.id);
    const found = item.kind === "expand" ? along(item.propertyIri)
      : (menuEdge ? [menuEdge.id] : from).flatMap((id) => answer(item.id, id, full.edges));
    void add([...new Set(found)], from);
  };
  const empty = started.current && arena.graph !== null && shown.size === 0;
  return (
    <div className="workspace">
      <main className="stage">
        <div className="toolbar" role="toolbar" aria-label="Graph">
          <IconButton label="Undo" disabled={!arena.canUndo} onClick={() => void arena.undo()}><Undo2 /></IconButton>
          <IconButton label="Redo" disabled={!arena.canRedo} onClick={() => void arena.redo()}><Redo2 /></IconButton>
          <span className="rule" />
          <IconButton label="Fit to screen" onClick={() => canvas.current?.fitAll()}><Scan /></IconButton>
          <Select label="Layout" hideLabel value={layout} options={LAYOUTS} onChange={(next) => { setLayout(next); canvas.current?.fitAll(); }} />
          {remaining > 0 && (
            <button type="button" className="button" onClick={addAll}><Plus />Add all {full.nodes.length.toLocaleString("en-US")}</button>
          )}
        </div>
        <GraphStatusBanner className="banner" meta={meta ?? null} refused={refusal} theme={theme} />
        <div className="canvas">
          <GraphCanvas
            ref={canvas}
            graph={arena.graph}
            incremental
            nodeScale="graph"
            positions={arena.positions}
            selected={chosen}
            pinned={arena.pinned}
            emptyMessage=""
            onSelect={(id, { add: more }) => (more ? toggle(id) : setSelected(id))}
            onSelectBox={(ids) => setChosen(new Set([...chosen, ...ids]))}
            onClearSelection={() => setSelected(null)}
            selectedEdge={edge?.id ?? null}
            onSelectEdge={selectEdge}
            onNodeDrop={arena.pin}
            onContextMenu={(request) => {
              if (request.target === "node" && !chosen.has(request.id)) setSelected(request.id);
              setMenu({ ...request, before: chosen });
            }}
          />
        </div>
        {menu && !menuGone && (
          <GraphContextMenu
            at={menu}
            context={context}
            ontology={ontology}
            actions={actions}
            commands={commandsFor()}
            refine={refine}
            onChoose={choose}
            onClose={() => setMenu(null)}
            theme={theme}
            {...(menuNodes.length > 1 ? { title: `${menuNodes.length.toLocaleString("en-US")} nodes` }
              : menuNode ? { title: menuNode.label }
              : menuEdge ? { title: `${nameOf(menuEdge.source)} ${edgeDelta(menuEdge).label?.toLowerCase() || "linked to"} ${nameOf(menuEdge.target)}` } : {})}
          />
        )}
        {arena.error ? <Failure text={`The graph stopped: ${arena.error.message}`} /> : empty && (
          <div className="message">
            <p>No nodes shown.</p>
            <button type="button" className="button secondary" onClick={() => void begin()}><Plus />Add first bank</button>
          </div>
        )}
        {!arena.error && (
          <p className="status" id="status" role="status">
            {`${shown.size.toLocaleString("en-US")} of ${full.nodes.length.toLocaleString("en-US")} nodes, ${(arena.graph?.view.edges.length ?? 0).toLocaleString("en-US")} edges${arena.settled ? "" : ", arranging"}`}
          </p>
        )}
      </main>
      <aside className="inspector" aria-label="Details">
        {chosen.size > 1 ? (
          <SelectionPanel
            ids={chosen}
            graph={arena.graph}
            ontology={ontology}
            nodes={index.nodes}
            canExpand={canExpand([...chosen])}
            allPinned={[...chosen].every((id) => arena.pinned.has(id))}
            onExpand={() => void expand(...chosen)}
            onPin={() => pinHere([...chosen].filter((id) => !arena.pinned.has(id)))}
            onUnpin={() => void arena.unpin([...chosen])}
            onClear={() => setSelected(null)}
            onSelect={setSelected}
          />
        ) : edge ? (
          <section className="card" aria-label="Edge">
            <GraphDetailPanel element={edge} ontology={ontology} theme={theme} nameOf={nameOf} onSelectNode={(id) => void goTo(id)} />
          </section>
        ) : <NodePanel
          node={selected ? index.nodes.get(selected) : undefined}
          graph={arena.graph}
          ontology={ontology}
          nodes={index.nodes}
          touching={index.touching}
          pinned={selected !== null && arena.pinned.has(selected)}
          onExpand={(id) => void expand(id)}
          onCollapse={(id) => void arena.collapse(id)}
          onUnpin={(id) => void arena.unpin([id])}
          onGoTo={(id) => void goTo(id)}
        />}
        {shown.size > 0 && <section className="card"><GraphLegend graph={arena.graph} ontology={ontology} style={{ color: "inherit" }} /></section>}
        <details className="card">
          <summary>Settings</summary>
          <div className="settings">
            <Select label="Style" value={specName} options={Object.keys(specs)} onChange={setSpecName} />
            <Select label="Result" value={result} options={RESULTS.map(({ id, label }) => [id, label] as const)}
              onChange={(id) => void arena.apply({ meta: { ...RESULTS.find((each) => each.id === id)!.meta } })}  />
            {isForceLayout(layout) && (
              <>
                <Select label="Gravity" value={gravity} options={[["strong", "Strong"], ["ordinary", "Ordinary"]]} onChange={setGravity} />
                <Select label="Ticks per frame" value={speed} options={["1", "3", "10"]} onChange={setSpeed} />
              </>
            )}
          </div>
        </details>
      </aside>
    </div>
  );
}

const SIZES = [["60", "60 nodes"], ["300", "300 nodes"], ["1500", "1,500 nodes"], ["5000", "5,000 nodes"]] as const;

function App() {
  const ready = useCoreReady();
  const [wasm, setWasm] = useState<ArrayBuffer | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [size, setSize] = useState<(typeof SIZES)[number][0]>("300");
  const [mode, setMode] = useState(initialMode);
  useEffect(() => {
    void Promise.all([bytes, loading, fonts])
      .then(([b]) => setWasm(b))
      .catch((e: unknown) => setFailed(String(e instanceof Error ? e.message : e)));
  }, []);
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
        <h1>Account graph</h1>
        <span className="spacer" />
        <a className="button wide" href="./index.html">Spec explorer</a>
        <Select label="Graph size" hideLabel value={size} options={SIZES} onChange={setSize} />
        <IconButton label={mode === "dark" ? "Switch to light mode" : "Switch to dark mode"} onClick={toggleMode}>
          {mode === "dark" ? <Sun /> : <Moon />}
        </IconButton>
      </header>
      {failed ? <main className="stage"><Failure text={`The graph engine did not load: ${failed}`} /></main>
        : !ready || !wasm ? <Skeleton />
        : <Demo key={size} size={Number(size)} wasm={wasm} theme={mode === "dark" ? "arangoDark" : "arango"} />}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
