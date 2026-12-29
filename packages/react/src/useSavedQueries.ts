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

export function useSavedQueries({ ontologyId, store, service }: SavedQueriesInput): SavedQueries {
  const [listed, setListed] = useState<Listed | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Counts what is read from a store, so that an answer about another one is dropped. */
  const reading = useRef(0);

  const attempt = useCallback(async <T>(what: () => Promise<T>): Promise<T | null> => {
    const mine = reading.current;
    setProblem(null);
    try {
      const done = await what();
      return reading.current === mine ? done : null;
    } catch (thrown) {
      if (reading.current === mine) setProblem(thrown instanceof Error ? thrown.message : String(thrown));
      return null;
    }
  }, []);

  useEffect(() => {
    reading.current += 1;
    setListed(null);
    void attempt(async () => {
      const kept = service ? await store.list(ontologyId) : [];
      const found = kept.length > 0 ? await service!.readQueries(kept.map(({ turtle }) => turtle)) : [];
      const all: Listed = { all: [], unreadable: [] };
      kept.forEach(({ iri }, i) => {
        const { template, problem: why } = found[i] ?? {};
        // It goes by the IRI that it is kept under, or a change to it would become another one.
        if (template) all.all.push({ ...template, iri, plain: why ?? null });
        else all.unreadable.push({ iri, problem: why ?? "The saved query cannot be read." });
      });
      all.all.sort(byName);
      return all;
    }).then((all) => all && setListed(all));
    return () => { reading.current += 1; };
  }, [ontologyId, store, service, attempt]);

  const save = useCallback((parts: QueryParts) => attempt(async () => {
    const { template, problem: why } = await service!.writeQuery(parts);
    if (!template || (why !== undefined && template.inputs.length > 0)) throw new Error(why ?? "The query cannot be saved.");
    const entry: QueryEntry = { ...template, plain: why ?? null };
    await store.put(ontologyId, entry);
    setListed((was) => ({ all: [...(was ?? NONE).all.filter(({ iri }) => iri !== entry.iri), entry].sort(byName), unreadable: (was ?? NONE).unreadable }));
    return entry;
  }), [ontologyId, store, service, attempt]);

  const remove = useCallback(async (iri: string) => (await attempt(async () => {
    await store.remove(ontologyId, iri);
    const others = <T extends { iri: string }>(of: T[]) => of.filter((each) => each.iri !== iri);
    setListed((was) => was && { all: others(was.all), unreadable: others(was.unreadable) });
    return true;
  })) ?? false, [ontologyId, store, attempt]);

  return { loading: listed === null && problem === null, ...(listed ?? NONE), problem, save, remove };
}
