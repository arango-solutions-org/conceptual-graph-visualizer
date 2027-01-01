/**
 * Conceptual Display Specification v1.0 types, resolved visual state contract,
 * and normative three-valued null / partial-hydration predicate semantics.
 */

import { type LayoutAlgorithm } from "./layout.js";
import { type OntologyRef } from "./ontology.js";
import { type NodeShape, type ThemeMode } from "./palette.js";
import { type AttributeState } from "./view.js";

export type LineStyle = "solid" | "dashed" | "dotted";

export type ComparisonOp = "=" | "!=" | ">" | ">=" | "<" | "<=" | "in" | "isNull" | "notNull";

export interface ControlRef {
  $control: string;
}

export interface MissingPolicy {
  policy: "hide" | "show" | "treatAs" | "hideAboveZero" | "notEvaluated";
  value?: unknown;
  style?: string;
  report?: boolean;
}

export interface ClassStyleSpec {
  color?: string;
  borderColor?: string;
  icon?: string;
  shape?: NodeShape;
  size?: number;
  labelAttribute?: string;
  labelMissing?: "omit" | "fallbackId";
  hoverInfoAttributes?: string[];
  opacity?: number;
}

/** The ends of an edge that have a head. */
export type Arrow = "target" | "source" | "both" | "none";

export interface RelationshipStyleSpec {
  color?: string;
  width?: number;
  lineStyle?: LineStyle;
  /** Default `target`. */
  arrow?: Arrow;
  labelAttribute?: string;
  hoverInfoAttributes?: string[];
  opacity?: number;
}

export interface StaticRuleCondition {
  property: string;
  op: ComparisonOp;
  value?: unknown;
  missing?: MissingPolicy;
}

export interface StaticRuleApply {
  color?: string;
  borderColor?: string;
  icon?: string;
  shape?: NodeShape;
  size?: number;
  width?: number;
  lineStyle?: LineStyle;
  opacity?: number;
  labelAttribute?: string;
  mode?: "set" | "modulate";
  modulate?: { mix: string; amount: number };
}

export interface StaticRuleSpec {
  id: string;
  label: string;
  scope: "node" | "edge";
  /** For a node, a class, with those below it. For an edge, the relationship it stands for. */
  class?: string;
  /** Rules run from low to high, and the last that sets something wins. Default 10. */
  priority?: number;
  /** False turns the rule off, and leaves it in the spec. */
  enabled?: boolean;
  /** Without a `value`, where the comparison needs one, the rule does nothing. */
  when: StaticRuleCondition;
  apply: StaticRuleApply;
}

export interface DisplaySpec {
  $schema?: string;
  specVersion: "1.0";
  id: string;
  label?: string;
  description?: string;
  ontologyRef: OntologyRef;
  palette?: {
    theme?: ThemeMode;
    mode?: "treeColors" | "categorical";
    seed?: number;
    semantic?: Record<string, string>;
  };
  /** Colours are `#rrggbb` or `#rgb`, or `semantic.<role>` for one of `palette.semantic` or of the theme. */
  styles: {
    classes?: Record<string, ClassStyleSpec>;
    relationships?: Record<string, RelationshipStyleSpec>;
    rules?: StaticRuleSpec[];
    defaults?: {
      nodeColor?: string;
      nodeSize?: number;
      /**
       * Draws a node larger the more edges it has: the size its class and rules give it, times
       * `1 + factor * sqrt(degree)`, and at most times `max`. Defaults: factor 0.25, max 3.
       */
      nodeSizeByDegree?: { factor?: number; max?: number };
      edgeColor?: string;
      edgeWidth?: number;
      unknownClassColor?: string;
      partialAttributeStyle?: "notEvaluated" | "muted";
    };
  };
  layout?: {
    algorithm?: LayoutAlgorithm;
    seed?: number;
    policy?: "frozen" | "reflow";
  };
  /** Forward-compatible slots: their syntax is validated, and nothing executes them yet. */
  bindings?: unknown[];
  analytics?: unknown[];
  composition?: Record<string, unknown>;
  layers?: Array<{ id: string; kind: "graph" | "classSummary" | "hullOverlay" | "map"; visible?: boolean }>;
  legend?: { generated?: boolean; position?: "top-left" | "top-right" | "bottom-left" | "bottom-right" };
  describe?: { generated?: boolean; grammar?: string };
}

/** A property shown on hover, and its value. `state` is there for a value that was not read in full. */
export interface HoverRow {
  property: string;
  value: unknown;
  state?: "partial";
}

export interface ResolvedNodeVisual {
  id: string;
  color: string;
  borderColor: string;
  shape: NodeShape;
  icon?: string;
  size: number;
  opacity: number;
  hidden: boolean;
  label: string;
  /** The properties that its class shows on hover, in the order of the setting. */
  hoverInfo: HoverRow[];
  resolvedClass: string | null;
  status: "evaluated" | "not-evaluated" | "partial";
  isProposed: boolean;
  confidence: number;
  x: number;
  y: number;
}

export interface ResolvedEdgeVisual {
  id: string;
  source: string;
  target: string;
  color: string;
  width: number;
  lineStyle: LineStyle;
  /** Left out for a head at the target. */
  arrow?: Arrow;
  opacity: number;
  hidden: boolean;
  label: string;
  status: "evaluated" | "not-evaluated" | "partial";
}

/**
 * What the picture means: the classes, relationships and rules that are on screen. A class or
 * relationship is listed with the look it has before any rule runs. A renderer shows this; it
 * never works it out from the nodes. `count` is how many are shown, `hiddenCount` how many a
 * rule hid. For a class, neither counts the node that stands for the class itself.
 */
export interface ResolvedLegend {
  /** By class IRI, in code-point order. */
  classes: Array<{
    class: string;
    color: string;
    borderColor: string;
    shape: NodeShape;
    icon?: string;
    opacity: number;
    isProposed: boolean;
    confidence: number;
    count: number;
    hiddenCount: number;
    /** Set if the node that stands for the class itself is there, as in a class summary. */
    classNode?: "shown" | "hidden";
  }>;
  /** Nodes that assert only classes the ontology does not have, and the IRIs they assert. */
  unknownClass: { color: string; count: number; hiddenCount: number; classes: string[] };
  /** Nodes that assert no class. */
  noClass: { color: string; count: number; hiddenCount: number };
  /** By property, in code-point order. Edges without a property come first, as `null`. */
  relationships: Array<{
    property: string | null;
    color: string;
    width: number;
    lineStyle: LineStyle;
    /** Left out for a head at the target. */
    arrow?: Arrow;
    opacity: number;
    count: number;
    hiddenCount: number;
  }>;
  /** The rules that changed at least one node or edge, in the order they run. */
  rules: Array<{
    id: string;
    label?: string;
    scope: "node" | "edge";
    /** How many nodes or edges the rule changed. */
    count: number;
    /** The colour the rule sets or mixes in, when it changes colour. */
    color?: string;
    /** The icon the rule gives, when it gives one. */
    icon?: string;
  }>;
}

export interface ResolvedVisualState {
  specId: string;
  theme: ThemeMode;
  abstractionLevel: "classSummary" | "instance";
  /** Canonically ordered by conceptual node id (never physical arrival order). */
  nodes: Record<string, ResolvedNodeVisual>;
  /** Canonically ordered by conceptual edge id. */
  edges: Record<string, ResolvedEdgeVisual>;
  diagnostics: {
    unknownClassNodeCount: number;
    partialAttributeNodeCount: number;
    ambiguousPrecedenceNodeCount: number;
    missingPolicyAffectedCount: number;
  };
  legend: ResolvedLegend;
}

export function isControlRef(val: unknown): val is ControlRef {
  return (
    typeof val === "object" &&
    val !== null &&
    "$control" in val &&
    typeof (val as Record<string, unknown>).$control === "string"
  );
}
