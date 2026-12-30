/**
 * The graph endpoints of `services/backend`: its sources, their ontology, loading, expanding, queries and saved queries.
 * Only calls and types; what comes back is a `GraphView`, with its citations on its nodes and edges.
 */

import { type QueryLanguage } from "./actions.js";
import { type OntologyModel, type OntologyRef } from "./ontology.js";
import { withCitations } from "./project.js";
import { type QueryParts, type QueryReading } from "./queries.js";
import { type EntityLocator, type GraphView } from "./view.js";

export interface SourceRef {
  backendKind: string;
  sourceId: string;
  displayName: string;
  ontologyRef: OntologyRef;
  tenantId?: string;
}

/** A source as the backend lists it, with the ways to ask it. */
export interface ListedSource extends SourceRef {
  queryLanguages?: QueryLanguage[];
  /** It takes questions in words, for `translate`. */
  takesQuestions?: boolean;
}

export interface LoadRequest {
  /** Only these classes and their subclasses. Every class, without it. */
  classIris?: string[];
  limit?: number;
  abstractionLevel?: "classSummary" | "instance";
  timeoutMs?: number;
}

export interface ExpandRequest {
  /** The `locator` of each node to expand. A node without one cannot be expanded. */
  seeds: EntityLocator[];
  /** Only along these relationships. */
  propertyIris?: string[];
  direction?: "out" | "in" | "both";
  hops?: number;
  limit?: number;
  timeoutMs?: number;
}

export interface QueryOptions {
  /** SPARQL, without it. */
  language?: QueryLanguage;
  limit?: number;
  timeoutMs?: number;
}

/**
 * A query that someone wrote, or the `turtle` of a saved one with the values that it asks for. `nodes` are
 * for inputs that take an instance of a class: the `locator` of a node of the graph. With `nodes`, also an empty
 * one, it runs as an action: the answer has the keys of what it finds, so that more can be asked about that.
 */
export type QueryRequest = QueryOptions & ({ query: string } | { template: string; inputs?: Record<string, string | number | boolean>; nodes?: Record<string, EntityLocator> });

/** What a question in words comes to. */
export interface TranslatedQuestion {
  language: QueryLanguage;
  query: string;
  /** Words of the question that the query does not use, as far as the source can tell. None is no
   *  promise that the query says all of the question. */
  unmatched?: string[];
}

/** An answer that is an error. `message` is for the reader; `code` is stable, `status` is HTTP's. */
export class GraphServiceError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
    this.name = "GraphServiceError";
  }
}

/** As much of `fetch` as is used, so that a host can add its own headers. */
export type Fetch = (
  url: string,
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface GraphService {
  sources: () => Promise<ListedSource[]>;
  ontology: (sourceId: string) => Promise<OntologyModel>;
  load: (sourceId: string, request?: LoadRequest) => Promise<GraphView>;
  expand: (sourceId: string, request: ExpandRequest) => Promise<GraphView>;
  /** Draws the answer to a query that someone wrote. An answer that is not a graph says so in `meta.refusal`. */
  query: (sourceId: string, request: QueryRequest) => Promise<GraphView>;
  /** The query that a question in words comes to. It is not run. */
  translate: (sourceId: string, question: string, options?: { timeoutMs?: number }) => Promise<TranslatedQuestion>;
  /** What saved queries hold, in the order given. */
  readQueries: (turtle: readonly string[]) => Promise<QueryReading[]>;
  /** The form in which a query is to be kept. This keeps nothing. */
  writeQuery: (parts: QueryParts) => Promise<QueryReading>;
}

/** As many saved queries as the backend reads at a time. */
const READ_AT_ONCE = 100;

/** `base` is where the API is, such as `/api/v1`. */
export function graphService(base: string, fetch: Fetch): GraphService {
  const root = base.replace(/\/+$/, "");
  const ask = async <T>(path: string, body?: unknown): Promise<T> => {
    let answer;
    try {
      answer = await fetch(root + path, body === undefined
        ? { method: "GET", headers: {} }
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    } catch {
      throw new GraphServiceError("UNREACHABLE", "The graph service could not be reached.", 0);
    }
    const said = await answer.json().catch(() => undefined);
    if (answer.ok && said !== undefined) return said as T;
    const { code, message } = (said ?? {}) as { code?: unknown; message?: unknown };
    throw typeof code === "string" && typeof message === "string"
      ? new GraphServiceError(code, message, answer.status)
      : new GraphServiceError("UNEXPECTED", "The graph service gave an answer that could not be read.", answer.status);
  };
  const draw = async (path: string, body: unknown) => withCitations(await ask<GraphView>(path, body));
  const at = (sourceId: string) => `/sources/${encodeURIComponent(sourceId)}`;
  return {
    sources: () => ask("/sources"),
    ontology: (sourceId) => ask(`${at(sourceId)}/ontology`),
    load: (sourceId, request = {}) => draw(`${at(sourceId)}/load`, request),
    expand: (sourceId, request) => draw(`${at(sourceId)}/expand`, request),
    query: (sourceId, request) => draw(`${at(sourceId)}/query`, request),
    translate: (sourceId, question, options = {}) => ask(`${at(sourceId)}/translate`, { question, ...options }),
    readQueries: async (turtle) => {
      const parts = Array.from({ length: Math.ceil(turtle.length / READ_AT_ONCE) }, (_, i) => turtle.slice(i * READ_AT_ONCE, (i + 1) * READ_AT_ONCE));
      return (await Promise.all(parts.map((templates) => ask<QueryReading[]>("/templates/read", { templates })))).flat();
    },
    writeQuery: ({ iri, label, description, sparql, inputs = [], examples = [], offeredOn, turtle }) =>
      ask("/templates/write", { iri, label, ...(description ? { description } : {}), sparql, inputs, examples, ...(offeredOn ? { offeredOn } : {}), ...(turtle ? { turtle } : {}) }),
  };
}
