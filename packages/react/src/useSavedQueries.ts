// The saved queries there are for an ontology. The service writes and reads the form in which each is
// kept. Where they are kept is the host's `QueryStore`.

import type { GraphService, QueryParts, QueryStore, SavedQuery } from "@cgv/core";
import { useCallback, useEffect, useRef, useState } from "react";

export interface SavedQueriesInput {
  ontologyId: string;
  /** Keep the same object between renders: what a new one has is read again. */
  store: QueryStore;
  /** Null for a page without a service, which has no saved queries. */
  service: Pick<GraphService, "readQueries" | "writeQuery"> | null;
}

export interface QueryEntry extends SavedQuery {
  /** Why it is a plain query: it runs as it is written, and cannot have inputs. Null for a template. */
  plain: string | null;
}

export interface SavedQueries {
  loading: boolean;
  /** A save or a removal is on its way. Another is not taken until it ends. */
  saving: boolean;
  /** By name. */
  all: QueryEntry[];
  /** Those that are kept and cannot be read, and why. They stay where they are. */
  unreadable: Array<{ iri: string; problem: string }>;
  /** Why the last call, or reading them, did nothing. */
  problem: string | null;
  /**
   * Saves a query in the place of the one with its IRI, or as a new one. Null if it was not saved: one
   * with inputs that is no template could never run.
   */
  save: (parts: QueryParts) => Promise<QueryEntry | null>;
  remove: (iri: string) => Promise<boolean>;
}

type Listed = Pick<SavedQueries, "all" | "unreadable">;
const NONE: Listed = { all: [], unreadable: [] };

const byName = (a: QueryEntry, b: QueryEntry) => a.label.localeCompare(b.label);

const messageOf = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown));

export function useSavedQueries({ ontologyId, store, service }: SavedQueriesInput): SavedQueries {
  const [listed, setListed] = useState<Listed | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** What the page is about now. What comes back for another ontology or store is dropped. */
  const about = useRef<object>({});
  /** The newest reading of the store. One that a save has overtaken lacks what was saved. */
  const reading = useRef(0);
  /** The change on its way, for whoever asks before the next render. */
  const changing = useRef<object | null>(null);

  const now = useRef(listed);
  now.current = listed;

  const read = useCallback(async () => {
    const mine = ++reading.current;
    setListed(null);
    try {
      const kept = service ? await store.list(ontologyId) : [];
      const found = kept.length > 0 ? await service!.readQueries(kept.map(({ turtle }) => turtle)) : [];
      if (reading.current !== mine) return;
      const all: Listed = { all: [], unreadable: [] };
      kept.forEach(({ iri }, i) => {
        const { template, problem: why } = found[i] ?? {};
        // It goes by the IRI that it is kept under, or a change to it would become another one.
        if (template) all.all.push({ ...template, iri, plain: why ?? null });
        else all.unreadable.push({ iri, problem: why ?? "The saved query cannot be read." });
      });
      all.all.sort(byName);
      setListed(all);
    } catch (thrown) {
      if (reading.current === mine) setProblem(messageOf(thrown));
    }
  }, [ontologyId, store, service]);

  useEffect(() => {
    about.current = {};
    changing.current = null;
    setSaving(false);
    setProblem(null);
    void read();
    return () => {
      about.current = {};
      reading.current += 1;
    };
  }, [read]);

  /** Makes one change to the store, then to the list, which is read again if it is not there. */
  const change = useCallback(async <T>(write: () => Promise<T>, to: (listed: Listed, done: T) => Listed): Promise<T | null> => {
    if (changing.current) return null;
    const [mine, here] = [{}, about.current];
    changing.current = mine;
    setSaving(true);
    setProblem(null);
    try {
      const done = await write();
      if (about.current !== here) return null;
      if (now.current) setListed(to(now.current, done));
      else void read();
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
  }, [read]);
  const save = useCallback((parts: QueryParts) => change(async () => {
    const { template, problem: why } = await service!.writeQuery(parts);
    if (!template || (why !== undefined && template.inputs.length > 0)) throw new Error(why ?? "The query cannot be saved.");
    const entry: QueryEntry = { ...template, plain: why ?? null };
    await store.put(ontologyId, entry);
    return entry;
  }, ({ all, unreadable }, entry) => ({ all: [...all.filter(({ iri }) => iri !== entry.iri), entry].sort(byName), unreadable })), [ontologyId, store, service, change]);

  const remove = useCallback(async (iri: string) => (await change(async () => {
    await store.remove(ontologyId, iri);
    return true;
  }, ({ all, unreadable }) => ({ all: all.filter((each) => each.iri !== iri), unreadable: unreadable.filter((each) => each.iri !== iri) }))) ?? false, [ontologyId, store, change]);

  return { loading: listed === null && problem === null, saving, ...(listed ?? NONE), problem, save, remove };
}
