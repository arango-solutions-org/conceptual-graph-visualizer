/**
 * Type-scoped conceptual Action model and context-menu filter.
 * `parameters`, `permissionRef` and `auditTag` are reserved slots: carried, not interpreted here.
 */

import {
  type OntologyModel,
  getLegalPropertiesForClass,
  isSubclassOf,
  resolveEffectiveClass,
} from "./ontology.js";
import { type GraphNode, getNodeClasses } from "./view.js";

export type ActionTarget = "node" | "edge" | "canvas" | "selection";

/**
 * Surface-native query languages:
 * - "sparql": conceptual, portable queries for SPARQL surfaces such as arango-sparql-py
 * - "cypher": conceptual, portable queries for Cypher surfaces such as arango-cypher-py
 * - "aql": AQL bound to one ArangoDB database's physical layout
 */
export type QueryLanguage = "sparql" | "cypher" | "aql";

export interface ConceptualActionDef {
  id: string;
  label: string;
  description?: string;
  target: ActionTarget;
  /** Conceptual class IRIs (Fresnel subclass matching applies). Empty list = any element of target. */
  applicableTypes: string[];
  query: {
    language: QueryLanguage;
    template: string;
  };
  limits?: {
    maxElements?: number;
    timeoutMs?: number;
  };
  readOnly: true;
  /** True for an action written in physical AQL, which works only on the database it was written for. */
  databaseLocal?: boolean;
  /** Reserved: parameter declarations, a permission reference and an audit tag. */
  parameters?: ReadonlyArray<{ name: string; type: string; required?: boolean }>;
  permissionRef?: string;
  auditTag?: string;
}

export interface ContextMenuItem {
  kind: "action" | "expand";
  id: string;
  label: string;
  disabled?: boolean;
  disabledReason?: string;
  databaseLocal?: boolean;
  propertyIri?: string;
}

function nodeMatchesActionTypes(
  ontology: OntologyModel,
  node: GraphNode,
  applicableTypes: readonly string[]
): boolean {
  if (applicableTypes.length === 0) return true;
  const asserted = getNodeClasses(node);
  if (asserted.length === 0) return false;
  return asserted.some((cls) =>
    applicableTypes.some((req) => isSubclassOf(ontology, cls, req))
  );
}

/**
 * Filters conceptual actions and generates ontology-driven expand entries for the current selection.
 * Multi-select rule: an action is offered iff EVERY selected node matches.
 */
export function buildContextMenu(
  ontology: OntologyModel,
  actions: readonly ConceptualActionDef[],
  context:
    | { target: "canvas" }
    | { target: "node"; nodes: readonly GraphNode[] }
    | { target: "edge"; edgeProperty?: string }
): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];

  if (context.target === "canvas") {
    for (const a of actions) {
      if (a.target === "canvas") {
        items.push({ kind: "action", id: a.id, label: a.label, databaseLocal: a.databaseLocal });
      }
    }
    return items.sort((a, b) => a.label.localeCompare(b.label));
  }

  if (context.target === "edge") {
    for (const a of actions) {
      if (a.target !== "edge") continue;
      if (
        a.applicableTypes.length === 0 ||
        (context.edgeProperty && a.applicableTypes.includes(context.edgeProperty))
      ) {
        items.push({ kind: "action", id: a.id, label: a.label, databaseLocal: a.databaseLocal });
      }
    }
    return items.sort((a, b) => a.label.localeCompare(b.label));
  }

  // Node or multi-node selection
  const selected = context.nodes;
  if (selected.length === 0) return [];

  // 1. Ontology-driven Expand entries (single node or common legal properties across selection)
  const legalSets = selected.map((node) => {
    const res = resolveEffectiveClass(ontology, getNodeClasses(node));
    if (!res.primaryClass) return new Map<string, ReturnType<typeof getLegalPropertiesForClass>[number]>();
    const props = getLegalPropertiesForClass(ontology, res.primaryClass).filter((p) => p.kind === "object");
    return new Map(props.map((p) => [p.iri, p]));
  });

  if (legalSets.length > 0) {
    const first = legalSets[0]!;
    for (const [iri, prop] of first.entries()) {
      if (legalSets.every((s) => s.has(iri))) {
        items.push({
          kind: "expand",
          id: `expand:${iri}`,
          label: `Expand ${prop.label}`,
          propertyIri: iri,
          disabled: Boolean(prop.unsupportedInMvp),
          disabledReason: prop.unsupportedInMvp
            ? (prop.unsupportedReason ?? "Traversal of relationships that are not stored as edges is not supported yet.")
            : undefined,
        });
      }
    }
  }

  // 2. Type-scoped conceptual actions (intersection across multi-select)
  for (const a of actions) {
    if (a.target !== "node" && a.target !== "selection") continue;
    if (selected.length > 1 && a.target === "node" && a.applicableTypes.length > 0) {
      // Multi-select still applies iff every selected node satisfies applicableTypes
    }
    if (selected.every((n) => nodeMatchesActionTypes(ontology, n, a.applicableTypes))) {
      items.push({
        kind: "action",
        id: a.id,
        label: a.label,
        databaseLocal: a.databaseLocal,
      });
    }
  }

  return items;
}
