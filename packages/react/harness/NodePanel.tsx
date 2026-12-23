// What is known about the selected node: its class, properties, and neighbours, on screen or not.
// For several, which they are and what can be done with all of them.

import type { GraphEdge, GraphNode, NodeShape, OntologyModel } from "@cgv/core";
import { Check, Copy, Maximize2, Minimize2, Pin, PinOff } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { ShapeSwatch, type ResolvedGraph } from "../src/index.js";

interface Look {
  shape: NodeShape;
  color: string;
  borderColor: string;
}

/** How the canvas draws every node, by id. */
function looksOf(graph: ResolvedGraph | null): Map<string, Look> {
  const looks = new Map<string, Look>();
  if (!graph) return looks;
  const { strings, nodes } = graph.columns;
  graph.order.nodeOrder.forEach((input, i) => {
    looks.set(graph.view.nodes[input]!.id, {
      shape: strings[nodes.shape[i]!] as NodeShape,
      color: strings[nodes.color[i]!]!,
      borderColor: strings[nodes.borderColor[i]!]!,
    });
  });
  return looks;
}

function valueText(value: unknown): string {
  if (typeof value === "number") return value.toLocaleString("en-US");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "string" ? value : JSON.stringify(value);
}

const FIRST_LINKS = 6;

export function NodePanel({ node, graph, ontology, nodes, touching, pinned, onExpand, onCollapse, onUnpin, onGoTo }: {
  node: GraphNode | undefined;
  graph: ResolvedGraph | null;
  ontology: OntologyModel;
  /** Every node there is, on screen or not. */
  nodes: ReadonlyMap<string, GraphNode>;
  touching: ReadonlyMap<string, GraphEdge[]>;
  pinned: boolean;
  onExpand: (id: string) => void;
  onCollapse: (id: string) => void;
  onUnpin: (id: string) => void;
  onGoTo: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setAll(false);
    setCopied(false);
  }, [node?.id]);
  const looks = useMemo(() => looksOf(graph), [graph]);

  if (!node) {
    return (
      <section className="card" aria-label="Node">
        <p className="quiet">Select a node to see its details.</p>
      </section>
    );
  }

  const classLabel = node.class ? (ontology.classes.find((c) => c.iri === node.class)?.label ?? `${node.class} (unknown class)`) : "No class";
  const propertyLabel = (iri: string) => ontology.properties.find((p) => p.iri === iri)?.label ?? iri;
  const title = typeof node.attributes?.["name"] === "string" ? node.attributes["name"] : node.label;
  const properties = [
    ...Object.entries(node.attributes ?? {}).map(([key, value]) => ({ key, text: value === null ? "Not set" : valueText(value), absent: value === null })),
    ...Object.entries(node.attributeState ?? {})
      .filter(([key, state]) => state === "partial" && !(key in (node.attributes ?? {})))
      .map(([key]) => ({ key, text: "Not loaded", absent: true })),
  ].filter(({ key }) => key !== "name");
  const links = (touching.get(node.id) ?? [])
    .filter((edge) => edge.source !== edge.target)
    .map((edge) => {
      const other = edge.source === node.id ? edge.target : edge.source;
      const how = edge.property ? propertyLabel(edge.property) : "Linked";
      return { edge: edge.id, other, name: nodes.get(other)?.label ?? other, how: edge.source === node.id ? how : `${how} (in)`, shown: looks.has(other) };
    })
    .sort((a, b) => Number(b.shown) - Number(a.shown) || a.how.localeCompare(b.how) || a.name.localeCompare(b.name));
  const neighbours = new Set(links.map((link) => link.other));
  const onScreen = [...neighbours].filter((id) => looks.has(id)).length;
  const look = looks.get(node.id);

  const copy = () => {
    void navigator.clipboard?.writeText(node.id).then(() => setCopied(true), () => setCopied(false));
  };

  return (
    <section className="card" aria-label="Node">
      <div className="node-class">
        {look && <ShapeSwatch {...look} opacity={1} />}
        {classLabel}
        {pinned && <span className="badge">Pinned</span>}
      </div>
      <h2 className="node-name">{title}</h2>
      <div className="node-id">
        <span title={node.id}>{node.id}</span>
        <button type="button" className="button small icon" aria-label={copied ? "Copied" : "Copy ID"} title={copied ? "Copied" : "Copy ID"} onClick={copy}>
          {copied ? <Check /> : <Copy />}
        </button>
      </div>
      <div className="actions">
        <button type="button" className="button primary" disabled={onScreen === neighbours.size} onClick={() => onExpand(node.id)}><Maximize2 />Expand</button>
        <button type="button" className="button secondary" disabled={onScreen === 0} onClick={() => onCollapse(node.id)}><Minimize2 />Collapse</button>
        {pinned && <button type="button" className="button secondary" onClick={() => onUnpin(node.id)}><PinOff />Unpin</button>}
      </div>
      {properties.length > 0 && (
        <dl className="properties">
          {properties.map(({ key, text, absent }) => (
            <div key={key}>
              <dt>{propertyLabel(key)}</dt>
              <dd className={absent ? "absent" : undefined}>{text}</dd>
            </div>
          ))}
        </dl>
      )}
      <h3 className="section-title">
        Neighbors <span className="count">{onScreen} of {neighbours.size} shown</span>
      </h3>
      <ul className="links">
        {(all ? links : links.slice(0, FIRST_LINKS)).map((link) => {
          const at = looks.get(link.other);
          return (
            <li key={link.edge}>
              <button type="button" className={`link-row${link.shown ? "" : " unseen"}`} title={link.shown ? link.name : `${link.name} (not shown yet)`} onClick={() => onGoTo(link.other)}>
                {at ? <ShapeSwatch {...at} opacity={1} /> : <ShapeSwatch shape="circle" color="transparent" borderColor="currentColor" opacity={0.4} />}
                <span className="name">{link.name}</span>
                <span className="how">{link.how}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {links.length > FIRST_LINKS && (
        <button type="button" className="button small" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${links.length}`}</button>
      )}
    </section>
  );
}

export function SelectionPanel({ ids, graph, ontology, nodes, canExpand, allPinned, onExpand, onPin, onUnpin, onClear, onSelect }: {
  ids: ReadonlySet<string>;
  graph: ResolvedGraph | null;
  ontology: OntologyModel;
  nodes: ReadonlyMap<string, GraphNode>;
  canExpand: boolean;
  allPinned: boolean;
  onExpand: () => void;
  onPin: () => void;
  onUnpin: () => void;
  onClear: () => void;
  onSelect: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const looks = useMemo(() => looksOf(graph), [graph]);
  const rows = [...ids]
    .flatMap((id) => nodes.get(id) ?? [])
    .map((node) => ({ id: node.id, name: node.label, how: ontology.classes.find((c) => c.iri === node.class)?.label ?? node.class ?? "No class" }))
    .sort((a, b) => a.how.localeCompare(b.how) || a.name.localeCompare(b.name));
  return (
    <section className="card" aria-label="Selection">
      <h2 className="node-name">{ids.size.toLocaleString("en-US")} nodes</h2>
      <div className="actions">
        <button type="button" className="button primary" disabled={!canExpand} onClick={onExpand}><Maximize2 />Expand</button>
        {allPinned
          ? <button type="button" className="button secondary" onClick={onUnpin}><PinOff />Unpin</button>
          : <button type="button" className="button secondary" onClick={onPin}><Pin />Pin</button>}
        <button type="button" className="button" onClick={onClear}>Clear</button>
      </div>
      <ul className="links">
        {(all ? rows : rows.slice(0, FIRST_LINKS)).map((row) => {
          const look = looks.get(row.id);
          return (
            <li key={row.id}>
              <button type="button" className="link-row" title={row.name} onClick={() => onSelect(row.id)}>
                {look && <ShapeSwatch {...look} opacity={1} />}
                <span className="name">{row.name}</span>
                <span className="how">{row.how}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {rows.length > FIRST_LINKS && (
        <button type="button" className="button small" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rows.length.toLocaleString("en-US")}`}</button>
      )}
    </section>
  );
}
