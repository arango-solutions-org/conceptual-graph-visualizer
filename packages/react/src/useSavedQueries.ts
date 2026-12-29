// The saved queries there are for an ontology: those of the theme in use, and the reader's own. The
// service writes and reads the form in which each is kept. Where the own ones are kept is the host's
// `QueryStore`, and those of a theme are in the theme.

import type { GraphService, QueryParts, QueryReading, QueryStore, SavedQuery, StoredQuery } from "@cgv/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ThemeQueries } from "./useThemes.js";

export interface SavedQueriesInput {
  ontologyId: string;
  /** Where the reader's own are. Keep the same object between renders: what a new one has is read again. */
  store: QueryStore;
  /** Null for a page without a service, which has no saved queries. */
  service: Pick<GraphService, "readQueries" | "writeQuery"> | null;
  /** Those of the theme in use: the `queries` of `useThemes`. */
  theme?: ThemeQueries;
}

/** Where a saved query is kept. */
export interface QueryPlace {
  /** In the theme in use. Otherwise it is the reader's own, and is there with any theme. */
  inTheme: boolean;
  /** Its theme cannot be changed. It can be saved as a new one. */
  fixed: boolean;
}

export interface QueryEntry extends SavedQuery, QueryPlace {
  /** Why it is a plain query: it runs as it is written, and cannot have inputs. Null for a template. */
  plain: string | null;
}

export interface SavedQueries {
  loading: boolean;
  /** A save or a removal is on its way. Another is not taken until it ends. */
  saving: boolean;
  /** By name. Of two with the same IRI only the one of the theme is there. */
  all: QueryEntry[];
  /** Those that are kept and cannot be read, and why. They stay where they are. */
  unreadable: Array<{ iri: string; problem: string } & QueryPlace>;
  /** The theme in use can take a query. */
  themeTakes: boolean;
  /** Why the last call, or reading them, did nothing. */
  problem: string | null;
  /**
   * Saves a query in the place of the one with its IRI, or as a new one: in the theme in use if `inTheme`,
   * or as the reader's own. Null if it was not saved: one with inputs that is no template could never run.
   */
  save: (parts: QueryParts, inTheme?: boolean) => Promise<QueryEntry | null>;
  /** Deletes one of `all` or `unreadable` from where it is kept. */
  remove: (iri: string) => Promise<boolean>;
}

const NO_QUERIES: StoredQuery[] = [];

const messageOf = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown));

export function useSavedQueries({ ontologyId, store, service, theme }: SavedQueriesInput): SavedQueries {
  const [own, setOwn] = useState<StoredQuery[] | null>(null);
  /** What the service said of each text. A text always reads the same. */
  const [readings, setReadings] = useState<ReadonlyMap<string, QueryReading>>(new Map());
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Counts up to read again what could not be read. */
  const [attempt, setAttempt] = useState(0);
  /** What the page is about now. What comes back for another ontology or store is dropped. */
  const about = useRef<object>({});
  /** The newest reading of the store. One that a save has overtaken lacks what was saved. */
  const reading = useRef(0);
  /** The change on its way, for whoever asks before the next render. */
  const changing = useRef<object | null>(null);

  const now = useRef({ own, theme });
  now.current = { own, theme };

  const list = useCallback(async () => {
    const mine = ++reading.current;
    setOwn(null);
    try {
      const kept = service ? await store.list(ontologyId) : [];
      if (reading.current === mine) setOwn(kept);
    } catch (thrown) {
      if (reading.current === mine) setProblem(messageOf(thrown));
    }
  }, [ontologyId, store, service]);

  useEffect(() => {
    about.current = {};
    changing.current = null;
    setSaving(false);
    setProblem(null);
    void list();
    return () => {
      about.current = {};
      reading.current += 1;
    };
  }, [list]);

  const inTheme = service && theme ? theme.all : NO_QUERIES;
  const kept = useMemo(() => {
    const first = new Set(inTheme.map(({ iri }) => iri));
    return [...inTheme.map((query) => ({ ...query, inTheme: true })), ...(own ?? []).filter(({ iri }) => !first.has(iri)).map((query) => ({ ...query, inTheme: false }))];
  }, [inTheme, own]);

  const missing = useMemo(() => [...new Set(kept.map(({ turtle }) => turtle))].filter((turtle) => !readings.has(turtle)), [kept, readings]);
  useEffect(() => {
    if (!service || missing.length === 0) return;
    let gone = false;
    service.readQueries(missing).then((found) => {
      if (!gone) setReadings((was) => new Map([...was, ...missing.map((turtle, i) => [turtle, found[i] ?? {}] as const)]));
    }, (thrown: unknown) => {
      if (!gone) setProblem(messageOf(thrown));
    });
    return () => { gone = true; };
  }, [service, missing, attempt]);

  const themeTakes = Boolean(service && theme?.change);
  const listed = useMemo(() => {
    const [all, unreadable]: [QueryEntry[], SavedQueries["unreadable"]] = [[], []];
    for (const { iri, turtle, inTheme } of kept) {
      const found = readings.get(turtle);
      if (!found) continue;
      const place = { inTheme, fixed: inTheme && !themeTakes };
      // The service would refuse each change to one that says it is another.
      if (found.template && found.template.iri === iri) all.push({ ...found.template, plain: found.problem ?? null, ...place });
      else if (found.template) unreadable.push({ iri, problem: `"${found.template.label}" is kept under another IRI than its own.`, ...place });
      else unreadable.push({ iri, problem: found.problem ?? "The saved query cannot be read.", ...place });
    }
    return { all: all.sort((a, b) => a.label.localeCompare(b.label)), unreadable };
  }, [kept, readings, themeTakes]);

  /** Makes one change where a query is kept. What could not be read before is read again after it. */
  const change = useCallback(async <T>(write: () => Promise<T>): Promise<T | null> => {
    if (changing.current) return null;
    const [mine, here] = [{}, about.current];
    changing.current = mine;
    setSaving(true);
    setProblem(null);
    try {
      const done = await write();
      if (about.current !== here) return null;
      setAttempt((n) => n + 1);
      if (!now.current.own) void list();
      return done;
    } catch (thrown) {
      if (about.current === here) setProblem(messageOf(thrown));
      return null;
    } finally {
      if (changing.current === mine) {
        changing.current = null;
        setSaving(false);
      }
    }
  }, [list]);
  /** Changes the reader's own queries, and what is known of them. */
  const changeOwn = useCallback(async (write: () => Promise<void>, to: (own: StoredQuery[]) => StoredQuery[]) => {
    const here = about.current;
    await write();
    if (about.current !== here) return;
    if (now.current.own) setOwn(to(now.current.own));
  }, []);
  /** The theme's own way to be changed, if that is where the query is, or where a new one is to be. */
  const themeOf = useCallback((iri: string, wanted = false) => {
    const { theme, own } = now.current;
    const has = (queries?: StoredQuery[] | null) => queries?.some((each) => each.iri === iri) === true;
    if (!has(theme?.all) && (has(own) || !wanted)) return null;
    if (!theme?.change) throw new Error("This theme cannot be changed.");
    return theme.change;
  }, []);

  const save = useCallback((parts: QueryParts, wanted?: boolean) => change(async () => {
    const at = themeOf(parts.iri, wanted);
    const { template, problem: why } = await service!.writeQuery(parts);
    if (!template || (why !== undefined && template.inputs.length > 0)) throw new Error(why ?? "The query cannot be saved.");
    const { iri, turtle } = template;
    // It has been read already.
    setReadings((was) => new Map([...was, [turtle, { template, ...(why === undefined ? {} : { problem: why }) }]]));
    if (at) await at.put({ iri, turtle });
    else await changeOwn(() => store.put(ontologyId, { iri, turtle }), (own) => [...own.filter((each) => each.iri !== iri), { iri, turtle }]);
    return { ...template, plain: why ?? null, inTheme: at !== null, fixed: false };
  }), [ontologyId, store, service, change, changeOwn, themeOf]);

  const remove = useCallback(async (iri: string) => (await change(async () => {
    const at = themeOf(iri);
    if (at) await at.remove(iri);
    else await changeOwn(() => store.remove(ontologyId, iri), (own) => own.filter((each) => each.iri !== iri));
    return true;
  })) ?? false, [ontologyId, store, change, changeOwn, themeOf]);

  return { loading: (own === null || missing.length > 0) && problem === null, saving, ...listed, themeTakes, problem, save, remove };
}
