/**
 * The graph endpoints of `services/backend`: its sources, their ontology, loading and expanding.
 * Only calls and types; what comes back is a `GraphView`.
 */

import { type OntologyModel, type OntologyRef } from "./ontology.js";
import { type EntityLocator, type GraphView } from "./view.js";

export interface SourceRef {
  backendKind: string;
  sourceId: string;
  displayName: string;
  ontologyRef: OntologyRef;
  tenantId?: string;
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
  sources: () => Promise<SourceRef[]>;
  ontology: (sourceId: string) => Promise<OntologyModel>;
  load: (sourceId: string, request?: LoadRequest) => Promise<GraphView>;
  expand: (sourceId: string, request: ExpandRequest) => Promise<GraphView>;
}

/** `base` is where the API is, such as `/api/v1`. */
export function graphService(base: string, fetch: Fetch): GraphService {
  const root = `${base.replace(/\/+$/, "")}/sources`;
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
  const at = (sourceId: string) => `/${encodeURIComponent(sourceId)}`;
  return {
    sources: () => ask(""),
    ontology: (sourceId) => ask(`${at(sourceId)}/ontology`),
    load: (sourceId, request = {}) => ask(`${at(sourceId)}/load`, request),
    expand: (sourceId, request) => ask(`${at(sourceId)}/expand`, request),
  };
}
