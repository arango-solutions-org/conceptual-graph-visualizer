// What is known about one node or edge, and where it came from. Read only: anything to do with
// the element is the host's, passed as `children`.

import { describeEdge, describeNode, type Citation, type GraphEdge, type GraphNode, type NodeShape, type OntologyModel, type PropertyDetail, type ThemeMode } from "@cgv/core";
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";

import { CHROME, type Chrome } from "./chrome.js";
import { useCoreReady } from "./core.js";
import { ShapeSwatch } from "./GraphLegend.js";
import type { ResolvedGraph } from "./graph.js";

export interface GraphDetailPanelProps {
  /** The node or edge as the host holds it, with its attributes and provenance. */
  element: GraphNode | GraphEdge;
  ontology: OntologyModel;
  /** Shows the node's shape and colour beside its class. */
  graph?: ResolvedGraph | null;
  /** The name of the node at either end of an edge; without it, its id. */
  nameOf?: (nodeId: string) => string;
  /** Makes the ends of an edge buttons that call this. */
  onSelectNode?: (nodeId: string) => void;
  /** Shown beside the class, such as whether the node is pinned. */
  badge?: ReactNode;
  /** Shown under the name: the host's own buttons. */
  children?: ReactNode;
  theme?: ThemeMode;
  className?: string;
  style?: CSSProperties;
}

const MONO = '"Geist Mono Variable", "Geist Mono", ui-monospace, monospace';
const SMALL: CSSProperties = { fontSize: 13, lineHeight: "18px" };
const PLAIN_BUTTON: CSSProperties = { border: 0, borderRadius: 4, background: "transparent", color: "inherit", font: "inherit", cursor: "pointer" };

function valueText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return JSON.stringify(value) ?? "";
}

/** The three states read differently: a value, one known to be empty, and one not fetched. */
function propertyText({ state, value }: PropertyDetail): { text: string; absent: boolean } {
  if (state === "partial") return value === undefined ? { text: "Not loaded", absent: true } : { text: `${valueText(value)} (incomplete)`, absent: false };
  return state === "null" || value === undefined ? { text: "Not set", absent: true } : { text: valueText(value), absent: false };
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const says = copied ? "Copied" : label;
  return (
    <button
      type="button"
      aria-label={says}
      title={says}
      onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {})}
      style={{ ...PLAIN_BUTTON, display: "flex", flex: "none", padding: 8 }}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d={copied ? "M3 8.5l3.5 3.5l6.5-8" : "M6 5.5h7.5v8.5h-7.5ZM10.5 5.5v-3.5h-8v8.5h3.5"} />
      </svg>
    </button>
  );
}

function Query({ name, text, colors }: { name: string; text: string; colors: Chrome }) {
  return (
    <details style={{ marginTop: 4 }}>
      <summary style={{ ...SMALL, cursor: "pointer" }}>{name}</summary>
      <div style={{ display: "flex", alignItems: "flex-start", marginTop: 4, border: `1px solid ${colors.line}`, borderRadius: 8, background: colors.background, color: colors.label }}>
        <pre tabIndex={0} style={{ ...SMALL, flex: 1, minWidth: 0, maxHeight: 240, margin: 0, padding: 8, overflow: "auto", fontFamily: MONO, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text}</pre>
        <CopyButton text={text} label={`Copy ${name}`} />
      </div>
    </details>
  );
}

function Source({ citation, colors }: { citation: Citation; colors: Chrome }) {
  if (citation.withheld) return <li style={{ padding: "8px 0", borderTop: `1px solid ${colors.line}`, color: colors.quiet }}>Withheld by policy</li>;
  const { sourceId, kind, sourceObjects, rowCount, asOf, copyOf, nativeQuery, nativeLanguage, sparql } = citation;
  const about = [
    ...(sourceObjects ?? []),
    ...(rowCount === undefined ? [] : [`${rowCount.toLocaleString("en-US")} ${rowCount === 1 ? "row" : "rows"}`]),
    ...(asOf ? [`as of ${asOf}`] : []),
    ...(copyOf ? [`copy of ${copyOf}`] : []),
  ].join(", ");
  return (
    <li style={{ padding: "8px 0", borderTop: `1px solid ${colors.line}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
        <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{sourceId ?? "Unnamed source"}</span>
        {kind && <span style={{ ...SMALL, color: colors.quiet }}>{kind}</span>}
      </div>
      {about && <div style={{ ...SMALL, color: colors.quiet, overflowWrap: "anywhere" }}>{about}</div>}
      {nativeQuery && <Query name={nativeLanguage ?? "Native query"} text={nativeQuery} colors={colors} />}
      {sparql && <Query name="SPARQL" text={sparql} colors={colors} />}
    </li>
  );
}

/** How the canvas draws a node, or null if it does not. */
function swatchOf(graph: ResolvedGraph | null | undefined, id: string): ReactNode {
  const row = graph?.order.nodeOrder.findIndex((input) => graph.view.nodes[input]!.id === id) ?? -1;
  if (!graph || row < 0) return null;
  const { strings, nodes } = graph.columns;
  return <ShapeSwatch shape={strings[nodes.shape[row]!] as NodeShape} color={strings[nodes.color[row]!]!} borderColor={strings[nodes.borderColor[row]!]!} icon={strings[nodes.icon[row]!] ?? null} opacity={1} />;
}

const HEADING: CSSProperties = { ...SMALL, margin: "16px 0 4px", fontWeight: 500 };

export function GraphDetailPanel({
  element, ontology, graph, nameOf = (id) => id, onSelectNode, badge, children, theme = graph?.columns.theme ?? "light", className, style,
}: GraphDetailPanelProps) {
  const ready = useCoreReady();
  const detail = useMemo(() => {
    if (!ready) return null;
    try {
      return "source" in element && "target" in element ? describeEdge(element, ontology) : describeNode(element, ontology);
    } catch (thrown) {
      // The canvas draws elements whose details are not as their types say; selecting one must not
      // take the page down.
      console.error("@cgv/react: the details of an element could not be read", thrown);
      return "unread";
    }
  }, [ready, element, ontology]);
  const swatch = useMemo(() => swatchOf(graph, element.id), [graph, element.id]);
  if (!detail) return null;
  const colors = CHROME[theme];
  if (detail === "unread") {
    return (
      <div className={className} role="alert" style={{ color: colors.status.error.text, fontSize: 14, lineHeight: "20px", ...style }}>
        The details of this element could not be read
      </div>
    );
  }
  const { properties, citations, unreadCitations } = detail;
  const row: CSSProperties = { display: "flex", justifyContent: "space-between", gap: 16, padding: "6px 0", borderTop: `1px solid ${colors.line}` };
  const term: CSSProperties = { flex: "none", maxWidth: "50%", color: colors.quiet, overflowWrap: "anywhere" };
  const value: CSSProperties = { margin: 0, minWidth: 0, textAlign: "right", overflowWrap: "anywhere", fontVariantNumeric: "tabular-nums" };
  const end = (id: string) => (onSelectNode
    ? <button type="button" onClick={() => onSelectNode(id)} style={{ ...PLAIN_BUTTON, padding: 0, textAlign: "right", textDecoration: "underline" }}>{nameOf(id)}</button>
    : nameOf(id));
  const kind = detail.kind === "edge"
    ? (detail.synthetic ? "Relationship (synthetic)" : "Relationship")
    : detail.classes.map(({ label, known }) => (known ? label : `${label} (unknown class)`)).join(", ") || "No class";
  return (
    // A new element starts with its queries closed.
    <div key={`${detail.kind}:${detail.id}`} className={className} style={{ color: colors.label, fontSize: 14, lineHeight: "20px", ...style }}>
      <div style={{ ...SMALL, display: "flex", alignItems: "center", gap: 8, color: colors.quiet }}>
        {detail.kind === "node" && swatch}
        <span>{kind}</span>
        {badge && <span style={{ marginLeft: "auto" }}>{badge}</span>}
      </div>
      <h2 style={{ margin: 0, fontSize: 18, lineHeight: "28px", fontWeight: 500, overflowWrap: "anywhere" }}>{detail.label ?? "Unnamed relationship"}</h2>
      <div style={{ ...SMALL, display: "flex", alignItems: "center", gap: 4, color: colors.quiet, fontFamily: MONO }}>
        <span title={detail.id} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{detail.id}</span>
        <CopyButton text={detail.id} label="Copy ID" />
      </div>
      {detail.kind === "node" && detail.ephemeral && <div style={{ ...SMALL, color: colors.quiet }}>Temporary ID, for this view only</div>}
      {children}
      {(detail.kind === "edge" || properties.length > 0 || detail.review || detail.check) && (
        <dl style={{ margin: "8px 0 0" }}>
          {detail.kind === "edge" && (
            <>
              <div style={row}><dt style={term}>From</dt><dd style={value}>{end(detail.sourceId)}</dd></div>
              <div style={row}><dt style={term}>To</dt><dd style={value}>{end(detail.targetId)}</dd></div>
            </>
          )}
          {detail.kind === "node" && detail.review && <div style={row}><dt style={term}>Review</dt><dd style={value}>{detail.review}</dd></div>}
          {detail.kind === "node" && detail.check && <div style={row}><dt style={term}>Check</dt><dd style={value}>{detail.check}</dd></div>}
          {properties.map((property) => {
            const { text, absent } = propertyText(property);
            return (
              <div key={property.iri} style={row}>
                <dt style={term} title={property.iri}>{property.label}</dt>
                <dd style={{ ...value, ...(absent ? { color: colors.quiet } : {}) }}>{text}</dd>
              </div>
            );
          })}
        </dl>
      )}
      {(citations.length > 0 || unreadCitations > 0 || detail.source) && (
        <section aria-label="Sources">
          <h3 style={HEADING}>Sources</h3>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {detail.source && !citations.some(({ sourceId }) => sourceId === detail.source) && <Source citation={{ sourceId: detail.source }} colors={colors} />}
            {citations.map((citation, i) => <Source key={i} citation={citation} colors={colors} />)}
          </ul>
          {unreadCitations > 0 && (
            <div style={{ ...SMALL, color: colors.quiet }}>{unreadCitations === 1 ? "1 citation could not be read" : `${unreadCitations} citations could not be read`}</div>
          )}
        </section>
      )}
    </div>
  );
}
