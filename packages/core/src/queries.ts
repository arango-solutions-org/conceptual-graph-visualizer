/**
 * Saved queries: a SPARQL query with a name, and the values that it asks for before it runs. Each is
 * kept as an ontology query template in Turtle, which `services/backend` writes, reads and fills with
 * the library of that name. This is their shape, and the place where they are kept.
 */

import { type ConceptualActionDef } from "./actions.js";
import { type TextStorage } from "./theme.js";

/** What a query asks for before it runs, `$name` in its text: a value of a datatype, or an instance of a class. */
export interface QueryInput {
  name: string;
  datatype?: string;
  classIri?: string;
  /** It can be left out. */
  optional?: boolean;
  /** Said of a query that was read: it uses this input where no node can go, only an IRI. */
  noNode?: boolean;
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
  /** The classes on whose instances it is offered as an action. A change without it leaves them as they are. */
  offeredOn?: string[];
  /** Of a saved query that these parts change, the form that it has now. What else that holds is kept. */
  turtle?: string;
}

export interface SavedQuery extends QueryParts {
  inputs: QueryInput[];
  examples: string[];
  /** The query as it is kept. Everything else here is read from it. */
  turtle: string;
}

/**
 * A saved query as an action for `buildContextMenu`, with its IRI as the id. Null for one that is attached
 * to no class, or that has no input for a node. Do not offer one that is no template: it cannot be filled.
 */
export function queryAction({ iri, label, description, inputs, offeredOn = [], turtle }: SavedQuery): ConceptualActionDef | null {
  if (offeredOn.length === 0 || !inputs.some(({ classIri, noNode }) => classIri && !noNode)) return null;
  return {
    id: iri, label, ...(description ? { description } : {}), target: "node", applicableTypes: offeredOn, readOnly: true,
    query: { language: "sparql", template: turtle },
    parameters: inputs.map(({ name, datatype, classIri, optional, noNode }) => ({ name, type: classIri ?? datatype ?? "", ...(classIri && !noNode ? { classIri } : {}), required: !optional })),
  };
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

/**
 * Text in which a "$" or a "?" is no variable; then a variable, and the `AS` before it; then where names
 * that a query selects or gives values begin, and where they end.
 */
const TOKENS = /"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|<[^<>"{}|^`\\\s]*>|\\.|#.*|((?<![\w:?$-])AS\s+)?([?$])([\p{L}\p{N}_\u00B7\u0300-\u036F\u203F\u2040]+)|(?<![\w:?$-])(SELECT|VALUES)(?![\w:-])|(\{)/giu;

/**
 * The names that a query asks for: each `$name` in its pattern. SPARQL lets anyone write a variable either
 * way, so one that is also written `?name`, or that the query selects or sets itself, is not asked for. Nor is any
 * in a query that writes all of its variables with a "$".
 */
export function inputNames(sparql: string): string[] {
  const [asked, own] = [new Set<string>(), new Set<string>()];
  let [inOwn, asks] = [false, false];
  for (const [, as, sign, name, names, brace] of sparql.matchAll(TOKENS)) {
    if (names) inOwn = true;
    else if (brace) inOwn = false;
    else if (name !== undefined) {
      asks ||= sign === "?";
      (sign === "$" && !inOwn && !as ? asked : own).add(name);
    }
  }
  return asks ? [...asked].filter((name) => !own.has(name)) : [];
}
