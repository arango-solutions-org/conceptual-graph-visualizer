/**
 * Saved queries: a SPARQL query with a name, and the values that it asks for before it runs. Each is
 * kept as an ontology query template in Turtle, which `services/backend` writes, reads and fills with
 * the library of that name. This is their shape, and the place where they are kept.
 */

import { type TextStorage } from "./theme.js";

/** What a query asks for before it runs, `$name` in its text: a value of a datatype, or an instance of a class. */
export interface QueryInput {
  name: string;
  datatype?: string;
  classIri?: string;
  /** It can be left out. */
  optional?: boolean;
}

export interface QueryParts {
  /** Its id. An absolute IRI, without a "#". */
  iri: string;
  label: string;
  description?: string;
  sparql: string;
  inputs?: QueryInput[];
  /** Questions in words that it answers. */
  examples?: string[];
}

export interface SavedQuery extends QueryParts {
  inputs: QueryInput[];
  examples: string[];
  /** The query as it is kept. Everything else here is read from it. */
  turtle: string;
}

export interface QueryReading {
  /** Not there if it cannot be read. */
  template?: SavedQuery;
  /** Why it is no template that can be filled. Without inputs it still runs, as a plain query. */
  problem?: string;
}

export interface StoredQuery {
  iri: string;
  turtle: string;
}

/** Where saved queries are kept, by the id of the ontology that they are about. Give your own to share them in a team. */
export interface QueryStore {
  list(ontologyId: string): Promise<StoredQuery[]>;
  /** Saves a query in the place of the one with its IRI, or as a new one. */
  put(ontologyId: string, query: StoredQuery): Promise<void>;
  remove(ontologyId: string, iri: string): Promise<void>;
}

const isStored = (value: unknown): value is StoredQuery =>
  typeof value === "object" && value !== null && typeof (value as StoredQuery).iri === "string" && typeof (value as StoredQuery).turtle === "string";

/** Keeps saved queries in the browser's `localStorage`. They stay on this device, for this site. */
export function browserQueries(storage: TextStorage, prefix = "cgv-queries:"): QueryStore {
  const read = (ontologyId: string): StoredQuery[] => {
    const text = storage.getItem(prefix + ontologyId);
    if (text === null) return [];
    let saved: unknown;
    try {
      saved = JSON.parse(text);
    } catch {
      saved = null;
    }
    // Not taken for none, or the next save would write over them.
    if (!Array.isArray(saved) || !saved.every(isStored)) throw new Error("The saved queries cannot be read.");
    return saved;
  };
  const write = (ontologyId: string, queries: StoredQuery[]) => storage.setItem(prefix + ontologyId, JSON.stringify(queries));
  return {
    list: async (ontologyId) => read(ontologyId),
    put: async (ontologyId, { iri, turtle }) => {
      const queries = read(ontologyId);
      const at = queries.findIndex((each) => each.iri === iri);
      write(ontologyId, at < 0 ? [...queries, { iri, turtle }] : queries.with(at, { iri, turtle }));
    },
    remove: async (ontologyId, iri) => write(ontologyId, read(ontologyId).filter((each) => each.iri !== iri)),
  };
}

/** Text in which a "$" or a "?" is no variable, then a variable, then where the pattern starts. */
const TOKENS = /"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|<[^<>"{}|^`\\\s]*>|#.*|([?$])([\p{L}\p{N}_]+)|(\{)/gu;

/**
 * The names that a query asks for: each `$name` in its pattern. One that is also written `?name`, or that the
 * query selects, is a variable of the query itself, which SPARQL lets anyone write either way.
 */
export function inputNames(sparql: string): string[] {
  const [asked, own] = [new Set<string>(), new Set<string>()];
  let inPattern = false;
  for (const [, sign, name, brace] of sparql.matchAll(TOKENS)) {
    if (brace) inPattern = true;
    else if (name !== undefined) (sign === "$" && inPattern ? asked : own).add(name);
  }
  return [...asked].filter((name) => !own.has(name));
}
