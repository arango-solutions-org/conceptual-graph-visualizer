// The legend's rows. What is on screen and how each class and relationship looks comes from
// the core's legend; the only thing added here is the label the ontology gives an IRI.

import type { Arrow, GraphEdge, LineStyle, NodeShape, OntologyModel, ResolvedLegend } from "@cgv/core";

import type { ResolvedGraph } from "./graph.js";

export interface LegendClassRow {
  iri: string;
  label: string;
  color: string;
  borderColor: string;
  shape: NodeShape;
  /** Null for a class without one. */
  icon: string | null;
  opacity: number;
  /** The class, or a subclass link above it, is a proposal and not yet settled. */
  proposed: boolean;
  confidence: number;
  /** Its instances. Not the node that stands for the class itself. */
  count: number;
  hiddenCount: number;
  /** Whether that node is shown. Null if it is not in the graph. */
  classNode: "shown" | "hidden" | null;
}

export interface LegendRelationshipRow {
  /** Null for edges that name no property. */
  property: string | null;
  label: string;
  color: string;
  width: number;
  lineStyle: LineStyle;
  arrow: Arrow;
  opacity: number;
  count: number;
  hiddenCount: number;
}

export interface LegendRuleRow {
  id: string;
  label: string;
  scope: "node" | "edge";
  count: number;
  color: string | null;
  /** Null for a rule that gives none. */
  icon: string | null;
}

export interface LegendRows {
  classes: LegendClassRow[];
  /** Null when no node on screen is of an unknown class. */
  unknownClass: { color: string; count: number; hiddenCount: number; classes: string[] } | null;
  /** Null when every node on screen asserts a class. */
  noClass: { color: string; count: number; hiddenCount: number } | null;
  relationships: LegendRelationshipRow[];
  rules: LegendRuleRow[];
}

const SUB_CLASS_OF = "http://www.w3.org/2000/01/rdf-schema#subClassOf";
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

export function legendRows(legend: ResolvedLegend, ontology?: OntologyModel | null): LegendRows {
  const classLabels = new Map(ontology?.classes.map((c) => [c.iri, c.label]));
  // A class summary links subclasses, and `typeLinks` instances. No ontology defines these relationships itself.
  const propertyLabels = new Map([[SUB_CLASS_OF, "Subclass of"], [RDF_TYPE, "Type"], ...(ontology?.properties.map((p) => [p.iri, p.label] as const) ?? [])]);
  const some = <T extends { count: number; hiddenCount: number }>(entry: T): T | null =>
    entry.count + entry.hiddenCount > 0 ? entry : null;
  return {
    classes: legend.classes.map((c) => ({
      iri: c.class,
      label: classLabels.get(c.class) || c.class,
      color: c.color,
      borderColor: c.borderColor,
      shape: c.shape,
      icon: c.icon ?? null,
      opacity: c.opacity,
      proposed: c.isProposed,
      confidence: c.confidence,
      count: c.count,
      hiddenCount: c.hiddenCount,
      classNode: c.classNode ?? null,
    })),
    unknownClass: some(legend.unknownClass),
    noClass: some(legend.noClass),
    relationships: legend.relationships.map((r) => ({
      property: r.property,
      label: r.property === null ? "No property" : propertyLabels.get(r.property) || r.property,
      color: r.color,
      width: r.width,
      lineStyle: r.lineStyle,
      arrow: r.arrow ?? "target",
      opacity: r.opacity,
      count: r.count,
      hiddenCount: r.hiddenCount,
    })),
    rules: legend.rules.map((r) => ({
      id: r.id,
      label: r.label || r.id,
      scope: r.scope,
      count: r.count,
      color: r.color ?? null,
      icon: r.icon ?? null,
    })),
  };
}

/** "12", or "12 (3 hidden)" when a rule hid some. Nothing for a class that is there itself, and without instances, unless a rule hides it. */
export function countText(row: { count: number; hiddenCount: number; classNode?: "shown" | "hidden" | null }): string {
  if (row.classNode && row.count + row.hiddenCount === 0) return row.classNode === "hidden" ? "Hidden" : "";
  return row.hiddenCount > 0 ? `${row.count} (${row.hiddenCount} hidden)` : String(row.count);
}

/** The ids of a relationship's edges, without those that a rule hides. `edgeOf` is for a graph whose edges have ids only. */
export function edgesDrawnAs({ view, order, columns }: ResolvedGraph, property: string, edgeOf?: (id: string) => GraphEdge | undefined): string[] {
  return order.edgeOrder.flatMap((at, i) => {
    const edge = view.edges[at]!;
    return !columns.edges.hidden[i] && (edgeOf?.(edge.id) ?? edge).property === property ? [edge.id] : [];
  });
}

/** The ids of the nodes that are drawn as a class, without those that a rule hides and the one that stands for the class. */
export function nodesDrawnAs({ view, order, columns }: ResolvedGraph, iri: string): string[] {
  return order.nodeOrder.flatMap((at, i) => (columns.strings[columns.nodes.resolvedClass[i]!] === iri && !columns.nodes.hidden[i] && view.nodes[at]!.id !== iri ? [view.nodes[at]!.id] : []));
}
