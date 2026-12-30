/**
 * What each class and relationship is set to, for an editor to show, and the changes made there.
 * The Rust core says what is set and by which class. A change is a layer over the theme.
 */

import { type OntologyModel } from "./ontology.js";
import { type NodeShape, type ThemeMode } from "./palette.js";
import { type ResolvedColumns } from "./resolve.js";
import { type Arrow, type ClassStyleSpec, type ComparisonOp, type DisplaySpec, type LineStyle, type RelationshipStyleSpec, type StaticRuleSpec } from "./spec.js";
import { type SpecLayer } from "./theme.js";
import { call } from "./wasm.js";

export interface StyleSetting<T> {
  /** As it is drawn. A color is `#rrggbb` if it can be read. */
  value: T;
  /** The class or relationship whose style has it. Without one, it is chosen automatically. */
  from?: string;
}

export interface ClassSettings {
  color: StyleSetting<string>;
  borderColor: StyleSetting<string>;
  icon: StyleSetting<string | null>;
  shape: StyleSetting<NodeShape>;
  size: StyleSetting<number>;
  opacity: StyleSetting<number>;
  /** Null if nodes go by the name that the source gives them. */
  labelAttribute: StyleSetting<string | null>;
  hoverInfoAttributes: StyleSetting<string[]>;
}

export interface RelationshipSettings {
  color: StyleSetting<string>;
  width: StyleSetting<number>;
  lineStyle: StyleSetting<LineStyle>;
  arrow: StyleSetting<Arrow>;
  opacity: StyleSetting<number>;
  labelAttribute: StyleSetting<string | null>;
}

export interface StyleSettings {
  /** By IRI. A class that the ontology lacks is not in here. */
  classes: Record<string, ClassSettings>;
  relationships: Record<string, RelationshipSettings>;
  /** Every rule in the order they run, with those that are off. */
  rules: RuleSettings[];
}

export interface RuleSettings {
  /** As it is in the spec. */
  rule: StaticRuleSpec;
  /** The color that it sets or mixes in. A color is `#rrggbb` if it can be read. */
  color?: string;
  /** The color that it gives the border of a node. */
  borderColor?: string;
}

/**
 * The settings of some classes and relationships as `spec` draws them, before any rule. Give the
 * `theme` and `abstractionLevel` of the graph's columns.
 */
export function styleSettings(
  spec: DisplaySpec,
  ontology: OntologyModel,
  asked: { theme?: ThemeMode; abstractionLevel?: ResolvedColumns["abstractionLevel"]; classes?: readonly string[]; relationships?: readonly string[] },
): StyleSettings {
  return call("styleSettings", { spec, ontology, ...asked });
}

/** A property that a rule can test. */
export interface RuleTerm {
  property: string;
  label: string;
  /** `any` if the ontology does not say. */
  kind: "number" | "boolean" | "text" | "any";
  /** A rule has to say what happens without a value, in `when.missing`. */
  nullable: boolean;
  /** The comparisons that its values allow. */
  ops: ComparisonOp[];
}

/**
 * What a rule for the nodes of a class can test, or, without one, a rule for any node or edge. No
 * ontology says which properties the edges of a relationship have.
 */
export function ruleTerms(ontology: OntologyModel, classIri?: string): RuleTerm[] {
  return call("ruleTerms", { ontology, ...(classIri === undefined ? {} : { classIri }) });
}

interface Styles {
  classes: ClassStyleSpec;
  relationships: RelationshipStyleSpec;
}

/** Whether a layer has a style for a class or relationship. */
export const hasStyle = (layer: SpecLayer, kind: keyof Styles, iri: string): boolean => Object.hasOwn(layer.styles?.[kind] ?? {}, iri);

/** Whether a layer changes nothing. */
export const isEmptyLayer = (layer: SpecLayer): boolean =>
  Object.entries(layer).every(([name, value]) =>
    (name === "styles" && Object.values(value ?? {}).every((part: object | null) => Object.keys(part ?? {}).length === 0)) || ((name === "withoutRules" || name === "ruleOrder") && (value as string[]).length === 0));

/**
 * A layer with some settings of a class or relationship changed, and the rest as they were. Null
 * takes all of its settings out, which goes back to what the layers below say.
 */
export function editStyle<K extends keyof Styles>(layer: SpecLayer, kind: K, iri: string, settings: Styles[K] | null): SpecLayer {
  const { [iri]: was, ...others } = (layer.styles?.[kind] ?? {}) as Record<string, Styles[K]>;
  const styles = { ...layer.styles, [kind]: settings === null ? others : { ...others, [iri]: { ...was, ...settings } } };
  const next = { ...layer, styles };
  return isEmptyLayer(next) ? {} : next;
}

/** Whether a layer changes, adds, moves or takes out rules. */
export const hasRules = ({ styles, withoutRules, ruleOrder }: SpecLayer): boolean => [styles?.rules, withoutRules, ruleOrder].some((list) => (list?.length ?? 0) > 0);

/** Whether two rules do the same. Where they run is not looked at. */
export function isSameRule(one: StaticRuleSpec, other: StaticRuleSpec): boolean {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(sorted)
    : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, each]) => [name, sorted(each)]))
    : value;
  const [a, b] = [one, other].map(({ priority: _, enabled, ...rule }) => JSON.stringify(sorted({ ...rule, enabled: enabled !== false })));
  return a === b;
}

/**
 * A layer with other rules. `was` is every rule as they run now, from `styleSettings` of a spec with
 * the layer in it, and `next` is every rule as they are to run, the unchanged ones as the same objects.
 * The layer has those that changed, and the order. Null takes out what the layer says of rules, which
 * goes back to those of the layers below.
 */
export function editRules(layer: SpecLayer, was: readonly StaticRuleSpec[], next: readonly StaticRuleSpec[] | null): SpecLayer {
  const { withoutRules = [], ruleOrder: _, ...others } = layer;
  const { rules = [], ...styles } = layer.styles ?? {};
  if (!next) {
    const after = { ...others, styles };
    return isEmptyLayer(after) ? {} : after;
  }
  if (next.length === was.length && next.every((rule, i) => rule === was[i])) return layer;
  const [here, before, kept] = [new Set(rules.map(({ id }) => id)), new Set(was), new Set(next.map(({ id }) => id))];
  const changed = next.filter((rule) => here.has(rule.id) || !before.has(rule)).map(({ priority: _, ...rule }) => rule);
  const gone = [...new Set([...withoutRules, ...was.map(({ id }) => id)])].filter((id) => !kept.has(id));
  return { ...others, styles: { ...styles, ...(changed.length > 0 ? { rules: changed } : {}) }, ...(gone.length > 0 ? { withoutRules: gone } : {}), ruleOrder: [...kept] };
}
