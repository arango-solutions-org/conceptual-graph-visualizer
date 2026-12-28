// The themes there are for an ontology, and the one in use. What a theme may hold and how it is
// opened is the core's `openTheme`. Where themes are kept is the host's `ThemeStore`.

import { copyTheme, nameTheme, openTheme, themeName, type OntologyModel, type OpenedTheme, type SavedThemes, type Theme, type ThemeStore } from "@cgv/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useCoreReady } from "./core.js";

export interface ThemesInput {
  ontology: OntologyModel;
  /**
   * Themes that come with the page. They can be copied, and not changed. There is at least one, and
   * the first is used until another is chosen.
   */
  provided: readonly [Theme, ...Theme[]];
  /** Keep the same object between renders: a new one is read again. */
  store: ThemeStore;
}

export interface ThemeEntry {
  id: string;
  name: string;
  theme: Theme;
  /** It comes with the page, and cannot be changed or deleted. */
  provided: boolean;
}

export interface ThemeName {
  label: string;
  description?: string;
}

export interface Themes {
  /** True until the saved themes have been read, and with them the default. */
  loading: boolean;
  /** Those that come with the page, then the saved ones by name. */
  all: ThemeEntry[];
  current: ThemeEntry;
  /** The current theme as this ontology takes it. Lay its `spec` over your own with `layerSpecs`. */
  opened: OpenedTheme | null;
  /** The theme that is used first, or null for the first of `provided`. */
  defaultId: string | null;
  /** Why the last of the calls below did nothing. */
  problem: string | null;
  /** Uses a theme. One with errors is not used, and false comes back. */
  choose: (id: string) => boolean;
  /** Saves the current theme under a new name, and uses that one. */
  copy: (name: ThemeName) => Promise<boolean>;
  rename: (id: string, name: ThemeName) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  setDefault: (id: string | null) => Promise<boolean>;
  /** Saves the theme in the text of a file, and uses it. It never takes the place of another. */
  add: (text: string) => Promise<boolean>;
}

const whyNot = (name: string, { errors }: OpenedTheme): string => {
  const { path, message } = errors[0]!;
  return `"${name}" cannot be used. ${message}${path && !path.endsWith("/themeVersion") ? ` (${path})` : ""}`;
};

const messageOf = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown));

export function useThemes({ ontology, provided, store }: ThemesInput): Themes {
  const ready = useCoreReady();
  const about = ontology.ref.ontology_id;
  /** What a store has for an ontology. That of another one than the host now asks for does not count. */
  const [read, setRead] = useState<{ about: string; store: ThemeStore; themes: SavedThemes } | null>(null);
  const saved = read && read.about === about && read.store === store ? read.themes : null;
  const wanted = useRef({ about, store });
  wanted.current = { about, store };
  /** One change at a time, so that the last list read has all of them. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [chosen, setChosen] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const all = useMemo<ThemeEntry[]>(() => {
    const entry = (theme: Theme, isProvided: boolean): ThemeEntry => ({ id: theme.spec.id, name: themeName(theme), theme, provided: isProvided });
    const own = (saved?.themes ?? []).map((theme) => entry(theme, false)).sort((a, b) => a.name.localeCompare(b.name));
    return [...provided.map((theme) => entry(theme, true)), ...own];
  }, [provided, saved]);
  const current = all.find((each) => each.id === chosen) ?? all[0]!;
  const opened = useMemo(() => (ready ? openTheme(current.theme, ontology) : null), [ready, current.theme, ontology]);

  useEffect(() => {
    if (!ready) return;
    let gone = false;
    setRead(null);
    setChosen(null);
    setProblem(null);
    store.list(about).then(
      (found) => {
        if (gone) return;
        const first = [...provided, ...found.themes].find((theme) => theme.spec.id === found.defaultId);
        const as = first && openTheme(first, ontology);
        if (first && as?.spec) setChosen(first.spec.id);
        else if (first && as) setProblem(whyNot(themeName(first), as));
        setRead({ about, store, themes: found });
      },
      (thrown: unknown) => {
        if (gone) return;
        setProblem(messageOf(thrown));
        setRead({ about, store, themes: { themes: [], defaultId: null } });
      },
    );
    return () => { gone = true; };
  }, [ready, store, about, ontology, provided]);

  const choose = useCallback((id: string): boolean => {
    const entry = all.find((each) => each.id === id);
    if (!entry) return false;
    const as = openTheme(entry.theme, ontology);
    setProblem(as.spec ? null : whyNot(entry.name, as));
    if (as.spec) setChosen(id);
    return as.spec !== null;
  }, [all, ontology]);

  /** Changes the store and reads it again. */
  const change = useCallback((to: () => Promise<void>, use?: string): Promise<boolean> => {
    const isWanted = () => wanted.current.about === about && wanted.current.store === store;
    const next = queue.current.then(async () => {
      try {
        await to();
        const themes = await store.list(about);
        if (isWanted()) {
          setRead({ about, store, themes });
          if (use !== undefined) setChosen(use);
          setProblem(null);
        }
        return true;
      } catch (thrown) {
        if (isWanted()) setProblem(messageOf(thrown));
        return false;
      }
    });
    queue.current = next;
    return next;
  }, [store, about]);

  const copy = useCallback((name: ThemeName) => {
    const theme = copyTheme(current.theme, name);
    return change(() => store.put(about, theme), theme.spec.id);
  }, [current.theme, change, store, about]);

  const own = useCallback((id: string) => all.find((each) => each.id === id && !each.provided), [all]);
  const rename = useCallback(async (id: string, name: ThemeName) => {
    const theme = own(id)?.theme;
    return theme !== undefined && change(() => store.put(about, nameTheme(theme, name)));
  }, [own, change, store, about]);
  const remove = useCallback(async (id: string) => own(id) !== undefined && change(() => store.remove(about, id)), [own, change, store, about]);
  const setDefault = useCallback((id: string | null) => change(() => store.setDefault(about, id)), [change, store, about]);

  const add = useCallback(async (text: string) => {
    let given: unknown;
    try {
      given = JSON.parse(text);
    } catch {
      setProblem("This file is not a theme. It is not JSON.");
      return false;
    }
    const as = openTheme(given, ontology);
    if (!as.spec) {
      setProblem(whyNot((given as Partial<Theme> | null)?.spec?.label || "This file", as));
      return false;
    }
    const whole = given as Theme;
    const theme = all.some((each) => each.id === whole.spec.id) ? copyTheme(whole) : whole;
    return change(() => store.put(about, theme), theme.spec.id);
  }, [all, ontology, change, store, about]);

  return {
    loading: saved === null, all, current, opened, defaultId: saved?.defaultId ?? null, problem,
    choose, copy, rename, remove, setDefault, add,
  };
}
