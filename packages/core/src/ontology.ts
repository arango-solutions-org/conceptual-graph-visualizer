/**
 * Normalized conceptual ontology model, the reference that identifies an ontology release,
 * and Fresnel specificity + DAG / multi-class tie-break resolution.
 * Subclass reasoning and class precedence live in the Rust core; those are typed calls here.
 */

import { call } from "./wasm.js";

export interface OntologyRef {
  system: "aoe" | "asa" | "cdf" | "external";
  ontology_id: string;
  /** Immutable release name or "working" (consumers should pin releases for reproducibility). */
  version: string;
}

export interface ClassDef {
  iri: string;
  label: string;
  abstract?: boolean;
  synthesized?: boolean;
  /** Derived taxonomy confidence in [0, 1] when synthesized/discovered. */
  confidence?: number;
  disjoint?: boolean;
  complete?: boolean;
  /** Fraction of parent instances not covered by any declared subclass. */
  uncoveredFraction?: number;
  /** Declared caption/title property for this class (Fresnel labelLens / Palantir title key). */
  labelProperty?: string;
  /** Declared canonical key field names for conceptual node identity (owl:hasKey). */
  keyFields?: string[];
  /** Instance count from ASA statistics.py (if available). */
  instanceCount?: number;
}

export interface SubClassEdge {
  subClass: string;
  superClass: string;
  /** Confidence in [0, 1]; 1.0 for asserted edges, < 1.0 for proposed/discovered edges. */
  confidence: number;
  proposed?: boolean;
  mechanism?: string;
}

export interface PropertyDef {
  iri: string;
  label: string;
  kind: "object" | "datatype";
  domain: string[];
  range: string[];
  inverseOf?: string;
  functional?: boolean;
  inverseFunctional?: boolean;
  nullable?: boolean;
  /** Semantic type when known from property profiling / ontology. */
  semanticType?: "temporal" | "number" | "categorical" | "boolean" | "freeText";
  /** True if backed by a non-edge mapping (FOREIGN_KEY / JOIN_TABLE), which cannot be traversed yet. */
  unsupportedInMvp?: boolean;
  unsupportedReason?: string;
}

export interface OntologyModel {
  ref: OntologyRef;
  classes: ClassDef[];
  subClassEdges: SubClassEdge[];
  properties: PropertyDef[];
}

export interface ClassResolutionResult {
  /** Winning primary class IRI after Fresnel specificity + DAG/multi-class tie-break. */
  primaryClass: string | null;
  /** Full ancestor resolution chain ordered from most-specific to root. */
  chain: string[];
  /** True when incomparable classes or parents required a tie-break. */
  ambiguous: boolean;
  /** Lowest SubClassEdge confidence along the winning path (1.0 when asserted). */
  minConfidence: number;
  /** True if the winning class or any edge on its chain is proposed/synthesized. */
  isProposed: boolean;
}

/**
 * Returns true if `candidateClass` equals `ancestorClass` or inherits from it via rdfs:subClassOf.
 */
export function isSubclassOf(
  ontology: OntologyModel,
  candidateClass: string,
  ancestorClass: string
): boolean {
  return call("isSubclassOf", { ontology, candidateClass, ancestorClass });
}

/**
 * Resolves effective primary class and ordered ancestor chain for a node carrying one or more
 * asserted classes (including multi-class LABELS / MULTI_LABEL instances).
 *
 * Tie-break order:
 *   1. Most specific class (deepest in rdfs:subClassOf DAG; subclass beats ancestor).
 *   2. Highest confidence (ClassDef.confidence or incoming SubClassEdge.confidence).
 *   3. Smallest class IRI by Unicode code point (deterministic across stores and runs).
 */
export function resolveEffectiveClass(
  ontology: OntologyModel,
  assertedClasses: readonly string[]
): ClassResolutionResult {
  return call("resolveEffectiveClass", { ontology, assertedClasses });
}

/**
 * Returns object properties legally applicable to a class (respecting rdfs:subClassOf on domain).
 * Not in the Rust core yet: this and the context-menu builder are the TypeScript rules left.
 */
export function getLegalPropertiesForClass(
  ontology: OntologyModel,
  classIri: string
): PropertyDef[] {
  return ontology.properties
    .filter((p) => {
      if (p.domain.length === 0) return true;
      return p.domain.some((d) => isSubclassOf(ontology, classIri, d));
    })
    .sort((a, b) => a.iri.localeCompare(b.iri));
}
