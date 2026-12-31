/**
 * Type-scoped conceptual Action model, and what a menu offers for a selection. The rule lives in the
 * Rust core; `buildContextMenu` is a typed call.
 * `permissionRef` and `auditTag` are reserved slots: carried, not interpreted here.
 */

import type { OntologyModel } from "./ontology.js";
import type { GraphEdge, GraphNode } from "./view.js";
import { call } from "./wasm.js";

/** One of the two nodes that an edge links. */
export type EdgeEnd = "source" | "target";

/** Stands for the empty canvas in the `applicableTypes` of an action. */
export const CANVAS = "https://arango.ai/ns/conceptual-graph-visualizer#Canvas";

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
  /**
   * Conceptual class IRIs (Fresnel subclass matching applies), for an edge its properties, and for the canvas the
   * ontology's own IRI or `CANVAS`. Empty list = any element of target.
   */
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
  /** What it asks for. One with a `classIri` takes an instance of that class, such as the selected node, or with an `end` the node there of an edge. One with a `property` takes the value there of what is selected, written as its `type`. */
  parameters?: ReadonlyArray<{ name: string; type: string; classIri?: string; required?: boolean; end?: EdgeEnd; property?: string }>;
  /** Reserved: a permission reference and an audit tag. */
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
  /** Of an action: the parameter that takes the selected node. It runs once for each node. */
  nodeInput?: string;
  /** Of an action on an edge: the parameters that take the nodes at its ends. */
  edgeInputs?: Partial<Record<EdgeEnd, string>>;
  /**
   * Of an action: what each selected node in turn, or the edge, gives its parameters, by name. Null for one that is
   * left out, because it is optional and is known to have no value there. The reader is asked for none of these.
   */
  values?: Array<Record<string, string | null>>;
}

/** What a menu is for: the empty canvas, one or several selected nodes, or an edge. */
export type ContextMenuContext =
  | { target: "canvas" }
  | { target: "node"; nodes: readonly GraphNode[] }
  | { target: "edge"; edgeProperty?: string; /** The nodes that it links, for the actions that take them. */ ends?: Record<EdgeEnd, GraphNode>; attributes?: GraphEdge["attributes"]; attributeState?: GraphEdge["attributeState"] };

/**
 * What the ontology and the declared actions allow for the current selection. For nodes: an entry
 * for each relationship to expand along, then the actions for their classes. Several nodes get what
 * all of them allow. For an edge or the canvas: its actions, by label. An action that the selection cannot
 * fill is `disabled`.
 */
export function buildContextMenu(
  ontology: OntologyModel,
  actions: readonly ConceptualActionDef[],
  context: ContextMenuContext
): ContextMenuItem[] {
  // Only what the rule reads: a selection can be large, and of its values only a few play a part.
  const wanted = new Set(actions.flatMap(({ parameters = [] }) => parameters.flatMap(({ property }) => property ?? [])));
  const some = <T>(all: Record<string, T> | undefined) => Object.fromEntries(Object.entries(all ?? {}).filter(([name]) => wanted.has(name)));
  const held = ({ attributes, attributeState }: Pick<GraphNode, "attributes" | "attributeState">) => (wanted.size > 0 ? { attributes: some(attributes), attributeState: some(attributeState) } : {});
  const kind = (node: GraphNode) => ({ class: node.class, classes: node.classes, ...held(node), ...(wanted.size > 0 && node.locator ? { locator: { keys: some(node.locator.keys) } } : {}) });
  return call("contextMenu", {
    ontology,
    actions: actions.map(({ id, label, target, applicableTypes, databaseLocal, parameters }) => ({ id, label, target, applicableTypes, databaseLocal, parameters: parameters ?? [] })),
    context: context.target === "node"
      ? { target: "node", nodes: context.nodes.map(kind) }
      : context.target === "edge" ? { target: "edge", edgeProperty: context.edgeProperty, ...(context.ends ? { ends: { source: kind(context.ends.source), target: kind(context.ends.target) } } : {}), ...held(context) }
      : context,
  });
}
