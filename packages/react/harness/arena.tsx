/// <reference types="vite/client" />
// The arena page: the same made-up data, browsed a neighbourhood at a time. The graph lives in
// an arena in the core and the layout runs in steps, on a worker where the page allows one.
// Expand, collapse, drag to pin, undo and redo.

import type { ArenaEdgeDelta, ArenaNodeDelta, GraphEdge, GraphNode, GraphView, ThemeMode } from "@cgv/core";
import wasmUrl from "@cgv/core/cgv_core.wasm?url";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  GraphCanvas,
  GraphLegend,
  loadCore,
  useCoreReady,
  useGraphArena,
  type ArenaLayout,
  type GraphCanvasHandle,
} from "../src/index.js";
import { makeView, ontology, specs } from "./data.js";
import { Choice, PAGE } from "./ui.js";

// One fetch: the bytes load the core on this thread and start the worker.
const bytes = fetch(wasmUrl).then((response) => response.arrayBuffer());
const loading = loadCore(bytes.then((b) => b.slice(0)));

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
      ids: () => string[];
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
  ...(edge.label ? { label: edge.label } : {}),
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
  return { nodes, touching };
}

function Demo({ size, wasm }: { size: number; wasm: ArrayBuffer | null }) {
  const [specName, setSpecName] = useState(Object.keys(specs)[1]!);
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [layout, setLayout] = useState<ArenaLayout>("barnesHut");
  const [speed, setSpeed] = useState("1");
  const [gravity, setGravity] = useState<"strong" | "ordinary">("strong");
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const full = useMemo(() => makeView(size), [size]);
  const index = useMemo(() => indexOf(full), [full]);
  // New nodes arrive on rings around the node they came from, or on a circle; then the force
  // layout takes over.
  const spec = useMemo(() => specs[specName]!("circular"), [specName]);
  const arena = useGraphArena({ wasm, ontology, spec, theme, layout, ticksPerFrame: Number(speed), strongGravity: gravity === "strong" });
  const canvas = useRef<GraphCanvasHandle>(null);

  const shown = useMemo(() => new Set(arena.graph?.view.nodes.map((node) => node.id) ?? []), [arena.graph]);

  /** Adds `ids` and every edge between them and what is already shown. */
  const add = useCallback(
    async (ids: string[], anchors: string[]) => {
      const fresh = ids.filter((id) => !shown.has(id));
      if (fresh.length === 0) {
        setNote("Nothing more to show there.");
        return;
      }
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
      setNote(receipt?.refused ? receipt.refused.message : `Added ${fresh.length} node${fresh.length === 1 ? "" : "s"}.`);
    },
    [shown, index, arena.apply],
  );

  const expand = useCallback(
    (id: string) => {
      const around = (index.touching.get(id) ?? []).map((edge) => (edge.source === id ? edge.target : edge.source));
      return add([id, ...around], [id]);
    },
    [index, add],
  );

  // Start from the first bank and the accounts held there.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || arena.loading || arena.error || arena.graph === null) return;
    started.current = true;
    void expand(full.nodes.find((node) => node.class === "Bank")!.id);
  }, [arena.loading, arena.error, arena.graph, expand, full]);

  // Ctrl+Z undoes, Ctrl+Shift+Z and Ctrl+Y redo (Cmd on a Mac).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) void arena.undo();
      else if ((key === "z" && event.shiftKey) || key === "y") void arena.redo();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [arena.undo, arena.redo]);

  useEffect(() => {
    if (selected && !shown.has(selected)) setSelected(null);
  }, [selected, shown]);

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
        const box = document.querySelector("main")?.getBoundingClientRect();
        return at && box ? { x: box.left + at.x, y: box.top + at.y } : null;
      },
      select: setSelected,
      ids: () => arena.graph?.view.nodes.map((node) => node.id) ?? [],
    };
  }, [arena.graph, arena.settled, arena.canUndo, arena.canRedo, arena.pinned, arena.usingWorker, arena.error]);

  const page = PAGE[theme];
  const about = (id: string | null) => (id ? index.nodes.get(id) : undefined);
  const info = about(hovered) ?? about(selected);
  const remaining = full.nodes.length - shown.size;
  return (
    <div style={{ display: "flex", height: "100vh", font: "14px Inter, system-ui, sans-serif", background: page.background, color: page.text }}>
      <aside style={{ width: 300, flex: "none", padding: 12, overflow: "auto", background: page.panel, borderRight: `1px solid ${page.border}` }}>
        <h1 style={{ fontSize: "1.1em", margin: "0 0 4px" }}>Live arena</h1>
        <p style={{ fontSize: "0.8em", margin: "0 0 8px", opacity: 0.75 }}>
          Click a node to select it, then expand or collapse it. Drag a node to pin it. Ctrl+Z undoes. <a href="./index.html" style={{ color: "inherit" }}>Spec explorer</a>
        </p>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button type="button" disabled={!selected} onClick={() => selected && void expand(selected)}>Expand</button>
          <button type="button" disabled={!selected} onClick={() => selected && void arena.collapse(selected)}>Collapse</button>
          <button type="button" disabled={!selected || !arena.pinned.has(selected)} onClick={() => selected && void arena.unpin([selected])}>Unpin</button>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
          <button type="button" disabled={!arena.canUndo} onClick={() => void arena.undo()}>Undo</button>
          <button type="button" disabled={!arena.canRedo} onClick={() => void arena.redo()}>Redo</button>
          <button type="button" disabled={remaining === 0} onClick={() => void add(full.nodes.map((node) => node.id), [])}>Add the rest ({remaining})</button>
          <button type="button" onClick={() => canvas.current?.fitAll()}>Fit</button>
        </div>
        <Choice label="Layout" value={layout} options={["barnesHut", "linLog"] as const} onChange={setLayout} />
        <Choice label="Gravity" value={gravity} options={["strong", "ordinary"] as const} onChange={setGravity} />
        <Choice label="Ticks per frame" value={speed} options={["1", "3", "10"] as const} onChange={setSpeed} />
        <Choice label="Spec" value={specName} options={Object.keys(specs)} onChange={setSpecName} />
        <Choice label="Theme" value={theme} options={["dark", "light"] as const} onChange={setTheme} />
        <p id="status" style={{ fontSize: "0.85em" }}>
          {arena.error ? `Error: ${arena.error.message}` : arena.loading ? "Opening the arena…" :
            `${shown.size} of ${full.nodes.length} nodes, ${arena.graph?.view.edges.length ?? 0} edges · ` +
            `${arena.settled ? "at rest" : "laying out…"} · ${arena.pinned.size} pinned · ` +
            `${arena.usingWorker ? "on a worker" : "on this thread"}`}
        </p>
        {note && <p style={{ fontSize: "0.8em", opacity: 0.75 }}>{note}</p>}
        <GraphLegend graph={arena.graph} ontology={ontology} />
        {info && (
          <pre style={{ fontSize: "0.8em", whiteSpace: "pre-wrap", wordBreak: "break-all", borderTop: `1px solid ${page.border}`, paddingTop: 8 }}>
            {JSON.stringify({ id: info.id, class: info.class ?? null, pinned: arena.pinned.has(info.id), ...info.attributes }, null, 1)}
          </pre>
        )}
      </aside>
      <main style={{ flex: 1, minWidth: 0 }}>
        <GraphCanvas
          ref={canvas}
          graph={arena.graph}
          incremental
          positions={arena.positions}
          selected={selected}
          emptyMessage="Opening…"
          onSelect={setSelected}
          onClearSelection={() => setSelected(null)}
          onHover={setHovered}
          onNodeDrop={(id, at) => void arena.pin(id, at)}
        />
      </main>
    </div>
  );
}

function App() {
  const ready = useCoreReady();
  const [wasm, setWasm] = useState<ArrayBuffer | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [size, setSize] = useState("300");
  useEffect(() => {
    void Promise.all([bytes, loading])
      .then(([b]) => setWasm(b))
      .catch((e: unknown) => setFailed(String(e instanceof Error ? e.message : e)));
  }, []);
  if (failed) return <p id="status">Core failed to load: {failed}</p>;
  if (!ready || !wasm) return <p id="status">Loading the core…</p>;
  return (
    <>
      <div style={{ position: "fixed", right: 12, top: 8, zIndex: 1, width: 160, font: "13px Inter, system-ui, sans-serif", color: "#94a3b8" }}>
        <Choice label="Graph size (starts over)" value={size} options={["60", "300", "1500", "5000"] as const} onChange={setSize} />
      </div>
      <Demo key={size} size={Number(size)} wasm={wasm} />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
