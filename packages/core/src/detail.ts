/**
 * What to tell the reader about a result, and about one node or edge of it.
 * The rules live in the Rust core; those are typed calls here.
 */

import { type OntologyModel } from "./ontology.js";
import { type AttributeState, type GraphEdge, type GraphNode, type GraphViewMeta, type RefusalInfo, type StaleSourceInfo } from "./view.js";
import { call } from "./wasm.js";

export type StatusNotice =
  | { kind: "refused"; level: "error"; code: string; message: string }
  /** Fields of `meta` that could not be read, by name; one of them may have been a refusal. */
  | { kind: "unread"; level: "error"; fields: string[] }
  /** Sources that gave no answer; none listed if the host did not say which. */
  | { kind: "failed"; level: "warning"; sources: string[] }
  /** Sources kept from this reader by a policy: how many, never which. */
  | { kind: "withheld"; level: "warning"; count: number }
  | { kind: "stale"; level: "warning"; sources: StaleSourceInfo[] }
  | { kind: "truncated"; level: "info"; shown: number; total?: number; reason?: string };

export interface GraphStatus {
  /** The host or the arena said no: what is drawn, if anything, is not the answer. */
  refused: boolean;
  /** Nothing to tell. False means the picture is not the whole, current answer. */
  complete: boolean;
  /** The most serious first. */
  notices: StatusNotice[];
}

/**
 * What a view's `meta` says about how far to trust the picture. `refused` is a refusal the view
 * does not carry, such as the one in an arena's receipt.
 */
export function graphStatus(meta?: Partial<GraphViewMeta> | null, refused?: RefusalInfo | null): GraphStatus {
  return call("graphStatus", { meta: meta ?? null, refused: refused ?? null });
}

/** One source behind an element, as read from a record in `provenance.citations`. */
export interface Citation {
  sourceId?: string;
  /** The kind of store, such as `arangodb`. */
  kind?: string;
  /** The conceptual query the source answered. */
  sparql?: string;
  /** The query as the store ran it. */
  nativeQuery?: string;
  /** Its language, such as `SQL` or `AQL`, if the citation says. Never guessed. */
  nativeLanguage?: string;
  /** The tables or collections it read. */
  sourceObjects?: string[];
  asOf?: string;
  rowCount?: number;
  copyOf?: string;
  /** It is what a store ran for some of the other queries here, so it is none of its own. */
  shared?: true;
  /** Its number, if several queries are behind the element. A `shared` one has none. */
  step?: number;
  /** The properties that it gave this element. Of its keys only if it gave nothing else, since every query about it has them. */
  properties?: Array<{ iri: string; label: string }>;
  /** The relationships by which it found this node, or others from it: how many, and the other node if it is one. `incoming` ones lead to this node. */
  relationships?: Array<{ iri: string; label: string; incoming?: true; count: number; node?: string }>;
  /** A policy keeps the source from this reader; nothing else is then set. */
  withheld?: true;
}

export interface PropertyDetail {
  iri: string;
  label: string;
  /** The ontology has this property. */
  known: boolean;
  /** Known, known to be empty, or not loaded. */
  state: AttributeState;
  value?: unknown;
}

interface ElementFacts {
  /** In the ontology's order, then the ones it does not have, by name. */
  properties: PropertyDetail[];
  source?: string;
  citations: Citation[];
  /** Citations, and parts of the provenance, in which this version can read nothing. */
  unreadCitations: number;
}

export interface NodeDetail extends ElementFacts {
  kind: "node";
  id: string;
  label: string;
  classes: Array<{ iri: string; label: string; known: boolean }>;
  /** The id was made up for this view and does not name the thing elsewhere. */
  ephemeral: boolean;
  /** Of a node that several queries are behind: its keys, if every one of them gave those. A store can also say by its own id that two answers are about one node, and then this is not there. */
  joinedOn?: Array<{ iri: string; label: string }>;
  review?: string;
  check?: string;
}

export interface EdgeDetail extends ElementFacts {
  kind: "edge";
  id: string;
  sourceId: string;
  targetId: string;
  /** Its own label, or its property's; null if it has neither. */
  label: string | null;
  property: string | null;
  synthetic: boolean;
}

export function describeNode(node: GraphNode, ontology: OntologyModel): NodeDetail {
  return call("describeElement", { ontology, node });
}

export function describeEdge(edge: GraphEdge, ontology: OntologyModel): EdgeDetail {
  return call("describeElement", { ontology, edge });
}

/** A part of a query's text, and what it is. The parts in a row are the text. */
export interface SparqlPart {
  text: string;
  kind?: "keyword" | "variable" | "name" | "value" | "comment";
}

export interface SparqlText {
  text: string;
  parts: SparqlPart[];
}

/**
 * A query for a reader, with its parts to color. With `shorten`, its IRIs go behind prefixes, which it then
 * declares: it still asks for the same. One that cannot be read to its end is given as it is.
 */
export function describeSparql(text: string, { shorten = false }: { shorten?: boolean } = {}): SparqlText {
  return call("describeSparql", { text, shorten });
}
