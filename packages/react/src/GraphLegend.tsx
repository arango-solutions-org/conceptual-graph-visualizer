// The legend beside the canvas: each class on screen with its colour and shape, then the
// unknown and unclassed counts so grey is always explained, then the relationships and the
// rules that changed something.

import type { LineStyle, NodeShape, OntologyModel, ThemeMode } from "@cgv/core";
import type { CSSProperties, ReactNode } from "react";

import type { ResolvedGraph } from "./graph.js";
import { CHROME } from "./chrome.js";
import { countText, legendRows } from "./legend.js";

export interface GraphLegendProps {
  /** From `useConceptualGraph`. Null renders nothing. */
  graph: ResolvedGraph | null;
  /** Gives classes and properties their labels; without it their IRIs are shown. */
  ontology?: OntologyModel | null;
  className?: string;
  style?: CSSProperties;
}

const SHAPE_PATHS: Record<NodeShape, string> = {
  circle: "M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13Z",
  square: "M2.5 2.5h11v11h-11Z",
  diamond: "M8 1l7 7l-7 7l-7-7Z",
  hexagon: "M4.5 2h7l3.5 6l-3.5 6h-7l-3.5-6Z",
  triangle: "M8 1.5l6.9 12h-13.8Z",
};

function ShapeSwatch({ shape, color, borderColor, opacity }: { shape: NodeShape; color: string; borderColor: string; opacity: number }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden style={{ flex: "none" }}>
      <path d={SHAPE_PATHS[shape] ?? SHAPE_PATHS.circle} fill={color} stroke={borderColor} strokeWidth="1.5" opacity={opacity} />
    </svg>
  );
}

const DASHES: Record<LineStyle, string | undefined> = { solid: undefined, dashed: "5 3", dotted: "1.5 3" };

function LineSwatch({ color, width, lineStyle, opacity }: { color: string; width: number; lineStyle: LineStyle; opacity: number }) {
  return (
    <svg width="24" height="16" viewBox="0 0 24 16" aria-hidden style={{ flex: "none" }}>
      <line x1="1" y1="8" x2="23" y2="8" stroke={color} strokeWidth={Math.min(Math.max(width, 1), 6)}
        strokeDasharray={DASHES[lineStyle]} strokeLinecap="round" opacity={opacity} />
    </svg>
  );
}

function Row({ swatch, title, children }: { swatch: ReactNode; title?: string; children: ReactNode }) {
  return (
    <li title={title} style={{ display: "flex", alignItems: "center", gap: 6, padding: "1px 0" }}>
      {swatch}
      <span>{children}</span>
    </li>
  );
}

function Section({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section>
      <h4 style={{ margin: "8px 0 2px", fontSize: "0.85em", fontWeight: 600, opacity: 0.7 }}>{heading}</h4>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>{children}</ul>
    </section>
  );
}

export function GraphLegend({ graph, ontology = null, className, style }: GraphLegendProps) {
  if (!graph) return null;
  const rows = legendRows(graph.columns.legend, ontology);
  const theme: ThemeMode = graph.columns.theme;
  const grey = (entry: { color: string }) => (
    <ShapeSwatch shape="circle" color={entry.color} borderColor={entry.color} opacity={1} />
  );
  return (
    <div className={className} style={{ color: CHROME[theme].label, ...style }} aria-label="Graph legend">
      {(rows.classes.length > 0 || rows.unknownClass || rows.noClass) && (
        <Section heading="Classes">
          {rows.classes.map((c) => (
            <Row key={c.iri} title={c.iri}
              swatch={<ShapeSwatch shape={c.shape} color={c.color} borderColor={c.borderColor} opacity={c.opacity} />}>
              {c.label} · {countText(c)}
              {c.proposed && <em> · proposed, {Math.round(c.confidence * 100)}%</em>}
            </Row>
          ))}
          {rows.unknownClass && (
            <Row title={rows.unknownClass.classes.join("\n")} swatch={grey(rows.unknownClass)}>
              Unknown class · {countText(rows.unknownClass)}
            </Row>
          )}
          {rows.noClass && <Row swatch={grey(rows.noClass)}>No class · {countText(rows.noClass)}</Row>}
        </Section>
      )}
      {rows.relationships.length > 0 && (
        <Section heading="Relationships">
          {rows.relationships.map((r) => (
            <Row key={r.property ?? ""} title={r.property ?? undefined}
              swatch={<LineSwatch color={r.color} width={r.width} lineStyle={r.lineStyle} opacity={r.opacity} />}>
              {r.label} · {countText(r)}
            </Row>
          ))}
        </Section>
      )}
      {rows.rules.length > 0 && (
        <Section heading="Rules applied">
          {rows.rules.map((r) => (
            <Row key={`${r.scope}:${r.id}`} title={r.id}
              swatch={
                r.scope === "edge"
                  ? <LineSwatch color={r.color ?? "currentColor"} width={2} lineStyle="solid" opacity={r.color ? 1 : 0.4} />
                  : <ShapeSwatch shape="circle" color={r.color ?? "transparent"} borderColor={r.color ?? "currentColor"} opacity={1} />
              }>
              {r.label} · {r.count}
            </Row>
          ))}
        </Section>
      )}
    </div>
  );
}
