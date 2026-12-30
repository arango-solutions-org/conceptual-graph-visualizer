/**
 * Themes: a named, saved look for an ontology, and the layers that a look is made of.
 * What a theme may hold and how layers go together is decided in the Rust core. This is the typed
 * call to it, and the place where themes are kept.
 */

import { type OntologyModel } from "./ontology.js";
import { type StoredQuery } from "./queries.js";
import { type DisplaySpec } from "./spec.js";
import { type ValidationDiagnostic } from "./validate.js";
import { call } from "./wasm.js";

/** One theme, as it is saved and as a file. Its id, name, description and ontology are its spec's. */
export interface Theme {
  themeVersion: "1.0";
  /** A display spec without a layout: a theme moves no nodes. */
  spec: Omit<DisplaySpec, "layout">;
  /** Saved queries that go with it. They are no part of the look. */
  queries?: StoredQuery[];
}

/** One layer of a look: a display spec, or any part of one. */
export type SpecLayer = Partial<Omit<DisplaySpec, "styles">> & {
  styles?: DisplaySpec["styles"];
  /** The ids of rules in the layers below that are to go. It is no part of the result. */
  withoutRules?: string[];
  /**
   * The ids of rules, of this layer and those below, in the order they are to run. One that is not named
   * runs after the one before it. No part of the result.
   */
  ruleOrder?: string[];
};

export interface OpenedTheme {
  /** What to draw with. Null if there are errors. */
  spec: Theme["spec"] | null;
  /** Those of the theme that have an IRI of their own and a Turtle text. Not there if there are none. */
  queries?: StoredQuery[];
  /** Parts that this ontology has no place for, such as the style of a class it lacks. The theme keeps them. */
  setAside: ValidationDiagnostic[];
  errors: ValidationDiagnostic[];
  warnings: ValidationDiagnostic[];
}

/** What an ontology says of its look. */
export interface OntologyLook {
  /** The layer between your own spec and the theme. It has no styles if the ontology carries none. */
  layer: SpecLayer;
  /** Parts that cannot be used, by their place in the ontology model, and why. The rest is in `layer`. */
  setAside: ValidationDiagnostic[];
  warnings: ValidationDiagnostic[];
}

/** The class styles, relationship styles and rules that an ontology carries, for `layerSpecs`. */
export function ontologyLook(ontology: OntologyModel): OntologyLook {
  return call("ontologyLook", { ontology });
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
 * layer that has it wins, on the class or on one above it. Rules run layer by layer, and one with the
 * id of an earlier rule replaces it in its place.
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

/** The theme with a saved query in the place of the one with its IRI, or as a new one. */
export function withQuery(theme: Theme, { iri, turtle }: StoredQuery): Theme {
  const queries = queriesOf(theme);
  const at = queries.findIndex((each) => isObject(each) && each.iri === iri);
  return { ...theme, queries: at < 0 ? [...queries, { iri, turtle }] : queries.with(at, { iri, turtle }) };
}

/** The theme without the saved query that has this IRI. */
export function withoutQuery(theme: Theme, iri: string): Theme {
  return withQueriesOf(theme, { queries: queriesOf(theme).filter((each) => !isObject(each) || each.iri !== iri) });
}

/** The theme with the saved queries of another form of it, and none of its own. */
export function withQueriesOf(theme: Theme, { queries }: Pick<Theme, "queries">): Theme {
  const { queries: _, ...rest } = theme;
  return !queries || (Array.isArray(queries) && queries.length === 0) ? rest : { ...rest, queries };
}

/** All that is in the list, which need not have been checked yet. */
function queriesOf(theme: Theme): StoredQuery[] {
  const queries = theme.queries ?? [];
  // Not taken for none, or a save would write over what is there.
  if (!Array.isArray(queries)) throw new Error("The saved queries of this theme cannot be read.");
  return queries;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const isTheme = (value: unknown): value is Theme => isObject(value) && isObject(value.spec) && typeof value.spec.id === "string";

/** The name to show for a theme, which need not have been checked yet. */
export const themeName = ({ spec: { label, id } }: Theme): string => (typeof label === "string" && label ? label : id);

/** An id that no other theme, rule or query has. */
export const freshId = (of: "theme" | "rule" | "query"): string => `${of}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** The same theme as a new one: with an id of its own, and a name if one is given. */
export function copyTheme(theme: Theme, named?: { label: string; description?: string }): Theme {
  return nameTheme({ ...theme, spec: { ...theme.spec, id: freshId("theme") } }, named);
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
    if (!isObject(saved) || !Array.isArray(saved.themes) || !saved.themes.every(isTheme)) {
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

/** Changes to a theme that are not saved. */
export interface ThemeDraft {
  /** What they were made on. */
  theme: Theme;
  edits: SpecLayer;
  /** `theme` is not the saved one, but an earlier form that an undo went back to. */
  behind: boolean;
}

/** Where changes that are not saved wait for the next visit, by the id of the ontology. For one person. */
export interface ThemeDrafts {
  read(ontologyId: string): ThemeDraft | null;
  /** Null takes away what is there. */
  write(ontologyId: string, draft: ThemeDraft | null): void;
}

/** Keeps them in the browser's `localStorage`. */
export function browserDrafts(storage: TextStorage & Pick<Storage, "removeItem">, prefix = "cgv-theme-draft:"): ThemeDrafts {
  return {
    read: (ontologyId) => {
      const text = storage.getItem(prefix + ontologyId);
      if (text === null) return null;
      let draft: unknown;
      try {
        draft = JSON.parse(text);
      } catch {
        draft = null;
      }
      if (!isObject(draft) || !isTheme(draft.theme) || !isObject(draft.edits)) throw new Error("The changes that were not saved cannot be read.");
      return { theme: draft.theme, edits: draft.edits as SpecLayer, behind: draft.behind === true };
    },
    write: (ontologyId, draft) => {
      if (draft) storage.setItem(prefix + ontologyId, JSON.stringify(draft));
      else storage.removeItem(prefix + ontologyId);
    },
  };
}
