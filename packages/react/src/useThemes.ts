// The themes there are for an ontology, and the one in use. What a theme may hold and how it is
// opened is the core's `openTheme`. Where themes are kept is the host's `ThemeStore`.

import { copyTheme, nameTheme, openTheme, themeName, withoutTheme, withTheme, type OntologyModel, type OpenedTheme, type SavedThemes, type Theme, type ThemeStore } from "@cgv/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useCoreReady } from "./core.js";

export interface ThemesInput {
  ontology: OntologyModel;
  /**
   * Themes that come with the page. They can be copied, and not changed. There is at least one, and
   * the first is used until another is chosen. Keep the same objects between renders, or each
   * render draws the graph again.
   */
  provided: readonly [Theme, ...Theme[]];
  /** Keep the same object between renders: what a new one has is read again. */
  store: ThemeStore;
}

export interface ThemeEntry {
  id: string;
  name: string;
  theme: Theme;
  /** It comes with the page, and cannot be changed or deleted. */
  provided: boolean;
  /** It is no longer saved, and only in use since an undo brought it back. A copy can be saved. */
  deleted: boolean;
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
  const [chosen, setChosen] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** As the host gave them last, for what runs later. */
  const now = useRef({ about, store, ontology, provided });
  now.current = { about, store, ontology, provided };
  /** Themes that were in use. One that is deleted since can come back with an undo. */
  const used = useRef(new Map<string, Theme>());
  const use = useCallback((theme: Theme) => {
    used.current.set(theme.spec.id, theme);
    setChosen(theme.spec.id);
  }, []);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const all = useMemo<ThemeEntry[]>(() => {
    const entry = (theme: Theme, kind: Partial<ThemeEntry> = {}): ThemeEntry => ({ id: theme.spec.id, name: themeName(theme), theme, provided: false, deleted: false, ...kind });
    const own = (saved?.themes ?? []).map((theme) => entry(theme)).sort((a, b) => a.name.localeCompare(b.name));
    const there = [...provided.map((theme) => entry(theme, { provided: true })), ...own];
    const back = chosen === null || there.some(({ id }) => id === chosen) ? undefined : used.current.get(chosen);
    return back ? [...there, entry(back, { deleted: true })] : there;
  }, [provided, saved, chosen]);
  const current = all.find((each) => each.id === chosen) ?? all[0]!;
  const opened = useMemo(() => (ready ? openTheme(current.theme, ontology) : null), [ready, current.theme, ontology]);

  useEffect(() => {
    if (!ready) return;
    let gone = false;
    setRead(null);
    setChosen(null);
    setProblem(null);
    used.current.clear();
    store.list(about).then(
      (found) => {
        if (gone) return;
        const first = [...now.current.provided, ...found.themes].find((theme) => theme.spec.id === found.defaultId);
        const as = first && openTheme(first, now.current.ontology);
        if (first && as?.spec) use(first);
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
  }, [ready, store, about, use]);

  const choose = useCallback((id: string): boolean => {
    const theme = all.find((each) => each.id === id)?.theme ?? used.current.get(id);
    if (!theme) return false;
    const as = openTheme(theme, ontology);
    setProblem(as.spec ? null : whyNot(themeName(theme), as));
    if (as.spec) use(theme);
    return as.spec !== null;
  }, [all, ontology, use]);

  /**
   * Makes a change to the store, and then the same one to what is known of it. One at a time.
   * `write` says what the change is, or throws if it was not made.
   */
  const change = useCallback((write: () => Promise<{ to: (themes: SavedThemes) => SavedThemes; use?: Theme }>): Promise<boolean> => {
    const isWanted = () => now.current.about === about && now.current.store === store;
    const next = queue.current.then(async () => {
      try {
        const { to, use: theme } = await write();
        if (isWanted()) {
          setRead((was) => was && { ...was, themes: to(was.themes) });
          if (theme) use(theme);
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
  }, [store, about, use]);

  /** Why a theme cannot be saved. A name can be too short, for one. */
  const check = useCallback((theme: unknown, name: string) => {
    const as = openTheme(theme, ontology);
    if (!as.spec) throw new Error(whyNot(name, as));
  }, [ontology]);

  const copy = useCallback((name: ThemeName) => change(async () => {
    const theme = copyTheme(current.theme, name);
    check(theme, name.label);
    await store.put(about, theme);
    return { to: (themes) => withTheme(themes, theme), use: theme };
  }), [current.theme, check, change, store, about]);

  const isOwn = useCallback((id: string) => saved?.themes.some((theme) => theme.spec.id === id) === true, [saved]);
  const rename = useCallback(async (id: string, name: ThemeName) => isOwn(id) && change(async () => {
    const theme = nameTheme(saved!.themes.find((each) => each.spec.id === id)!, name);
    check(theme, name.label);
    await store.put(about, theme);
    if (used.current.has(id)) used.current.set(id, theme);
    return { to: (themes) => withTheme(themes, theme) };
  }), [isOwn, saved, check, change, store, about]);
  const remove = useCallback(async (id: string) => isOwn(id) && change(async () => {
    await store.remove(about, id);
    setChosen((was) => (was === id ? null : was));
    return { to: (themes) => withoutTheme(themes, id) };
  }), [isOwn, change, store, about]);
  const setDefault = useCallback((id: string | null) => change(async () => {
    await store.setDefault(about, id);
    return { to: (themes) => ({ ...themes, defaultId: id }) };
  }), [change, store, about]);

  const add = useCallback((text: string) => change(async () => {
    let given: unknown;
    try {
      given = JSON.parse(text);
    } catch {
      throw new Error("This file is not a theme. It is not JSON.");
    }
    check(given, (given as Partial<Theme> | null)?.spec?.label || "This file");
    // As it is now: someone else may have saved one with this id since.
    const there = await store.list(about);
    const { id } = (given as Theme).spec;
    const taken = [...now.current.provided, ...there.themes].some((theme) => theme.spec.id === id) || used.current.has(id);
    const theme = taken ? copyTheme(given as Theme) : (given as Theme);
    await store.put(about, theme);
    return { to: () => withTheme(there, theme), use: theme };
  }), [check, change, store, about]);

  return {
    loading: saved === null, all, current, opened, defaultId: saved?.defaultId ?? null, problem,
    choose, copy, rename, remove, setDefault, add,
  };
}
