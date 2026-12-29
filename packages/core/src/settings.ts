/**
 * What each class and relationship is set to, for an editor to show, and the changes made there.
 * The Rust core says what is set and by which class. A change is a layer over the theme.
 */

import { type OntologyModel } from "./ontology.js";
import { type NodeShape, type ThemeMode } from "./palette.js";
import { type ResolvedColumns } from "./resolve.js";
import { type ClassStyleSpec, type DisplaySpec, type LineStyle, type RelationshipStyleSpec } from "./spec.js";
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
  opacity: StyleSetting<number>;
  labelAttribute: StyleSetting<string | null>;
}

export interface StyleSettings {
  /** By IRI. A class that the ontology lacks is not in here. */
  classes: Record<string, ClassSettings>;
  relationships: Record<string, RelationshipSettings>;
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

interface Styles {
  classes: ClassStyleSpec;
  relationships: RelationshipStyleSpec;
}

/** Whether a layer has a style for a class or relationship. */
export const hasStyle = (layer: SpecLayer, kind: keyof Styles, iri: string): boolean => Object.hasOwn(layer.styles?.[kind] ?? {}, iri);

/** Whether a layer changes nothing. */
export const isEmptyLayer = (layer: SpecLayer): boolean =>
  Object.entries(layer).every(([name, value]) => name === "styles" && Object.values(value ?? {}).every((part: object | null) => Object.keys(part ?? {}).length === 0));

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
