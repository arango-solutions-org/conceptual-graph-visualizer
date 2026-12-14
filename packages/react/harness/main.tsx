/// <reference types="vite/client" />
// The dev harness: one page that draws a generated graph through the canvas, with switches
// for the things worth watching: the spec, the theme, the layout and the size.

import { validateSpec, type ThemeMode } from "@cgv/core";
import wasmUrl from "@cgv/core/cgv_core.wasm?url";
import { StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { GraphCanvas, GraphLegend, loadCore, useConceptualGraph, useCoreReady, type GraphCanvasHandle } from "../src/index.js";
import { makeView, ontology, specs, type LayoutName } from "./data.js";

const loading = loadCore(fetch(wasmUrl));

declare global {
  interface Window {
    /** For the browser check (harness/check.mjs). */
    __cgv?: { positions: () => Array<[string, number, number]>; nodes: number; error: string | null; theme: string | null };
  }
}

const PAGE: Record<ThemeMode, { background: string; panel: string; text: string; border: string }> = {
  dark: { background: "#0f172a", panel: "#111c33", text: "#e2e8f0", border: "#334155" },
  light: { background: "#f8fafc", panel: "#ffffff", text: "#1e293b", border: "#cbd5e1" },
};

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void }) {
  return (
    <label style={{ display: "block", margin: "8px 0" }}>
      <div style={{ fontSize: "0.85em", opacity: 0.7 }}>{label}</div>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)} style={{ width: "100%" }}>
        {options.map((o) => <option key={o}>{o}</option>)}
      </select>
    </label>
  );
}

function App() {
  const ready = useCoreReady();
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => void loading.catch((e: unknown) => setLoadError(String(e instanceof Error ? e.message : e))), []);

  const [size, setSize] = useState("60");
  const [specName, setSpecName] = useState(Object.keys(specs)[1]!);
  const [layout, setLayout] = useState<LayoutName>("forceAtlas2");
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);

  const view = useMemo(() => makeView(Number(size)), [size]);
  const spec = useMemo(() => specs[specName]!(layout), [specName, layout]);
  const { graph, loading: opening, error } = useConceptualGraph({ view, ontology, spec, theme });
  const verdict = useMemo(() => (ready ? validateSpec(spec, ontology) : null), [ready, spec]);
  const canvas = useRef<GraphCanvasHandle>(null);

  useEffect(() => setSelected(null), [view]);
  useEffect(() => {
    window.__cgv = {
      positions: () => [...(canvas.current?.positions() ?? [])].map(([id, at]) => [id, at.x, at.y]),
      nodes: graph?.order.nodeOrder.length ?? 0,
      error: loadError ?? error?.message ?? null,
      theme: graph?.columns.theme ?? null,
    };
  }, [graph, error, loadError]);

  const page = PAGE[theme];
  const about = (id: string | null) => (id ? view.nodes.find((n) => n.id === id) : undefined);
  const shown = about(hovered) ?? about(selected);
  return (
    <div style={{ display: "flex", height: "100vh", font: "14px Inter, system-ui, sans-serif", background: page.background, color: page.text }}>
      <aside style={{ width: 280, flex: "none", padding: 12, overflow: "auto", background: page.panel, borderRight: `1px solid ${page.border}` }}>
        <h1 style={{ fontSize: "1.1em", margin: "0 0 8px" }}>@cgv/react harness</h1>
        <Choice label="Spec" value={specName} options={Object.keys(specs)} onChange={setSpecName} />
        <Choice label="Theme" value={theme} options={["dark", "light"] as const} onChange={setTheme} />
        <Choice label="Layout (the only switch that moves nodes)" value={layout} options={["forceAtlas2", "circular", "grid"] as const} onChange={setLayout} />
        <Choice label="Nodes (about)" value={size} options={["12", "60", "300", "1500", "5000"] as const} onChange={setSize} />
        <button type="button" onClick={() => canvas.current?.fitAll()}>Fit</button>{" "}
        <button type="button" disabled={!selected} onClick={() => selected && canvas.current?.focusNode(selected)}>Focus selected</button>
        <p id="status" style={{ fontSize: "0.85em" }}>
          {loadError ? `Core failed to load: ${loadError}` : !ready ? "Loading the core…" : opening ? "Opening the graph…" : error ? `Error: ${error.message}` :
            `${graph?.order.nodeOrder.length} nodes, ${graph?.order.edgeOrder.length} edges` +
            (graph?.order.droppedEdges ? `, ${graph.order.droppedEdges} edges dropped` : "") +
            (verdict ? ` · spec ${verdict.valid ? "valid" : `invalid (${verdict.errors.length})`}` +
              (verdict.warnings.length ? `, ${verdict.warnings.length} warning${verdict.warnings.length === 1 ? "" : "s"}` : "") : "")}
        </p>
        {verdict && [...verdict.errors, ...verdict.warnings].slice(0, 4).map((d) => (
          <p key={d.path + d.code} style={{ fontSize: "0.8em", opacity: 0.75, margin: "4px 0" }}><code>{d.code}</code> {d.message}</p>
        ))}
        <GraphLegend graph={graph} ontology={ontology} />
        {shown && (
          <pre style={{ fontSize: "0.8em", whiteSpace: "pre-wrap", wordBreak: "break-all", borderTop: `1px solid ${page.border}`, paddingTop: 8 }}>
            {JSON.stringify({ id: shown.id, class: shown.class ?? null, ...shown.attributes, ...(shown.attributeState ? { state: shown.attributeState } : {}) }, null, 1)}
          </pre>
        )}
      </aside>
      <main style={{ flex: 1, minWidth: 0 }}>
        <GraphCanvas ref={canvas} graph={graph} selected={selected} onSelect={setSelected} onClearSelection={() => setSelected(null)} onHover={setHovered} />
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
