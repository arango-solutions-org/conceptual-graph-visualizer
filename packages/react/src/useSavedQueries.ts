// The saved queries there are for an ontology: those of the theme in use, the reader's own, and those that
// the ontology carries. The service writes and reads the form in which each is kept. Where the own ones are
// kept is the host's `QueryStore`, and those of a theme are in the theme.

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
  /** Those that the ontology carries: `ontology.queries`. */
  carried?: StoredQuery[];
}

/** Where a saved query is kept. */
export interface QueryPlace {
  /** In the theme in use. */
  inTheme: boolean;
  /** In the ontology. One that is in neither is the reader's own, and is there with any theme. */
  inOntology: boolean;
  /**
   * It cannot be changed or deleted where it is. That of a theme can be saved as a new one, and to `save` a
   * change to that of the ontology keeps a copy, which goes before it.
   */
  fixed: boolean;
}

export interface QueryEntry extends SavedQuery, QueryPlace {
  /** Why it is a plain query: it runs as it is written, and cannot have inputs. Null for a template. */
  plain: string | null;
  /** The one with the same IRI that is there again once this one is deleted. */
  under: QueryEntry | null;
}

export interface SavedQueries {
  loading: boolean;
  /** A save or a removal is on its way. Another is not taken until it ends. */
  saving: boolean;
  /**
   * By name, and one for each IRI: that of the theme, or else the reader's own, or else that of the ontology.
   * One that cannot be read is passed over.
   */
  all: QueryEntry[];
  /** Those that are kept and cannot be read, and why. They stay where they are. */
  unreadable: Array<{ iri: string; problem: string } & QueryPlace>;
  /** The theme in use can take a query. */
  themeTakes: boolean;
  /** Why the last call, or reading them, did nothing. */
  problem: string | null;
  /**
   * Saves a query in the place of the one with its IRI. A new one, or a change to one of the ontology, goes
   * into the theme in use if `inTheme`, and otherwise becomes the reader's own. Null if it was not saved: one with inputs that is no template could never run.
   */
  save: (parts: QueryParts, inTheme?: boolean) => Promise<QueryEntry | null>;
  /** Deletes one of `all` or `unreadable` from where it is kept. None of the ontology can be. */
  remove: (query: { iri: string; inTheme: boolean; inOntology?: boolean }) => Promise<boolean>;
}

const NO_QUERIES: StoredQuery[] = [];
const NO_READINGS: ReadonlyMap<string, QueryReading> = new Map();

const messageOf = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown));

export function useSavedQueries({ ontologyId, store, service, theme, carried }: SavedQueriesInput): SavedQueries {
  const [own, setOwn] = useState<StoredQuery[] | null>(null);
  /** What the service said of each text. It always says the same of a text, and another one may not. */
  const [said, setSaid] = useState<{ by: SavedQueriesInput["service"]; of: ReadonlyMap<string, QueryReading> }>({ by: service, of: NO_READINGS });
  const readings = said.by === service ? said.of : NO_READINGS;
  const hear = useCallback((more: Array<readonly [string, QueryReading]>) => setSaid((was) => ({ by: service, of: new Map([...(was.by === service ? was.of : []), ...more]) })), [service]);
  /** Why the last reading failed. */
  const [unread, setUnread] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The reader's own could not be listed. */
  const [unlisted, setUnlisted] = useState(false);
  /** Counts up to read again what could not be read. */
  const [attempt, setAttempt] = useState(0);
  /** What the page is about now. What comes back for another ontology or store is dropped. */
  const about = useRef<object>({});
  /** The newest reading of the store. One that a save has overtaken lacks what was saved. */
  const reading = useRef(0);
  /** The change on its way, for whoever asks before the next render. */
  const changing = useRef<object | null>(null);

  const list = useCallback(async () => {
    const mine = ++reading.current;
    setOwn(null);
    try {
      const kept = service ? await store.list(ontologyId) : [];
      if (reading.current !== mine) return;
      setOwn(kept);
      setUnlisted(false);
    } catch (thrown) {
      if (reading.current !== mine) return;
      setProblem(messageOf(thrown));
      setUnlisted(true);
    }
  }, [ontologyId, store, service]);

  useEffect(() => {
    about.current = {};
    changing.current = null;
    setSaving(false);
    setProblem(null);
    setUnlisted(false);
    void list();
    return () => {
      about.current = {};
      reading.current += 1;
    };
  }, [list]);

  const inTheme = service && theme ? theme.all : NO_QUERIES;
  // Until the own ones are known, one that the reader has changed or taken out of the menu would look as it was.
  const inOntology = service && carried && (own || unlisted) ? carried : NO_QUERIES;
  /** The first of an IRI goes before the others. */
  const kept = useMemo(() => [
    ...inTheme.map((query) => ({ ...query, inTheme: true, inOntology: false })),
    ...(own ?? []).map((query) => ({ ...query, inTheme: false, inOntology: false })),
    ...inOntology.map((query) => ({ ...query, inTheme: false, inOntology: true })),
  ], [inTheme, own, inOntology]);

  const missing = useMemo(() => [...new Set(kept.map(({ turtle }) => turtle))].filter((turtle) => !readings.has(turtle)), [kept, readings]);
  useEffect(() => {
    if (!service || missing.length === 0) return;
    let gone = false;
    setUnread(null);
    service.readQueries(missing).then((found) => {
      if (found.length !== missing.length) throw new Error("The service did not read all saved queries.");
      if (!gone) hear(missing.map((turtle, i) => [turtle, found[i]!]));
    }).catch((thrown: unknown) => {
      if (!gone) setUnread(messageOf(thrown));
    });
    return () => { gone = true; };
  }, [service, missing, attempt, hear]);

  const themeTakes = Boolean(service && theme?.change);
  const listed = useMemo(() => {
    const [all, unreadable]: [QueryEntry[], SavedQueries["unreadable"]] = [[], []];
    /** The entry of each IRI, from the last to the first, so that each knows what it lies on. Null if that is not known yet. */
    const top = new Map<string, QueryEntry | null>();
    for (const { iri, turtle, ...at } of [...kept].reverse()) {
      const found = readings.get(turtle);
      const place = { ...at, fixed: at.inOntology || (at.inTheme && !themeTakes) };
      // It goes by the IRI that it is kept under, or a change to it would become another one.
      // One that cannot be filled would run without its inputs. That of the ontology cannot be mended here.
      if (found?.template && !(at.inOntology && found.problem !== undefined && found.template.inputs.length > 0)) top.set(iri, { ...found.template, iri, plain: found.problem ?? null, ...place, under: top.get(iri) ?? null });
      else if (!found) top.set(iri, null);
      else unreadable.unshift({ iri, problem: found.problem ?? "The saved query cannot be read.", ...place });
    }
    all.push(...[...top.values()].filter((entry) => entry !== null));
    return { all: all.sort((a, b) => a.label.localeCompare(b.label)), unreadable };
  }, [kept, readings, themeTakes]);
  const now = useRef({ own, theme, readings, all: listed.all });
  now.current = { own, theme, readings, all: listed.all };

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
  /** The way to change the theme, which fails for one that cannot be changed. */
  const themeNow = useCallback(() => {
    const { theme } = now.current;
    if (!theme?.change) throw new Error("This theme cannot be changed.");
    return theme.change;
  }, []);

  const save = useCallback((parts: QueryParts, wanted?: boolean) => change(async () => {
    const { all, readings } = now.current;
    const before = all.find(({ iri }) => iri === parts.iri);
    const at = (before && !before.inOntology ? before.inTheme : wanted) ? themeNow() : null;
    if (before?.inOntology && !at && !now.current.own) {
      // There may be a copy, which this would write over.
      void list();
      throw new Error("Your own queries could not be read, so this is not saved. Try again.");
    }
    // It cannot be read, or it would be the one to change.
    if (before?.inOntology && (at ? now.current.theme?.all : now.current.own)?.some(({ iri }) => iri === parts.iri)) {
      throw new Error("There is a copy that cannot be read. Delete it to save this one.");
    }
    const { turtle: from, ...said } = parts;
    // The classes that the parts do not mention stay, also without the text that has them.
    const offeredOn = said.offeredOn ?? before?.offeredOn;
    const rest = { ...said, ...(offeredOn ? { offeredOn } : {}) };
    const named = from === undefined ? undefined : readings.get(from)?.template?.iri;
    // A text about another IRI than the one it is kept under cannot be changed, so it is written anew.
    const { template, problem: why } = await service!.writeQuery(named === undefined || named === parts.iri ? parts : rest);
    if (!template || (why !== undefined && template.inputs.length > 0)) throw new Error(why ?? "The query cannot be saved.");
    const { iri, turtle } = template;
    // It has been read already.
    hear([[turtle, { template, ...(why === undefined ? {} : { problem: why }) }]]);
    if (at) await at.put({ iri, turtle });
    else await changeOwn(() => store.put(ontologyId, { iri, turtle }), (own) => [...own.filter((each) => each.iri !== iri), { iri, turtle }]);
    return { ...template, plain: why ?? null, inTheme: at !== null, inOntology: false, fixed: false, under: before?.inOntology ? before : before?.under ?? null };
  }), [ontologyId, store, service, list, change, changeOwn, themeNow, hear]);

  const remove = useCallback(async ({ iri, inTheme, inOntology }: { iri: string; inTheme: boolean; inOntology?: boolean }) => (await change(async () => {
    if (inOntology) throw new Error("A query of the ontology cannot be deleted.");
    if (inTheme) await themeNow().remove(iri);
    else await changeOwn(() => store.remove(ontologyId, iri), (own) => own.filter((each) => each.iri !== iri));
    return true;
  })) ?? false, [ontologyId, store, change, changeOwn, themeNow]);

  const failed = missing.length > 0 ? unread : null;
  return { loading: (own === null && problem === null) || (missing.length > 0 && failed === null), saving, ...listed, themeTakes, problem: problem ?? failed, save, remove };
}
