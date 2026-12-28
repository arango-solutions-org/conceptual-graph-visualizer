/**
 * Themes: a named, saved look for an ontology, and the layers that a look is made of.
 * What a theme may hold and how layers go together is decided in the Rust core. This is the typed
 * call to it, and the place where themes are kept.
 */

import { type OntologyModel } from "./ontology.js";
import { type DisplaySpec } from "./spec.js";
import { type ValidationDiagnostic } from "./validate.js";
import { call } from "./wasm.js";

/** One theme, as it is saved and as a file. Its id, name, description and ontology are its spec's. */
export interface Theme {
  themeVersion: "1.0";
  /** A display spec without a layout: a theme moves no nodes. */
  spec: Omit<DisplaySpec, "layout">;
}

/** One layer of a look: a display spec, or any part of one. */
export type SpecLayer = Partial<Omit<DisplaySpec, "styles">> & { styles?: DisplaySpec["styles"] };

export interface OpenedTheme {
  /** What to draw with. Null if there are errors. */
  spec: Theme["spec"] | null;
  /** Parts that this ontology has no place for, such as the style of a class it lacks. The theme keeps them. */
  setAside: ValidationDiagnostic[];
  errors: ValidationDiagnostic[];
  warnings: ValidationDiagnostic[];
}

/**
 * Checks a theme, of any origin, against an ontology that need not be the version it was made
 * for. Draw with the `spec` of the answer, not with the theme's own.
 */
export function openTheme(theme: unknown, ontology: OntologyModel): OpenedTheme {
  return call("openTheme", { theme: theme ?? null, ontology });
}

/**
 * One spec that looks as the layers do. The first lies at the bottom: what the host sets, then
 * what the ontology carries, the theme, and unsaved edits. For each setting of a class the last
 * layer that has it wins, on the class or on one above it. Rules run layer by layer.
 *
 * The first layer has what a spec must have. Folding edits into a theme's spec saves them.
 */
export function layerSpecs(layers: readonly [DisplaySpec, ...SpecLayer[]], ontology: OntologyModel): DisplaySpec;
export function layerSpecs(layers: readonly [Theme["spec"], ...SpecLayer[]], ontology: OntologyModel): Theme["spec"];
export function layerSpecs(layers: readonly SpecLayer[], ontology: OntologyModel): SpecLayer {
  return call("layerSpecs", { layers, ontology });
}

/** The themes saved for one ontology. */
export interface SavedThemes {
  themes: Theme[];
  /** The theme to start with, which may be one that the host provides. Null for none. */
  defaultId: string | null;
}

/**
 * Where themes are kept, by the id of the ontology. Give your own to share themes in a team. Saving
 * writes here only, never the ontology or the data.
 */
export interface ThemeStore {
  list(ontologyId: string): Promise<SavedThemes>;
  /** Saves a theme in the place of one with its id, or as a new one. */
  put(ontologyId: string, theme: Theme): Promise<void>;
  /** Also clears the default if it was this theme. */
  remove(ontologyId: string, id: string): Promise<void>;
  setDefault(ontologyId: string, id: string | null): Promise<void>;
}

/** With a theme in the place of the one that has its id, or as a new one. */
export function withTheme({ themes, defaultId }: SavedThemes, theme: Theme): SavedThemes {
  const at = themes.findIndex((each) => each.spec.id === theme.spec.id);
  return { themes: at < 0 ? [...themes, theme] : themes.with(at, theme), defaultId };
}

/** Without a theme, which is no longer the default either. */
export function withoutTheme({ themes, defaultId }: SavedThemes, id: string): SavedThemes {
  return { themes: themes.filter((each) => each.spec.id !== id), defaultId: defaultId === id ? null : defaultId };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The name to show for a theme. */
export const themeName = (theme: Theme): string => theme.spec.label || theme.spec.id;

const freshId = (): string => `theme-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** The same theme as a new one: with an id of its own, and a name if one is given. */
export function copyTheme(theme: Theme, named?: { label: string; description?: string }): Theme {
  return nameTheme({ ...theme, spec: { ...theme.spec, id: freshId() } }, named);
}

/** The theme with another name and description. An empty description is none. */
export function nameTheme(theme: Theme, named?: { label: string; description?: string }): Theme {
  if (!named) return theme;
  const { description: _, ...spec } = theme.spec;
  return { ...theme, spec: { ...spec, label: named.label, ...(named.description ? { description: named.description } : {}) } };
}

/** What `browserThemes` needs of a `Storage`. */
export interface TextStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Keeps themes in the browser's `localStorage`. They stay on this device, for this site. */
export function browserThemes(storage: TextStorage, prefix = "cgv-themes:"): ThemeStore {
  const read = (ontologyId: string): SavedThemes => {
    const text = storage.getItem(prefix + ontologyId);
    if (text === null) return { themes: [], defaultId: null };
    let saved: unknown;
    try {
      saved = JSON.parse(text);
    } catch {
      saved = null;
    }
    // Not taken for none, or the next save would write over them.
    if (!isObject(saved) || !Array.isArray(saved.themes) || !saved.themes.every((theme) => isObject(theme) && isObject(theme.spec) && typeof theme.spec.id === "string")) {
      throw new Error("The saved themes cannot be read.");
    }
    return { themes: saved.themes as Theme[], defaultId: typeof saved.defaultId === "string" ? saved.defaultId : null };
  };
  const change = async (ontologyId: string, to: (saved: SavedThemes) => SavedThemes) => storage.setItem(prefix + ontologyId, JSON.stringify(to(read(ontologyId))));
  return {
    list: async (ontologyId) => read(ontologyId),
    put: (ontologyId, theme) => change(ontologyId, (saved) => withTheme(saved, theme)),
    remove: (ontologyId, id) => change(ontologyId, (saved) => withoutTheme(saved, id)),
    setDefault: (ontologyId, id) => change(ontologyId, ({ themes }) => ({ themes, defaultId: id })),
  };
}
