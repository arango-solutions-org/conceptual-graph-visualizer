// The themes there are for an ontology, and the one in use. What a theme may hold and how it is
// opened is the core's `openTheme`. Where themes are kept is the host's `ThemeStore`.

import {
  copyTheme, editRules, hasRules, isEmptyLayer, isSameRule, layerSpecs, nameTheme, ontologyLook, openTheme, themeName, validateSpec, withoutQuery, withoutTheme, withQueriesOf, withQuery, withTheme,
  type OntologyLook, type OntologyModel, type OpenedTheme, type SavedThemes, type SpecLayer, type StoredQuery, type Theme, type ThemeDraft, type ThemeDrafts, type ThemeStore,
} from "@cgv/core";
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
  /** Where changes that are not saved wait for the next visit. Without it they are gone on a reload. */
  drafts?: ThemeDrafts;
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

/** The saved queries of a theme, for `useSavedQueries`. */
export interface ThemeQueries {
  all: StoredQuery[];
  /**
   * Save one in the theme, and take one out of it. They fail with the reason. Null for a theme that comes
   * with the page or is no longer saved.
   */
  change: { put: (query: StoredQuery) => Promise<void>; remove: (iri: string) => Promise<void> } | null;
}

/** What the page looks like: a theme as it was at one time, and changes to it. JSON, for an undo history. */
export interface Look {
  theme: string;
  /** Which of the forms that the theme has had on this page. */
  version: number;
  edits: SpecLayer;
}

export interface Themes {
  /** True until the saved themes have been read, and with them the default. */
  loading: boolean;
  /** Those that come with the page, then the saved ones by name. */
  all: ThemeEntry[];
  /** The one in use, without the changes that are not saved. */
  current: ThemeEntry;
  /** The current theme as this ontology takes it. */
  opened: OpenedTheme | null;
  /** Those of the current theme. They are no part of the look: a change to one is saved at once, and no undo takes it back. */
  queries: ThemeQueries;
  /** Changes to the current theme that are not saved. An empty layer for none. */
  edits: SpecLayer;
  /** What the ontology itself says of the look. The theme lies on top of it. Null until the core is loaded. */
  carried: OntologyLook | null;
  /** What to lay over your own spec with `layerSpecs`: what the ontology carries, the current theme, then the changes. */
  layers: SpecLayer[];
  /** What is on screen differs from the saved theme. */
  modified: boolean;
  /** For an undo history. Give it back to `recall`. */
  look: Look;
  /** The theme that is used first, or null for the first of `provided`. */
  defaultId: string | null;
  /** Why the last of the calls below did nothing. */
  problem: string | null;
  /** Uses a theme as it is saved. One with errors is not used, and false comes back. Drops the changes. */
  choose: (id: string) => boolean;
  /** Changes how the current theme looks, without saving. A change with an error is not made. */
  edit: (change: (edits: SpecLayer) => SpecLayer) => boolean;
  /** Goes back to the theme as it is saved. */
  discard: () => void;
  /** Goes back to an earlier look. */
  recall: (look: Look) => boolean;
  /** Saves the changes in the current theme. Not in one that comes with the page: `copy` that. */
  save: () => Promise<boolean>;
  /** Saves what is on screen as a new theme, and uses that one. */
  copy: (name: ThemeName) => Promise<boolean>;
  /** The current theme with the changes in it, as it would be saved. */
  whole: () => Theme;
  rename: (id: string, name: ThemeName) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  setDefault: (id: string | null) => Promise<boolean>;
  /** Saves the theme in the text of a file, and uses it. It never takes the place of another. */
  add: (text: string) => Promise<boolean>;
}

const whyNot = (name: string, { errors }: Pick<OpenedTheme, "errors">): string => {
  const { path, message } = errors[0]!;
  return `"${name}" cannot be used. ${message}${path && !path.endsWith("/themeVersion") ? ` (${path})` : ""}`;
};

const messageOf = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown));

const NONE: SpecLayer = {};

/** The same for the same theme, whatever order a store gives its parts back in. */
const textOf = (what: unknown): string => JSON.stringify(what ?? null, (_, part: unknown) =>
  (typeof part === "object" && part !== null && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part));

/** The same for two forms of a theme that look the same. Their saved queries may differ. */
const lookOf = (theme: Theme): string => textOf(withQueriesOf(theme, {}));

/**
 * Changes to a theme as they are saved in it. A rule that was changed here has no label that the
 * ontology lacks, since `openTheme` sets that aside. The theme keeps it.
 */
function toSave(theme: Theme, edits: SpecLayer, ontology: OntologyModel): SpecLayer {
  const changed = edits.styles?.rules;
  if (!changed) return edits;
  const [all, used] = [theme.spec.styles.rules, openTheme(theme, ontology).spec?.styles.rules];
  const labelIn = (rules: Theme["spec"]["styles"]["rules"], id: string) => rules?.find((rule) => rule.id === id)?.apply.labelAttribute;
  const rules = changed.map((rule) => {
    const label = labelIn(all, rule.id);
    // On an edge it would not be set aside, and would show.
    const isAside = rule.scope === "node" && label !== undefined && labelIn(used, rule.id) === undefined && rule.apply.labelAttribute === undefined;
    return isAside ? { ...rule, apply: { ...rule.apply, labelAttribute: label } } : rule;
  });
  return { ...edits, styles: { ...edits.styles, rules } };
}

/** Where a saved theme is listed that has the id of one of the page's own, which it would hide behind. */
const apart = (id: string): string => `${id}-saved`;

function listedFrom({ themes, defaultId }: SavedThemes, provided: readonly Theme[]): SavedThemes {
  const [own, there] = [new Set(provided.map(({ spec }) => spec.id)), new Set(themes.map(({ spec }) => spec.id))];
  return {
    defaultId,
    themes: themes.flatMap((theme) => {
      const { id } = theme.spec;
      if (!own.has(id)) return [theme];
      // Once it has been changed it is saved under the other id as well.
      return there.has(apart(id)) ? [] : [{ ...theme, spec: { ...theme.spec, id: apart(id) } }];
    }),
  };
}

/** Another page changed the store in a way that this one's change would undo. */
class ChangedElsewhere extends Error {
  constructor(message: string, readonly themes: SavedThemes) {
    super(message);
  }
}

/** Every form that the themes in use have had, by id, so that an undo can go back to one. */
class Versions {
  private readonly of = new Map<string, Theme[]>();

  /** The number of this form of a theme, which is a new one if it has not been seen before. */
  number(theme: Theme): number {
    const all = this.of.get(theme.spec.id) ?? [];
    this.of.set(theme.spec.id, all);
    const text = lookOf(theme);
    const at = all.findIndex((each) => each === theme || lookOf(each) === text);
    return at >= 0 ? at : all.push(theme) - 1;
  }

  get({ theme, version }: Look): Theme | undefined {
    return this.of.get(theme)?.[version];
  }

  has(id: string): boolean {
    return this.of.has(id);
  }

  /** A new name is no change of look, and undo does not take it back. */
  rename(id: string, name: ThemeName): void {
    this.of.set(id, (this.of.get(id) ?? []).map((theme) => nameTheme(theme, name)));
  }

  /** All forms of a theme have the queries that are saved in it now. A form that has them already stays the same object. */
  follow(themes: readonly Theme[]): void {
    for (const theme of themes) {
      const all = this.of.get(theme.spec.id);
      // An empty list and none are the same.
      const queries = (of: Theme) => textOf(withQueriesOf(of, of).queries);
      if (all) this.of.set(theme.spec.id, all.map((each) => (queries(each) === queries(theme) ? each : withQueriesOf(each, theme))));
    }
  }

  clear(): void {
    this.of.clear();
  }
}

export function useThemes({ ontology, provided, store, drafts }: ThemesInput): Themes {
  const ready = useCoreReady();
  const about = ontology.ref.ontology_id;
  /** What a store has for an ontology. That of another one than the host now asks for does not count. */
  const [read, setRead] = useState<{ about: string; store: ThemeStore; themes: SavedThemes; failed: boolean } | null>(null);
  const known = read && read.about === about && read.store === store ? read : null;
  const saved = known?.themes ?? null;
  /** The store did not answer, so what is saved is not known. */
  const unknown = known?.failed === true;
  const [problem, setProblem] = useState<string | null>(null);
  const versions = useRef(new Versions());
  /** Null for the first of `provided`, without changes. */
  const [chosen, setChosen] = useState<Look | null>(null);
  /** As it is now, ahead of the next render. */
  const latest = useRef(chosen);
  const look = useCallback((next: Look | null) => {
    latest.current = next;
    setChosen(next);
  }, []);
  /** As the host gave them last, for what runs later. */
  const now = useRef({ about, store, ontology, provided, drafts });
  now.current = { about, store, ontology, provided, drafts };
  const use = useCallback((theme: Theme, edits: SpecLayer = NONE) => look({ theme: theme.spec.id, version: versions.current.number(theme), edits }), [look]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** What is known to be saved, ahead of the next render. */
  const savedNow = useRef<SavedThemes>({ themes: [], defaultId: null });

  const listed = useMemo<ThemeEntry[]>(() => {
    const entry = (theme: Theme, isProvided: boolean): ThemeEntry => ({ id: theme.spec.id, name: themeName(theme), theme, provided: isProvided, deleted: false });
    const own = (saved?.themes ?? []).map((theme) => entry(theme, false)).sort((a, b) => a.name.localeCompare(b.name));
    return [...provided.map((theme) => entry(theme, true)), ...own];
  }, [provided, saved]);
  // A rename changes what a version holds, and `listed` with it.
  const inUse = useMemo(() => {
    versions.current.follow(provided);
    return (chosen && versions.current.get(chosen)) ?? null;
  }, [chosen, listed, provided]);
  const [all, current, behind] = useMemo<[ThemeEntry[], ThemeEntry, boolean]>(() => {
    if (!inUse) return [listed, listed[0]!, false];
    const kept = listed.find((each) => each.id === inUse.spec.id);
    const here: ThemeEntry = { id: inUse.spec.id, name: themeName(inUse), provided: false, deleted: !kept, ...kept, theme: inUse };
    return [kept ? listed : [...listed, here], here, kept !== undefined && lookOf(kept.theme) !== lookOf(inUse)];
  }, [listed, inUse]);
  const edits = chosen?.edits ?? NONE;
  const modified = behind || !isEmptyLayer(edits);
  const opened = useMemo(() => (ready ? openTheme(current.theme, ontology) : null), [ready, current.theme, ontology]);
  const carried = useMemo(() => (ready ? ontologyLook(ontology) : null), [ready, ontology]);
  const layers = useMemo(() => [carried?.layer ?? NONE, opened?.spec ?? NONE, edits], [carried, opened, edits]);

  /** This page has a draft in `drafts`. One of another page is left alone. */
  const drafted = useRef(false);
  /** What the page began with. */
  const begun = useRef<Look | null>(null);
  useEffect(() => {
    if (!ready) return;
    let gone = false;
    setRead(null);
    look(null);
    setProblem(null);
    versions.current.clear();
    drafted.current = false;
    const start = (themes: readonly Theme[], defaultId: string | null) => {
      const { provided: first, ontology: to, drafts: kept } = now.current;
      const there = [...first, ...themes];
      let draft: ThemeDraft | null = null;
      try {
        draft = kept?.read(about) ?? null;
      } catch (thrown) {
        setProblem(messageOf(thrown));
      }
      const byId = (id: string | null) => there.find((theme) => theme.spec.id === id);
      const from = draft && ((!draft.behind && byId(draft.theme.spec.id)) || draft.theme);
      // A draft whose theme cannot be used stays where it is: the theme may be mended.
      for (const [theme, edits] of [[from, draft?.edits], [byId(defaultId), null]] as const) {
        if (!theme) continue;
        try {
          let as = openTheme(theme, to);
          // The changes are from a place that anyone can write to, so they are looked at like a theme.
          if (as.spec && edits) as = openTheme({ ...theme, spec: layerSpecs([theme.spec, edits], to) }, to);
          if (as.spec) {
            use(theme, edits ?? NONE);
            drafted.current = Boolean(edits);
            return;
          }
          setProblem(whyNot(themeName(theme), as));
        } catch (thrown) {
          setProblem(messageOf(thrown));
        }
      }
    };
    const begin = (themes: SavedThemes, failure: string | null) => {
      if (gone) return;
      try {
        start(themes.themes, themes.defaultId);
      } catch (thrown) {
        setProblem(messageOf(thrown));
      }
      if (failure) setProblem(failure);
      // A draft may be on an earlier form of its theme.
      versions.current.follow(themes.themes);
      begun.current = latest.current;
      savedNow.current = themes;
      setRead({ about, store, themes, failed: failure !== null });
    };
    store.list(about).then((found) => begin(listedFrom(found, now.current.provided), null), (thrown: unknown) => begin({ themes: [], defaultId: null }, messageOf(thrown)));
    return () => { gone = true; };
  }, [ready, store, about, use, look]);

  const loading = saved === null;
  useEffect(() => {
    if (loading || !drafts || !(modified || drafted.current)) return;
    // Without the saved themes, whether the draft is on one of them cannot be said. So it stays as it is, and
    // a new one is on the form that is seen here.
    if (unknown && chosen === begun.current) return;
    try {
      drafts.write(about, modified ? { theme: current.theme, edits, behind: behind || (unknown && !current.provided) } : null);
      drafted.current = modified;
    } catch (thrown) {
      setProblem(messageOf(thrown));
    }
  }, [loading, drafts, about, modified, current, edits, behind, unknown, chosen]);

  const choose = useCallback((id: string): boolean => {
    // As it is known now, also to a caller that waited for a save.
    const theme = [...now.current.provided, ...savedNow.current.themes].find(({ spec }) => spec.id === id);
    if (!theme) return false;
    const as = openTheme(theme, ontology);
    setProblem(as.spec ? null : whyNot(themeName(theme), as));
    if (as.spec) use(theme);
    return as.spec !== null;
  }, [ontology, use]);
  const recall = useCallback((back: Look): boolean => {
    if (!versions.current.get(back)) return false;
    setProblem(null);
    look(back);
    return true;
  }, [look]);
  const discard = useCallback(() => {
    const kept = listed.find((each) => each.id === current.id)?.theme ?? current.theme;
    setProblem(null);
    use(kept);
  }, [listed, current, use]);

  const edit = useCallback((change: (edits: SpecLayer) => SpecLayer): boolean => {
    if (!opened?.spec || !carried) return false;
    const was = latest.current?.edits ?? NONE;
    const made = change(was);
    if (made === was) return true;
    // Rules that ended up as they were are no change, such as one that was made and deleted.
    const { withoutRules = [], ruleOrder = [] } = made;
    const rules = (layer: SpecLayer) => layerSpecs([{ ...opened.spec!, styles: {} }, carried.layer, opened.spec!, { ruleOrder: [], ...layer }], ontology).styles.rules ?? [];
    const isAsBefore = () => {
      const [before, after] = [rules({}), rules({ styles: { rules: made.styles?.rules ?? [] }, withoutRules, ruleOrder })];
      return before.length === after.length && before.every((rule, i) => isSameRule(rule, after[i]!));
    };
    const same = hasRules(made) && isAsBefore();
    const next = same ? editRules(made, [], null) : made;
    // Changes that wait since an earlier version of the ontology may not fit it. They do not count here.
    const errors = (layer: SpecLayer) => {
      const spec = layerSpecs([opened.spec!, layer], ontology);
      // A rule may have moved since, and is the same one still.
      const ruleAt = (_: string, at: string) => `/rule ${spec.styles.rules?.[Number(at)]?.id}`;
      return validateSpec(spec, ontology).errors.map(({ path, code, message }) => ({ what: `${path.replace(/^\/styles\/rules\/(\d+)/, ruleAt)} ${code}`, message }));
    };
    const known = new Set(errors(was).map(({ what }) => what));
    const wrong = errors(next).find(({ what }) => !known.has(what));
    setProblem(wrong ? wrong.message : null);
    if (!wrong) use(current.theme, next);
    return !wrong;
  }, [opened, carried, current.theme, ontology, use]);

  /**
   * Makes a change to the store, and then the same one to what is known of it. One at a time.
   * `write` says what the change is, or throws if it was not made. `use` is what to go on with: null for
   * the look as it is, and nothing for the same theme as it is saved now. `say` hears why it was not made,
   * or null.
   */
  const change = useCallback((write: () => Promise<{ to: (themes: SavedThemes) => SavedThemes; use?: { theme: Theme; edits?: SpecLayer } | null }>, say: (problem: string | null) => void = setProblem): Promise<boolean> => {
    const isWanted = () => now.current.about === about && now.current.store === store;
    /** The theme in use as `themes` have it, and as it is drawn. */
    const both = (themes: SavedThemes) => {
      const at = latest.current;
      const [mine, drawn] = [at && themes.themes.find(({ spec }) => spec.id === at.theme), at && versions.current.get(at)];
      return at && mine && drawn ? { mine, edits: at.edits, differ: lookOf(mine) !== lookOf(drawn) } : null;
    };
    const next = queue.current.then(async () => {
      // One that an undo went back to stays. One that was as it was saved follows what is saved.
      const stays = both(savedNow.current)?.differ === true;
      const told = (themes: SavedThemes) => {
        savedNow.current = themes;
        versions.current.follow(themes.themes);
        setRead((was) => was && { ...was, themes });
        const now = both(themes);
        return now?.differ && !stays ? { theme: now.mine, edits: now.edits } : null;
      };
      try {
        const { to, use: next } = await write();
        if (isWanted()) {
          const same = told(to(savedNow.current));
          const then = next === undefined ? same : next;
          if (then) use(then.theme, then.edits);
          say(null);
        }
        return true;
      } catch (thrown) {
        if (isWanted()) {
          const same = thrown instanceof ChangedElsewhere && told(thrown.themes);
          if (same) use(same.theme, same.edits);
          say(messageOf(thrown));
        }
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

  const folded = useCallback((theme: Theme): Theme => {
    if (isEmptyLayer(edits)) return theme;
    const spec = layerSpecs([theme.spec, toSave(theme, edits, ontology)], ontology);
    const { rules, ...styles } = spec.styles;
    if (!rules) return { ...theme, spec };
    // One that was set back to what the ontology says is left to the ontology, which may change it.
    const setBack = new Set(edits.styles?.rules?.filter((rule) => carried?.layer.styles?.rules?.some((below) => isSameRule(below, rule))).map(({ id }) => id));
    const own = rules.filter((rule) => !setBack.has(rule.id));
    return { ...theme, spec: { ...spec, styles: { ...styles, ...(own.length > 0 ? { rules: own } : {}) } } };
  }, [edits, ontology, carried]);
  const whole = useCallback(() => folded(current.theme), [folded, current.theme]);
  const copy = useCallback((name: ThemeName) => change(async () => {
    // A query may have been saved in it since this was asked for.
    const kept = savedNow.current.themes.find(({ spec }) => spec.id === current.id);
    const theme = copyTheme(kept ? withQueriesOf(whole(), kept) : whole(), name);
    check(theme, name.label);
    await store.put(about, theme);
    // A change that was made in the meantime is not in it, and stays where it is.
    return { to: (themes) => withTheme(themes, theme), use: latest.current === chosen ? { theme } : null };
  }), [chosen, whole, current.id, check, change, store, about]);

  const isOwn = useCallback((id: string) => saved?.themes.some((theme) => theme.spec.id === id) === true, [saved]);
  /** One of the saved themes as the store has it now: someone else may have saved it since. */
  const fresh = useCallback(async (id: string) => {
    const there = listedFrom(await store.list(about), now.current.provided);
    const theme = there.themes.find((each) => each.spec.id === id);
    if (!theme) throw new ChangedElsewhere("This theme was deleted elsewhere. It can be saved as a new one.", there);
    return { there, theme };
  }, [store, about]);
  const save = useCallback(async () => isOwn(current.id) && change(async () => {
    const { there, theme: kept } = await fresh(current.id);
    const known = saved!.themes.find((each) => each.spec.id === current.id)!;
    if (behind && lookOf(kept) !== lookOf(known)) {
      throw new ChangedElsewhere("This theme was changed elsewhere. Save again to replace that, or save this as a new one.", there);
    }
    // The changes go on top of what someone else has saved since.
    const base = behind ? withQueriesOf(current.theme, kept) : kept;
    const theme = folded(base);
    check(theme, themeName(theme));
    await store.put(about, theme);
    const to = () => withTheme(there, theme);
    const at = latest.current;
    if (at === chosen) return { to, use: { theme } };
    if (!at || at.theme !== chosen?.theme || at.version !== chosen.version) return { to, use: null };
    // A change that was made in the meantime is not in it, and lies on top of it from here on. One that
    // was taken back is in it: then the look stays on the theme without it, and differs from the saved one.
    const drawn = ({ spec }: Theme) => lookOf({ ...theme, spec: layerSpecs([spec, at.edits], ontology) });
    return { to, use: { theme: drawn(theme) === drawn(base) ? theme : base, edits: at.edits } };
  }), [isOwn, current, saved, behind, chosen, fresh, folded, check, change, store, about, ontology]);
  const rename = useCallback(async (id: string, name: ThemeName) => isOwn(id) && change(async () => {
    const { there, theme: kept } = await fresh(id);
    const theme = nameTheme(kept, name);
    check(theme, name.label);
    await store.put(about, theme);
    versions.current.rename(id, name);
    return { to: () => withTheme(there, theme) };
  }), [isOwn, fresh, check, change, store, about]);
  const { id: currentId } = current;
  const canChange = isOwn(currentId);
  const queries = useMemo<ThemeQueries>(() => {
    const put = async (to: (theme: Theme) => Theme) => {
      let why: string | null = null;
      const done = await change(async () => {
        const { there, theme: kept } = await fresh(currentId);
        const theme = to(kept);
        await store.put(about, theme);
        return { to: () => withTheme(there, theme) };
      }, (problem) => { why = problem; });
      if (!done) throw new Error(why ?? "The theme was not saved.");
    };
    return {
      all: opened?.queries ?? [],
      change: canChange ? { put: (query) => put((theme) => withQuery(theme, query)), remove: (iri) => put((theme) => withoutQuery(theme, iri)) } : null,
    };
  }, [opened, currentId, canChange, fresh, change, store, about]);
  const remove = useCallback(async (id: string) => isOwn(id) && change(async () => {
    await store.remove(about, id);
    // It may be there under the id that a theme of the page has, too, and the default means that one.
    const twin = now.current.provided.find(({ spec }) => apart(spec.id) === id)?.spec.id;
    if (twin !== undefined) {
      const { defaultId } = await store.list(about);
      await store.remove(about, twin);
      if (defaultId === twin) await store.setDefault(about, twin);
    }
    if (latest.current?.theme === id) look(null);
    return { to: (themes) => withoutTheme(themes, id) };
  }), [isOwn, change, store, about, look]);
  const setDefault = useCallback((id: string | null) => change(async () => {
    await store.setDefault(about, id);
    return { to: (themes) => ({ ...themes, defaultId: id }) };
  }), [change, store, about]);

  const add = useCallback((text: string) => {
    const from = latest.current;
    return change(async () => {
      let given: unknown;
      try {
        given = JSON.parse(text);
      } catch {
        throw new Error("This file is not a theme. It is not JSON.");
      }
      check(given, (given as Partial<Theme> | null)?.spec?.label || "This file");
      // As it is now: someone else may have saved one with this id since.
      const there = listedFrom(await store.list(about), now.current.provided);
      const { id } = (given as Theme).spec;
      const taken = [...now.current.provided, ...there.themes].some((theme) => theme.spec.id === id) || versions.current.has(id);
      const theme = taken ? copyTheme(given as Theme) : (given as Theme);
      await store.put(about, theme);
      return { to: () => withTheme(there, theme), ...(latest.current === from ? { use: { theme } } : {}) };
    });
  }, [check, change, store, about]);

  // The first look has a version too, or an undo could not go back to it.
  const shown = useMemo<Look>(() => chosen ?? { theme: current.id, version: versions.current.number(current.theme), edits: NONE }, [chosen, current]);
  return {
    loading, all, current, opened, carried, queries, edits, layers, modified, look: shown, defaultId: saved?.defaultId ?? null, problem,
    choose, edit, discard, recall, save, copy, whole, rename, remove, setDefault, add,
  };
}
