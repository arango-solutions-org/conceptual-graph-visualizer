// What is known about the selected node or edge, and a node's neighbours, on screen or not.
// For several, which they are and what can be done with all of them.

import type { GraphEdge, GraphNode, NodeShape, OntologyModel } from "@cgv/core";
import { Maximize2, Minimize2, Pin, PinOff, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { GraphDetailPanel, ShapeSwatch, type ResolvedGraph } from "../src/index.js";
import type { ClassNode } from "./source.js";

interface Look {
  shape: NodeShape;
  color: string;
  borderColor: string;
  icon: string | null;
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
      icon: strings[nodes.icon[i]!] ?? null,
    });
  });
  return looks;
}

const FIRST_LINKS = 6;

/** A relationship as the panel shows it. One between two classes says how many links it stands for. */
export function describedEdge(edge: GraphEdge): GraphEdge {
  const { instanceCount, ...others } = edge.attributes ?? {};
  return typeof instanceCount === "number" ? { ...edge, attributes: { Links: instanceCount.toLocaleString("en-US"), ...others } } : edge;
}

/** A query that can start from what is selected. */
export interface OfferedQuery {
  id: string;
  label: string;
  description?: string;
  /** Why it cannot. */
  whyNot?: string;
  run: () => void;
}

/** The queries that the ontology, a theme or the reader has put on a class or a relationship. */
export function QueryList({ queries }: { queries: readonly OfferedQuery[] }) {
  if (queries.length === 0) return null;
  return (
    <>
      <h3 className="section-title">Queries</h3>
      <ul className="links" aria-label="Queries">
        {queries.map(({ id, label, description, whyNot, run }) => (
          <li key={id}>
            <button type="button" className="link-row query" disabled={whyNot !== undefined} onClick={run}>
              <Search aria-hidden />
              <span className="name">{label}{(whyNot ?? description) && <span className="about">{whyNot ?? description}</span>}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** A class as the panel shows it: how many instances it has, and how much of it they leave out. */
function described({ node, count }: ClassNode): GraphNode {
  const uncovered = node.attributes?.uncoveredFraction;
  return {
    ...node,
    attributes: {
      Instances: count === null ? "Not counted" : count.toLocaleString("en-US"),
      ...(typeof uncovered === "number" ? { Uncovered: `${Math.round(uncovered * 100)}%` } : {}),
    },
    attributeState: {},
  };
}

export function NodePanel({ node, whole, graph, ontology, nodes, touching, known, canExpand, pinned, queries, onExpand, onCollapse, onUnpin, onGoTo }: {
  node: GraphNode | undefined;
  /** Set if the node stands for a class. */
  whole: ClassNode | undefined;
  graph: ResolvedGraph | null;
  ontology: OntologyModel;
  /** Every known node, on screen or not. */
  nodes: ReadonlyMap<string, GraphNode>;
  touching: ReadonlyMap<string, readonly GraphEdge[]>;
  /** Whether these are all of the node's neighbours. */
  known: "all" | "first" | "no";
  canExpand: boolean;
  pinned: boolean;
  queries: readonly OfferedQuery[];
  onExpand: (id: string) => void;
  onCollapse: (id: string) => void;
  onUnpin: (id: string) => void;
  onGoTo: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [node?.id]);
  const looks = useMemo(() => looksOf(graph), [graph]);
  const element = useMemo(() => (whole ? described(whole) : node), [whole, node]);

  if (!node || !element) {
    return (
      <section className="card" aria-label="Node">
        <p className="quiet">Select a node or an edge to see its details.</p>
      </section>
    );
  }

  const propertyLabel = (iri: string) => ontology.properties.find((p) => p.iri === iri)?.label ?? iri;
  const links = (touching.get(node.id) ?? [])
    .filter((edge) => edge.source !== edge.target)
    .map((edge) => {
      const other = edge.source === node.id ? edge.target : edge.source;
      const how = edge.label ?? (edge.property ? propertyLabel(edge.property) : "Linked");
      return { edge: edge.id, other, name: nodes.get(other)?.label ?? other, how: edge.source === node.id ? how : `${how} (in)`, shown: looks.has(other) };
    })
    .sort((a, b) => Number(b.shown) - Number(a.shown) || a.how.localeCompare(b.how) || a.name.localeCompare(b.name));
  const neighbours = new Set(links.map((link) => link.other));
  const onScreen = [...neighbours].filter((id) => looks.has(id)).length;

  return (
    <section className="card" aria-label="Node">
      <GraphDetailPanel element={element} ontology={ontology} graph={graph} nameOf={(id) => nodes.get(id)?.label ?? id} badge={pinned ? <span className="badge">Pinned</span> : whole && <span className="badge">Class</span>}>
        <div className="actions">
          <button type="button" className="button primary" disabled={!canExpand} onClick={() => onExpand(node.id)}><Maximize2 />{whole ? "Show instances" : "Expand"}</button>
          {!whole && <button type="button" className="button secondary" disabled={onScreen === 0} onClick={() => onCollapse(node.id)}><Minimize2 />Collapse</button>}
          {pinned && <button type="button" className="button secondary" onClick={() => onUnpin(node.id)}><PinOff />Unpin</button>}
        </div>
      </GraphDetailPanel>
      <QueryList queries={queries} />
      <h3 className="section-title">
        {whole ? "Linked classes" : "Neighbors"} <span className="count">{known === "all" ? `${onScreen} of ${neighbours.size} shown` : known === "first" ? `First ${neighbours.size}, ${onScreen} shown` : `${onScreen} shown`}</span>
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

export function SelectionPanel({ ids, classes, graph, ontology, nodes, canExpand, allPinned, onExpand, onPin, onUnpin, onClear, onSelect }: {
  ids: ReadonlySet<string>;
  /** All of them stand for a class. */
  classes: boolean;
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
      <h2 className="node-name">{ids.size.toLocaleString("en-US")} {classes ? "classes" : "nodes"}</h2>
      <div className="actions">
        <button type="button" className="button primary" disabled={!canExpand} onClick={onExpand}><Maximize2 />{classes ? "Show instances" : "Expand"}</button>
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
