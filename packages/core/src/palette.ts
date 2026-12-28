/**
 * Deterministic HCL Tree Colors hierarchical palette (Tennekes & de Jonge, IEEE TVCG 2014):
 * subtree hue partitions with gaps, chroma and luminance by depth and re-solved per theme,
 * paired with shapes so colour is never the sole encoding. The rules live in the Rust core;
 * this is the typed call.
 */

import { type OntologyModel } from "./ontology.js";
import { call } from "./wasm.js";

/** `arango` is the Arango colours on a light page, `arangoDark` the same on a dark one. */
export type ThemeMode = "light" | "dark" | "arango" | "arangoDark";
export type NodeShape = "circle" | "square" | "diamond" | "hexagon" | "triangle";

/**
 * The names a style's `icon` can have, in order. "none", which is not among them, means no icon.
 * A class that no style gives an icon gets the one that its name calls for, if there is one.
 */
export function iconNames(): string[] {
  return call<string[]>("iconNames", {});
}

export interface DerivedClassAppearance {
  color: string;
  borderColor: string;
  shape: NodeShape;
  hue: number;
  depth: number;
}

/**
 * Assigns every class of the ontology a colour, border colour and shape, from a spanning
 * tree of the class DAG (highest-confidence, then smallest-IRI parent per class).
 */
export function computeTreeColorsPalette(
  ontology: OntologyModel,
  theme: ThemeMode = "dark"
): Map<string, DerivedClassAppearance> {
  return new Map(Object.entries(call<Record<string, DerivedClassAppearance>>("treeColorsPalette", { ontology, theme })));
}
