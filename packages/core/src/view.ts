/**
 * The canonical GraphView: what a host turns its own data into before anything is drawn.
 * Carries conceptual class IRIs (including multi-class LABELS instances) and explicit
 * present/null/partial/masked attribute hydration states, with zero physical collection names or _id keys.
 */

/** `masked`: a policy withholds the value. There is one, and a host must not send it. */
export type AttributeState = "present" | "null" | "partial" | "masked";

export type NodeCheckState = "passed" | "failed" | "not-evaluated";

export type IdentityKind = "canonical" | "ephemeral";

export interface ProvenanceInfo {
  source?: string;
  citations?: ReadonlyArray<Record<string, unknown>>;
  /** The places of its citations in the list that came with the view. `withCitations` puts them in `citations`. */
  cites?: readonly number[];
  /** What each of `cites` gave this element, in the same order. `withCitations` puts it in the citation. */
  gave?: readonly GaveInfo[];
}

/** What one query gave a node, by IRI, so that a reader can tell what each of several was for. */
export interface GaveInfo {
  properties?: readonly string[];
  /** To how many others, and to which if it is one. `incoming` ones lead to the node. */
  relationships?: ReadonlyArray<{ property: string; incoming?: boolean; count: number; node?: string }>;
}

/**
 * What a follow-up query needs to find a node again: its class and declared keys, by IRI.
 * Never a document id or a collection name.
 */
export interface EntityLocator {
  classIri: string;
  keys: Record<string, unknown>;
  sourceId?: string;
}

export interface GraphNode {
  /** Conceptual node identity (canonical IRI or explicit ephemeral id — never a physical _id). */
  id: string;
  label: string;
  /** Primary ontology class IRI, for a node given exactly one. `classes` carries several. */
  class?: string;
  /** All asserted ontology class IRIs (supports multi-class LABELS / MULTI_LABEL instances). */
  classes?: string[];
  review?: string;
  check?: NodeCheckState;
  attributes?: Record<string, unknown>;
  /** Explicit three-state hydration status per attribute; absent key implies "present" if defined. */
  attributeState?: Record<string, AttributeState>;
  provenance?: ProvenanceInfo;
  identityKind?: IdentityKind;
  locator?: EntityLocator;
}

export interface GraphEdge {
  /** Conceptual edge identity. */
  id: string;
  source: string;
  target: string;
  label?: string;
  /** Conceptual object property / relationship IRI or name. */
  property?: string;
  classes?: string[];
  attributes?: Record<string, unknown>;
  attributeState?: Record<string, AttributeState>;
  /** True when synthesized from a non-edge relationship (e.g. FOREIGN_KEY / JOIN_TABLE). */
  synthetic?: boolean;
  provenance?: ProvenanceInfo;
}

export interface TruncationInfo {
  shown: number;
  /** Left out when the source stopped at a limit and nobody knows how many there are. */
  total?: number;
  reason: string;
}

export interface RefusalInfo {
  code: string;
  message: string;
}

export type AdmissionRefusalInfo = RefusalInfo;

export interface StaleSourceInfo {
  source: string;
  /** When its data was read, to show as it is. */
  asOf?: string;
}

export interface GraphViewMeta {
  abstractionLevel: "classSummary" | "instance";
  /** True when one or more backing sources returned incomplete data (e.g. federated partial leg). */
  partial?: boolean;
  failedSources?: string[];
  truncated?: TruncationInfo;
  admissionRefusal?: AdmissionRefusalInfo;
  /** The question was refused, for any reason but the graph's size. */
  refusal?: RefusalInfo;
  /** How many sources a policy kept from this reader. Never which. */
  withheldSources?: number;
  /** Sources whose data the host holds to be out of date. */
  staleSources?: StaleSourceInfo[];
  /** True when produced from a standalone query result with no browse session or seed node. */
  seedless?: boolean;
}

export interface GraphView {
  nodes: GraphNode[];
  edges: GraphEdge[];
  meta?: GraphViewMeta;
}

/**
 * Returns the ordered, deduplicated list of asserted conceptual class IRIs for a node.
 * Prefers `classes[]`, falling back to singular `class`.
 */
export function getNodeClasses(node: GraphNode): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  if (node.classes) {
    for (const c of node.classes) {
      if (c && !seen.has(c)) {
        seen.add(c);
        out.push(c);
      }
    }
  }
  if (node.class && !seen.has(node.class)) {
    seen.add(node.class);
    out.push(node.class);
  }
  return out;
}
