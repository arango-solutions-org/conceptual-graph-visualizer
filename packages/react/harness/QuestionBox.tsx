// Where someone asks the source: in SPARQL, and in words if it takes them. A question in words
// becomes SPARQL that can be read and changed. A query can be saved with a name, and one that has
// inputs asks for their values. The answer takes the place of the graph.

import { CANVAS, describeSparql, freshId, getLegalPropertiesForClass, getNodeClasses, inputNames, isSubclassOf, type GraphNode, type OntologyModel, type QueryInput, type QueryParts, type RefusalInfo, type ThemeMode } from "@cgv/core";
import { Crosshair, Pencil, Play, RotateCcw, Save, Sparkles, Trash2, TriangleAlert, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { GraphStatusBanner, SparqlText, type QueryEntry, type SavedQueries } from "../src/index.js";
import { IconButton, Select } from "./controls.js";
import type { Questions, Runnable } from "./source.js";

/** What to say of a query, if there is anything. */
export interface Remark {
  problem?: RefusalInfo;
  note?: string;
  /** What of a question in words is not in its query. */
  missing?: string;
}

const list = new Intl.ListFormat("en-US", { type: "conjunction" });

interface Text {
  words: string;
  sparql: string;
  /** The question that the SPARQL answers: none for an example, and null if the reader wrote or changed it. */
  answers: string | null;
  /** The question that the query began as, also once it has been changed. It is saved with the query. */
  question: string;
  /** The saved query that this is, if it is one. */
  saved: QueryEntry | null;
  /** What the reader said of the inputs, by name. */
  kinds: Record<string, Omit<QueryInput, "name">>;
  values: Record<string, string>;
  /** The nodes in inputs that take one. */
  nodes: Record<string, Picked>;
}

const EMPTY: Text = { words: "", sparql: "", answers: "", question: "", saved: null, kinds: {}, values: {}, nodes: {} };

/** A node of the graph that an input takes. */
export interface Picked {
  id: string;
  label: string;
}

const XSD = "http://www.w3.org/2001/XMLSchema#";
const KINDS = [["string", "Text"], ["decimal", "Number"], ["integer", "Whole number"], ["date", "Date"], ["dateTime", "Date and time"], ["boolean", "Yes or no"]] as const;

/** The inputs of a query as it is written now. */
const inputsOf = ({ sparql, kinds }: Pick<Text, "sparql" | "kinds">): QueryInput[] =>
  inputNames(sparql).map((name) => ({ name, ...(kinds[name]?.classIri ? {} : { datatype: `${XSD}string` }), ...kinds[name] }));

const partsOf = (text: Text): Pick<QueryParts, "sparql" | "inputs" | "examples"> =>
  ({ sparql: text.sparql, inputs: inputsOf(text), examples: [...(text.question ? [text.question] : []), ...(text.saved?.examples.slice(1) ?? [])] });

const same = (a: QueryInput[], b: QueryInput[]) => {
  const said = (inputs: QueryInput[]) => JSON.stringify(inputs.map(({ name, datatype = "", classIri = "", optional = false }) => [name, datatype, classIri, optional]).sort());
  return said(a) === said(b);
};

/** A browser leaves the seconds out of a time if there are none, and the type wants them. */
const wholeValue = (value: string, datatype?: string) => (datatype === `${XSD}dateTime` && /T\d\d:\d\d$/.test(value) ? `${value}:00` : value);

/** The values that a reader gave, as the service takes them. */
export const valuesOf = (inputs: QueryInput[], values: Record<string, string>): Record<string, string> =>
  Object.fromEntries(inputs.flatMap(({ name, datatype }) => (values[name] ? [[name, wholeValue(values[name], datatype)]] : [])));

/** The class whose instances a query can be offered on: that of the first input that must have one, or else of the first. */
const menuClass = (inputs: QueryInput[]): string | undefined => {
  const taking = inputs.filter(({ classIri, noNode }) => classIri && !noNode);
  return (taking.find(({ optional }) => !optional) ?? taking[0])?.classIri;
};

/** Whether the menu of a node, or of an edge, can fill any input of a query. */
const takesFrom = (ontology: OntologyModel, { inputs }: Pick<QueryEntry, "inputs">, target: "node" | "edge") => inputs.some(({ classIri, noNode, end, property }) => (classIri
  ? !noNode && (target === "node" || end !== undefined)
  // An edge can have a value that the ontology does not speak of.
  : target === "edge" ? property !== undefined : ontology.properties.some(({ iri, kind }) => iri === property && kind !== "object")));
/** The inputs for a value that have the name of a property of a class, with that property. */
const ofClass = (ontology: OntologyModel, inputs: QueryInput[], classIri: string | undefined) => (classIri === undefined ? [] : inputs.flatMap((input) => {
  const named = input.classIri ? [] : getLegalPropertiesForClass(ontology, classIri).filter(({ iri, kind }) => kind !== "object" && iri.split(/[#/]/).at(-1) === input.name);
  // Of two with one name, the one that it has.
  const property = named.find(({ iri }) => iri === input.property) ?? named[0];
  return property ? [{ name: input.name, property }] : [];
}));

/** The classes in whose menus a query can be: that of the node that it takes. One that takes only values can be on those that have them, or stays where it is. */
const nodeClasses = (ontology: OntologyModel, inputs: QueryInput[], now: string[], byName: boolean): string[] => {
  const taken = menuClass(inputs);
  if (taken) return [taken];
  const having = ontology.properties.filter(({ iri, kind }) => kind !== "object" && inputs.some(({ name, classIri, property }) => !classIri && (property ? property === iri : byName && iri.split(/[#/]/).at(-1) === name)));
  if (having.length === 0) return [];
  return now.length > 0 ? now : having[0]!.domain.filter((iri) => isClass(ontology, iri));
};

const isClass = (ontology: OntologyModel, iri: string) => ontology.classes.some((each) => each.iri === iri);
/** The classes in whose menus a query is, or would be if it can take a node. */
const onClasses = (ontology: OntologyModel, { offeredOn = [] }: QueryEntry) => offeredOn.filter((iri) => isClass(ontology, iri));
/** What else it is on, such as a relationship. That stays with a change of the query. */
const onOthers = (ontology: OntologyModel, { offeredOn = [] }: QueryEntry) => offeredOn.filter((iri) => !isClass(ontology, iri));

/** In whose menus a query is: nodes of the class that it takes, the empty canvas, and the edges of a relationship. */
interface Menus {
  node: boolean;
  canvas: boolean;
  /** Their IRIs, with a space between them, or none. */
  edge: string;
}
const NO_MENU: Menus = { node: false, canvas: false, edge: "" };
const isCanvas = (ontology: OntologyModel, iri: string) => iri === CANVAS || iri === ontology.iri;
const relationships = (ontology: OntologyModel) => ontology.properties.filter(({ kind }) => kind === "object");
const onRelationships = (ontology: OntologyModel, { offeredOn = [] }: QueryEntry) => relationships(ontology).filter(({ iri }) => offeredOn.includes(iri));
const menusOf = (ontology: OntologyModel, query: QueryEntry): Menus => ({
  node: onClasses(ontology, query).length > 0,
  canvas: (query.offeredOn ?? []).some((iri) => isCanvas(ontology, iri)),
  edge: onRelationships(ontology, query).map(({ iri }) => iri).join(" "),
});
/** What a query is on after a change of its menus. Not said if there is none, so what this page cannot show stays. */
const offeredAfter = (ontology: OntologyModel, was: string[], before: Menus, now: Menus, taken: string[]): string[] | undefined => {
  if (before.node === now.node && before.canvas === now.canvas && before.edge === now.edge) return undefined;
  const kept = was.filter((iri) => (before.node === now.node || !isClass(ontology, iri)) && (before.canvas === now.canvas || !isCanvas(ontology, iri)) && (before.edge === now.edge || !before.edge.split(" ").includes(iri)));
  return [...kept, ...(now.node && !before.node ? taken : []), ...(now.canvas && !before.canvas ? [CANVAS] : []), ...(now.edge && now.edge !== before.edge ? now.edge.split(" ") : [])];
};
/** What a form can put a query on, with what it is on now, whether that fits or not. */
const edgeOptions = (ontology: OntologyModel, along: Array<{ iri: string; label: string }>, current: string[]) => {
  const label = (edge: string) => relationships(ontology).filter(({ iri }) => edge.split(" ").includes(iri)).map((each) => each.label).join(", ");
  const others = [...new Set(current)].filter((edge) => edge && !along.some(({ iri }) => iri === edge));
  return [["", "None"], ...others.map((edge) => [edge, label(edge)] as const), ...along.map(({ iri, label }) => [iri, label] as const)] as const;
};

/** The inputs of a query that is not saved yet as they will be read: two names stand for the ends of an edge. */
const withEnds = (inputs: QueryInput[]): QueryInput[] => inputs.map(({ end: _, ...input }) => ({
  ...input, ...(input.classIri && input.name === "sourceNode" ? { end: "source" } : input.classIri && input.name === "targetNode" ? { end: "target" } : {}),
}));
/** The relationships whose edges can fill the inputs for their ends. */
const fitting = (ontology: OntologyModel, inputs: QueryInput[]) => {
  const ends = inputs.filter(({ end, noNode }) => end && !noNode);
  // Without one, an edge can still give its values.
  const meets = (sides: string[], iri: string) => sides.length === 0 || sides.some((side) => isSubclassOf(ontology, side, iri) || isSubclassOf(ontology, iri, side));
  const values = inputs.flatMap(({ classIri, property }) => (!classIri && property ? [property] : []));
  const has = (edge: string) => values.some((value) => {
    const said = ontology.properties.find(({ iri }) => iri === value);
    return !said || said.domain.length === 0 || said.domain.includes(edge);
  });
  return relationships(ontology).filter(({ iri, domain, range }) => (ends.length === 0 ? has(iri) : ends.every(({ end, classIri }) => meets(end === "source" ? domain : range, classIri!))))
    .sort((a, b) => a.label.localeCompare(b.label));
};

/** The relationship, if there is one to choose. */
const only = (those: Array<{ iri: string }>) => (those.length === 1 ? those[0]!.iri : "");

/** What a changed query is offered on: if it takes another class than before, that one. Otherwise that is not said, so it stays. */
const offeredNow = (ontology: OntologyModel, query: QueryEntry, inputs: QueryInput[]): Pick<QueryParts, "offeredOn"> => {
  const now = menuClass(inputs);
  return onClasses(ontology, query).length === 0 || !now || now === menuClass(query.inputs) ? { offeredOn: undefined } : { offeredOn: [...onOthers(ontology, query), now] };
};

export interface Asking extends Text {
  write: (text: Partial<Text>) => void;
  inputs: QueryInput[];
  /** It differs from the saved query that it is. */
  modified: boolean;
  /** Another query in its place would lose something. */
  unsaved: boolean;
  /** Takes a saved query into the box, or starts a new one with null. */
  open: (query: QueryEntry | null) => void;
  /** The query that was in the box with this IRI, or with null a new one, is this saved query now, or none. */
  settle: (iri: string | null, saved: QueryEntry | null) => void;
  /** The saved query in the box with this IRI gives way to this one, unless its text is no longer `sparql`. */
  replace: (iri: string, query: QueryEntry, sparql: string) => void;
  busy: "words" | "sparql" | null;
  said: Remark;
  run: () => void;
  ask: () => void;
  /** Drops the question that has no answer yet. Its answer is not shown when it comes. */
  cancel: () => void;
}

/** The box with a saved query in it. */
const textOf = (query: QueryEntry): Text => {
  const question = query.examples[0] ?? "";
  return { words: question, sparql: query.sparql, answers: question || null, question, saved: query, kinds: Object.fromEntries(query.inputs.map(({ name, ...kind }) => [name, kind])), values: {}, nodes: {} };
};

/** What is being asked. It outlives the box, which can be closed. */
export function useAsking<T extends Remark>(questions: Questions | undefined, there: QueryEntry[], find: (query: Runnable) => Promise<T>, show: (found: T) => Promise<void>): Asking {
  const [written, setText] = useState<Text>(EMPTY);
  // As it is listed now. Another theme may have another form of it, or none.
  const text: Text = { ...written, saved: there.find(({ iri }) => iri === written.saved?.iri) ?? null };
  const [busy, setBusy] = useState<Asking["busy"]>(null);
  const [said, setSaid] = useState<Remark>({});
  const latest = useRef(0);
  const inputs = inputsOf(text);

  const attempt = async (how: "words" | "sparql", made: () => Promise<{ query: Runnable; sparql?: string; unmatched?: string[] }>) => {
    if (busy) return;
    const mine = ++latest.current;
    const current = () => latest.current === mine;
    setBusy(how);
    setSaid({});
    // An example, or the query of another question, would look like the answer to this one.
    if (how === "words") setText((was) => (was.answers === null || was.answers === was.words.trim() ? was : { ...was, sparql: "", question: "", saved: null }));
    let missing: string | undefined;
    try {
      const { query, sparql, unmatched = [] } = await made();
      if (!current()) return;
      if (sparql !== undefined) setText((was) => ({ ...was, sparql, answers: was.words.trim(), question: was.words.trim(), saved: null }));
      missing = unmatched.length > 0 ? `The query does not use ${list.format(unmatched.map((word) => `"${word}"`))}.` : undefined;
      if (missing) setSaid({ missing });
      const found = await find(query);
      if (!current()) return;
      if (!found.problem) await show(found);
      // The source may not know what it left out.
      if (how === "words" && !found.problem && !missing) found.note = ["Check that the SPARQL says what you asked.", ...(found.note ? [found.note] : [])].join(" ");
      if (current()) setSaid({ ...(missing ? { missing } : {}), ...(found.problem ? { problem: found.problem } : {}), ...(found.note ? { note: found.note } : {}) });
    } catch (thrown) {
      if (current()) setSaid({ ...(missing ? { missing } : {}), problem: { code: "FAILED", message: thrown instanceof Error ? thrown.message : String(thrown) } });
    } finally {
      if (current()) setBusy(null);
    }
  };
  /** A query with inputs goes as a template, which the service fills. */
  const filled = async (): Promise<{ query: Runnable }> => {
    if (inputs.length === 0) return { query: { query: text.sparql } };
    const taken = Object.fromEntries(inputs.flatMap(({ name, classIri }) => (classIri && text.nodes[name] ? [[name, text.nodes[name].id]] : [])));
    const { template, problem } = await questions!.service.writeQuery({ iri: "urn:cgv:query:asked", label: "Asked", ...partsOf(text) });
    if (!template || problem !== undefined) throw new Error(problem ?? "The query cannot be read.");
    return { query: { template: template.turtle, inputs: valuesOf(inputs.filter(({ name }) => !taken[name]), text.values), nodes: taken } };
  };
  const { saved } = text;
  const modified = saved !== null && (saved.sparql !== text.sparql || (saved.examples[0] ?? "") !== text.question || !same(saved.inputs, inputs));
  return {
    ...text,
    inputs,
    modified,
    // One whose theme is gone may be nowhere else.
    unsaved: modified || (saved === null && (text.answers === null || written.saved !== null) && text.sparql.trim() !== ""),
    write: (part) => setText((was) => ({ ...was, ...part })),
    open: (query) => {
      // An answer on its way is to what was in the box before.
      latest.current += 1;
      setBusy(null);
      setSaid({});
      setText(query ? textOf(query) : EMPTY);
    },
    replace: (iri, query, sparql) => setText((was) => (was.saved?.iri === iri && was.sparql === sparql ? textOf(query) : was)),
    settle: (iri, now) => setText((was) => ((there.some((each) => each.iri === was.saved?.iri) ? was.saved!.iri : null) === iri ? { ...was, saved: now } : was)),
    busy,
    said,
    run: () => void (text.sparql.trim() && attempt("sparql", filled)),
    ask: () => void (text.words.trim() && attempt("words", async () => {
      const { query: sparql, unmatched = [] } = await questions!.translate(text.words.trim());
      return { query: { query: sparql }, sparql, unmatched };
    })),
    cancel: () => {
      latest.current += 1;
      setBusy(null);
      setSaid({});
    },
  };
}

/** A query to write, in the colors of its parts. */
function SparqlField({ id, value, readOnly, theme, onKeyDown, onChange }: { id: string; value: string; readOnly: boolean; theme: ThemeMode; onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void; onChange: (text: string) => void }) {
  const { parts } = useMemo(() => describeSparql(value), [value]);
  const under = useRef<HTMLPreElement>(null);
  return (
    <div className="code">
      {/* A last line without anything on it has a height only in the field. */}
      <pre ref={under} aria-hidden><SparqlText parts={parts} theme={theme} />{"\n"}</pre>
      <textarea id={id} className="field" rows={8} spellCheck={false} autoCapitalize="off" autoCorrect="off" maxLength={20000} value={value} readOnly={readOnly}
        onScroll={(event) => { if (under.current) under.current.scrollTop = event.currentTarget.scrollTop; }} onKeyDown={onKeyDown} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}

/** What the values of inputs are, and how they are given. `selected` is the node that is selected in the graph. */
interface Giving {
  ontology: OntologyModel;
  selected: GraphNode | null;
  values: Record<string, string>;
  nodes: Record<string, Picked>;
  disabled: boolean;
  give: (given: { values: Record<string, string>; nodes: Record<string, Picked> }) => void;
  /** Nodes to choose from, for an input of this class. Without any, the reader names one by its IRI. */
  choices?: Record<string, Picked[]>;
}

/** What a browser's own fields for these can show. Another value, such as one with a time zone, would look like none. */
const PICKED = { date: /^\d{4,6}-\d\d-\d\d$/, dateTime: /^\d{4,6}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?$/ };

/** The name and the value of an input. */
export function ValueField({ input: { name, datatype, classIri, optional = false }, giving: { ontology, selected, values, nodes, disabled, give, choices } }: { input: QueryInput; giving: Giving }) {
  const kind = datatype?.startsWith(XSD) ? datatype.slice(XSD.length) : null;
  const id = useId();
  const given = { id, required: !optional, value: values[name] ?? "", disabled, onChange: (event: { target: { value: string } }) => give({ nodes, values: { ...values, [name]: event.target.value } }) };
  const fits = classIri !== undefined && selected !== null && getNodeClasses(selected).some((each) => isSubclassOf(ontology, each, classIri));
  const node = classIri ? nodes[name] : undefined;
  const isShown = kind === null || !Object.hasOwn(PICKED, kind) || !values[name] || PICKED[kind as keyof typeof PICKED].test(values[name]);
  const those = classIri ? choices?.[classIri] ?? [] : [];
  const take = (picked: Picked | undefined) => {
    const { [name]: _, ...rest } = nodes;
    give({ values: { ...values, [name]: "" }, nodes: picked ? { ...rest, [name]: picked } : rest });
  };
  return (
    <>
      <label htmlFor={id}>{name}</label>
      {those.length > 0 ? (
        <span className="picked">
          <select id={id} className="field" required={!optional} disabled={disabled} value={node?.id ?? ""} onChange={(event) => take([...those, ...(node ? [node] : [])].find((each) => each.id === event.target.value))}>
            <option value="">{optional ? "Any" : "Choose"}</option>
            {[...those, ...(node && !those.some((each) => each.id === node.id) ? [node] : [])].map((each) => <option key={each.id} value={each.id}>{each.label}</option>)}
          </select>
          <button type="button" className="button small" disabled={disabled || !fits} onClick={() => take({ id: selected!.id, label: selected!.label })}><Crosshair />Use selected</button>
        </span>
      ) : node ? (
        <span className="picked">
          <output id={id} className="field">{node.label}</output>
          <IconButton small label={`Clear ${name}`} disabled={disabled} onClick={() => { const { [name]: _, ...rest } = nodes; give({ values, nodes: rest }); }}><X /></IconButton>
        </span>
      ) : classIri ? (
        <span className="picked">
          <input className="field" type="text" autoComplete="off" placeholder="IRI" {...given} />
          <button type="button" className="button small" disabled={disabled || !fits} onClick={() => give({ values: { ...values, [name]: "" }, nodes: { ...nodes, [name]: { id: selected!.id, label: selected!.label } } })}><Crosshair />Use selected</button>
        </span>
      ) : kind === "boolean" ? (
        <select className="field" {...given}><option value="">{optional ? "Any" : "Choose"}</option><option value="true">Yes</option><option value="false">No</option></select>
      ) : (
        <input className="field" autoComplete="off" step={kind === "dateTime" ? 1 : undefined}
          type={!isShown ? "text" : kind === "date" ? "date" : kind === "dateTime" ? "datetime-local" : "text"} inputMode={kind === "decimal" ? "decimal" : kind === "integer" ? "numeric" : undefined}
          placeholder={optional ? "Any" : undefined} {...given} />
      )}
    </>
  );
}

const nameOfClass = (ontology: OntologyModel, iri: string) => ontology.classes.find((each) => each.iri === iri)?.label ?? (iri.split(/[#/]/).at(-1) || iri);

/** The value of an input, and what kind of value it is. */
function InputRow({ input, asking, ontology, selected }: { input: QueryInput; asking: Asking; ontology: OntologyModel; selected: GraphNode | null }) {
  const { name, datatype, classIri, optional = false, property } = input;
  const { values, nodes, kinds, write, busy } = asking;
  const kind = datatype?.startsWith(XSD) ? datatype.slice(XSD.length) : null;
  const classes = ontology.classes.map(({ iri }) => [iri, nameOfClass(ontology, iri)] as const).sort(([, a], [, b]) => a.localeCompare(b));
  const value = classIri ?? (KINDS.some(([each]) => each === kind) ? kind! : datatype!);
  const listed = KINDS.some(([each]) => each === value) || classes.some(([iri]) => iri === value);
  const own = property ? { property } : {};
  const say = (part: Partial<QueryInput>) => write({ kinds: { ...kinds, [name]: { ...(classIri ? { classIri } : { datatype: datatype!, ...own }), optional, ...part } } });
  return (
    <div className="input" role="group" aria-label={`Input ${name}`}>
      <ValueField input={input} giving={{ ontology, selected, values, nodes, disabled: busy !== null, give: write }} />
      <Select label={`Type of ${name}`} hideLabel value={value} options={[...KINDS, ...(listed ? [] : [[value, nameOfClass(ontology, value)] as const]), { group: "Node", options: classes }]}
        onChange={(next) => {
          const { [name]: _, ...rest } = nodes;
          write({ values: { ...values, [name]: "" }, nodes: rest, kinds: { ...kinds, [name]: { ...(KINDS.some(([each]) => each === next) ? { datatype: XSD + next, ...own } : next === datatype ? { datatype, ...own } : { classIri: next }), optional } } });
        }} />
      <label className="check"><input type="checkbox" checked={optional} onChange={(event) => say({ optional: event.target.checked })} />Optional</label>
    </div>
  );
}

/** The reader's own queries, which are there with any theme, and those that the ontology carries. */
const [OWN, CARRIED] = ["My queries", "Ontology"];

/** A change to one of the ontology is kept as a copy that goes before it. */
const canChange = ({ fixed, inOntology }: QueryEntry) => !fixed || inOntology;

/** On a low screen the box scrolls, and what opens at its end would be out of sight. */
const intoView = (opened: HTMLElement | null) => opened?.scrollIntoView({ block: "nearest" });

/** What is being done with a saved query and wants an answer first. */
type Open = { task: "save" | "rename"; label: string; description: string; /** Where a new one goes. */ inTheme: boolean; menus: Menus; /** Of a new one: the inputs that a node fills with its own value. */ own: string[] } | { task: "delete" } | { task: "leave"; /** The query to open, or the question to ask. */ then: QueryEntry | null | "ask" };

function SavedQueryRow({ asking, queries, ontology, themeName, open, setOpen }: { ontology: OntologyModel; asking: Asking; queries: SavedQueries; themeName: string; open: Open | null; setOpen: (open: Open | null) => void }) {
  const { saved, modified, unsaved } = asking;
  const waiting = asking.busy !== null || queries.saving;
  const unfit = (saved?.inputs ?? []).flatMap(({ name, noNode }) => (noNode ? [name] : []));
  const cancelled = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(null); };
  const optionOf = ({ iri, label, plain }: QueryEntry) => [iri, `${label}${plain ? " (plain)" : ""}${iri === saved?.iri && modified ? " (edited)" : ""}`] as const;
  const placeOf = ({ inTheme, inOntology }: QueryEntry) => (inTheme ? themeName : inOntology ? CARRIED : OWN);
  const placed = queries.all.some(({ inTheme, inOntology }) => inTheme || inOntology);
  const groups = placed ? [[true, false], [false, false], [false, true]].flatMap(([inTheme, inOntology]) => {
    const some = queries.all.filter((each) => each.inTheme === inTheme && each.inOntology === inOntology);
    return some.length > 0 ? [{ group: placeOf(some[0]!), options: some.map(optionOf) }] : [];
  }) : queries.all.map(optionOf);
  const under = saved?.under ?? null;
  const on = saved ? onClasses(ontology, saved) : [];
  const inNodes = saved !== null && saved.plain === null && takesFrom(ontology, saved, "node");
  const places = !saved || saved.plain !== null ? [] : [
    ...(inNodes && on.length > 0 ? [`${list.format(on.map((iri) => nameOfClass(ontology, iri)))} nodes`] : []),
    ...(takesFrom(ontology, saved, "edge") ? onRelationships(ontology, saved).map(({ label }) => `"${label}" edges`) : []),
    ...(menusOf(ontology, saved).canvas ? ["the empty canvas"] : []),
  ];
  if (queries.all.length === 0 && queries.unreadable.length === 0 && !queries.problem) return null;
  return (
    <div className="saved" role="group" aria-label="Saved queries">
      {queries.all.length > 0 && (
        <div className="row">
          <Select label="Saved queries" hideLabel value={saved?.iri ?? ""} options={[["", saved ? "New query" : "Saved queries"], ...groups]}
            onChange={(iri) => {
              if (waiting) return;
              const next = queries.all.find((each) => each.iri === iri) ?? null;
              setOpen(unsaved ? { task: "leave", then: next } : null);
              if (!unsaved) asking.open(next);
            }} />
          {saved && canChange(saved) && <IconButton small label="Rename query" disabled={waiting} onClick={() => setOpen({ task: "rename", label: saved.label, description: saved.description ?? "", inTheme: saved.inTheme || saved.inOntology, menus: menusOf(ontology, saved), own: [] })}><Pencil /></IconButton>}
          {saved && !saved.fixed && <IconButton small label={under ? "Revert query" : "Delete query"} disabled={waiting} onClick={() => setOpen({ task: "delete" })}>{under ? <RotateCcw /> : <Trash2 />}</IconButton>}
        </div>
      )}
      {saved?.description && <p className="note">{saved.description}</p>}
      {places.length > 0 && <p className="note">In the menu of {list.format(places)}.</p>}
      {on.length > 0 && !inNodes && unfit.length > 0 && <p className="note">Not in a menu: the query uses {list.format(unfit)} where a node cannot go.</p>}
      {saved?.plain && <p className="note">Plain query{saved.offeredOn?.length ? ", so in no menu" : ""}. {saved.plain}</p>}
      {open?.task === "leave" && (
        <div role="alertdialog" aria-label="Changes not saved" onKeyDown={cancelled}>
          <p>{saved ? `Discard the changes to "${saved.label}"?` : "Discard this query?"}</p>
          <div className="row">
            <button type="button" autoFocus className="button small destructive" disabled={waiting} onClick={() => {
              setOpen(null);
              if (open.then === "ask") asking.ask();
              else asking.open(open.then);
            }}>Discard</button>
            <button type="button" className="button small" onClick={() => setOpen(null)}>Cancel</button>
          </div>
        </div>
      )}
      {open?.task === "delete" && saved && (
        <div role="alertdialog" aria-label={under ? "Revert query" : "Delete query"} onKeyDown={cancelled}>
          <p>{under ? `Replace "${saved.label}" with the one in ${under.inOntology ? "the ontology" : `"${OWN}"`}?` : `Delete "${saved.label}"?`}{under && modified ? " What you changed since you saved is lost too." : ""} This cannot be undone.</p>
          <div className="row">
            <button type="button" autoFocus className="button small destructive" onClick={() => {
              setOpen(null);
              // What it says stays in the box, as a query that is not saved, unless another takes its place.
              void queries.remove(saved).then((done) => { if (done) (under ? asking.replace(saved.iri, under, asking.sparql) : asking.settle(saved.iri, null)); });
            }}>{under ? <><RotateCcw />Revert</> : <><Trash2 />Delete</>}</button>
            <button type="button" className="button small" onClick={() => setOpen(null)}>Cancel</button>
          </div>
        </div>
      )}
      {queries.unreadable.length > 0 && (
        <details>
          <summary>{queries.unreadable.length === 1 ? "1 saved query cannot be read" : `${queries.unreadable.length.toLocaleString("en-US")} saved queries cannot be read`}</summary>
          <ul>{queries.unreadable.map(({ iri, problem, inTheme, inOntology, fixed }, i) => <li key={i}>{inOntology && `${CARRIED}${iri ? `, ${nameOfClass(ontology, iri)}` : ""}: `}{problem} {!fixed && <button type="button" className="button small" disabled={queries.saving} onClick={() => void queries.remove({ iri, inTheme })}>Delete</button>}</li>)}</ul>
        </details>
      )}
      {queries.problem && <p className="problem" role="alert">{queries.problem}</p>}
    </div>
  );
}

export function QuestionBox({ asking, queries, ontology, selected, themeName, inWords, onClose, theme }: { ontology: OntologyModel; selected: GraphNode | null; asking: Asking; queries: SavedQueries; themeName: string; inWords: boolean; onClose: () => void; theme: ThemeMode }) {
  const { words, sparql, write, busy, said, run, ask, saved, modified, inputs, question } = asking;
  const [asked, setOpen] = useState<Open | null>(null);
  // What was asked of a saved query that is no longer in the box.
  const open = asked && (asked.task === "rename" || asked.task === "delete") && (!saved || (asked.task === "rename" ? !canChange(saved) : saved.fixed)) ? null : asked;
  const waiting = busy !== null || queries.saving;
  const naming = open?.task === "save" || open?.task === "rename" ? open : null;
  const namedInputs = naming?.task === "rename" && saved ? saved.inputs : withEnds(inputs);
  /** A query that no menu can offer, as far as is known before it is saved. */
  const plain = naming?.task === "rename" && saved?.plain ? saved : null;
  const offerable = naming ? nodeClasses(ontology, namedInputs, saved ? onClasses(ontology, saved) : [], naming.task === "save") : [];
  const onlyValues = menuClass(namedInputs) === undefined;
  const edges = naming ? edgeOptions(ontology, fitting(ontology, namedInputs), [naming.menus.edge, ...(saved ? [menusOf(ontology, saved).edge] : [])]) : [];
  const owned = naming?.task === "save" && naming.menus.node ? ofClass(ontology, namedInputs, offerable[0]) : [];
  const menu = (part: Partial<Menus>) => naming && setOpen({ ...naming, menus: { ...naming.menus, ...part } });
  const submit = (how: () => void) => (event: FormEvent) => {
    event.preventDefault();
    how();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      // As the button does, so that an input without a value is asked for.
      event.currentTarget.form!.requestSubmit();
    }
  };
  /** The query in the box is the saved one from here on, also if it was changed while that took place. */
  const keep = (parts: QueryParts, inTheme?: boolean) => queries.save(parts, inTheme).then((entry) => {
    if (entry) asking.settle(saved?.iri ?? null, entry);
    return entry !== null;
  });
  const name = () => {
    if (!naming) return;
    const [was, before] = naming.task === "rename" && saved ? [saved.offeredOn ?? [], menusOf(ontology, saved)] : [[], NO_MENU];
    // One that takes no node and no value of one has nothing to do in its menu.
    const node = naming.menus.node && (!onlyValues || naming.task === "rename" || naming.own.length > 0);
    const offeredOn = offeredAfter(ontology, was, before, { ...naming.menus, node }, offerable);
    const filled = (input: QueryInput): QueryInput => {
      const own = owned.find(({ name }) => name === input.name);
      // What the form does not show stays.
      if (!own) return input;
      const { property: _, ...rest } = input;
      return naming.own.includes(input.name) ? { ...rest, property: own.property.iri } : rest;
    };
    const named = { label: naming.label.trim(), description: naming.description.trim(), offeredOn };
    // A new name does not save what else was changed.
    void keep(naming.task === "rename" && saved ? { ...saved, ...named } : { iri: `urn:cgv:query:${freshId("query")}`, ...partsOf(asking), inputs: inputs.map(filled), ...named }, naming.inTheme && queries.themeTakes)
      .then((done) => { if (done) setOpen(null); });
  };

  return (
    <section className="question" aria-label="Ask" aria-busy={busy !== null}>
      <SavedQueryRow ontology={ontology} asking={asking} queries={queries} themeName={themeName} open={open} setOpen={setOpen} />
      {inWords && (
        <form className="in-words" onSubmit={submit(() => (modified ? setOpen({ task: "leave", then: "ask" }) : ask()))}>
          <label className="sr-only" htmlFor="words">Question</label>
          <input id="words" className="field" type="text" autoComplete="off" maxLength={2000} placeholder="Ask in words" value={words} readOnly={busy !== null} onChange={(event) => write({ words: event.target.value })} />
          <button type="submit" className="button secondary" disabled={waiting || !words.trim()}><Sparkles />{busy === "words" ? "Asking" : "Ask"}</button>
        </form>
      )}
      <form onSubmit={submit(run)}>
        <label htmlFor="sparql">SPARQL</label>
        <SparqlField id="sparql" value={sparql} readOnly={busy !== null} theme={theme} onKeyDown={onKeyDown} onChange={(text) => write({ sparql: text, answers: null })} />
        {inputs.map((input) => <InputRow key={input.name} input={input} asking={asking} ontology={ontology} selected={selected} />)}
        <div className="run">
          <button type="submit" className="button secondary" disabled={busy !== null || !sparql.trim()}><Play />{busy === "sparql" ? "Running" : "Run query"}</button>
          {saved && canChange(saved) && modified && <button type="button" className="button" disabled={waiting || !sparql.trim()} onClick={() => void keep({ iri: saved.iri, label: saved.label, ...(saved.description ? { description: saved.description } : {}), turtle: saved.turtle, ...partsOf(asking), ...offeredNow(ontology, saved, inputs) }, queries.themeTakes)}><Save />Save changes</button>}
          <button type="button" className="button" disabled={waiting || !sparql.trim()} onClick={() => setOpen({ task: "save", label: saved ? `Copy of ${saved.label}` : question.slice(0, 200), description: saved?.description ?? "", inTheme: !saved || saved.inTheme || saved.inOntology, menus: {
            node: menuClass(inputs) !== undefined ? !withEnds(inputs).some(({ end }) => end) : saved !== null && onClasses(ontology, saved).length > 0, canvas: false,
            edge: (saved && takesFrom(ontology, { inputs: withEnds(inputs) }, "edge") && menusOf(ontology, saved).edge) || only(fitting(ontology, withEnds(inputs).filter(({ end }) => end))),
          }, own: inputs.flatMap(({ name, property }) => (property ? [name] : [])) })}>{saved ? "Save as new" : <><Save />Save</>}</button>
          <button type="button" className="button" onClick={onClose}><X />Close</button>
          {said.missing && <p className="note missing" role="status"><TriangleAlert aria-hidden />{said.missing}</p>}
          {said.note && <p className="note" role="status">{said.note}</p>}
        </div>
      </form>
      {naming && (
        <form ref={intoView} className="naming" aria-label={naming.task === "rename" ? "Rename query" : "Save query"} onSubmit={submit(name)} onKeyDown={(event) => { if (event.key === "Escape") setOpen(null); }}>
          <label>Name<input className="field" type="text" autoFocus required maxLength={200} value={naming.label} onChange={(event) => setOpen({ ...naming, label: event.target.value })} /></label>
          <label>Description<input className="field" type="text" maxLength={2000} value={naming.description} onChange={(event) => setOpen({ ...naming, description: event.target.value })} /></label>
          {(naming.task === "save" || saved?.inOntology) && queries.themeTakes && (
            <Select label="Keep in" value={naming.inTheme ? "theme" : "own"} options={[["theme", `Theme "${themeName}"`], ["own", OWN]]} onChange={(place) => setOpen({ ...naming, inTheme: place === "theme" })} />
          )}
          {offerable.length > 0 && <label className="check"><input type="checkbox" checked={naming.menus.node} onChange={(event) => setOpen({
            ...naming, menus: { ...naming.menus, node: event.target.checked },
            // Its values are then all that it can take.
            ...(onlyValues && naming.task === "save" && event.target.checked ? { own: ofClass(ontology, namedInputs, offerable[0]).map(({ name }) => name) } : {}),
          })} />Show in the menu of {list.format(offerable.map((iri) => nameOfClass(ontology, iri)))} nodes</label>}
          {owned.map(({ name, property }) => (
            <label key={name} className="check"><input type="checkbox" checked={naming.own.includes(name)} onChange={(event) => setOpen({ ...naming, own: event.target.checked ? [...naming.own, name] : naming.own.filter((each) => each !== name) })} />Fill {name} with the {property.label} of the node</label>
          ))}
          {(!plain || menusOf(ontology, plain).canvas) && <label className="check"><input type="checkbox" checked={naming.menus.canvas} onChange={(event) => menu({ canvas: event.target.checked })} />Show in the menu of the empty canvas</label>}
          {edges.length > 1 && <Select label="Show in the menu of edges" value={naming.menus.edge} options={edges} onChange={(edge) => menu({ edge })} />}
          <div className="row">
            <button type="submit" className="button small secondary" disabled={waiting || !naming.label.trim()}>{naming.task === "rename" ? "Rename" : "Save query"}</button>
            <button type="button" className="button small" onClick={() => setOpen(null)}>Cancel</button>
          </div>
        </form>
      )}
      <GraphStatusBanner refused={said.problem ?? null} theme={theme} />
    </section>
  );
}

/** An action that was chosen and asks for more than it runs from. */
export function ActionForm({ title, inputs, ontology, selected, instancesOf, valuesFrom, busy, onRun, onClose }: {
  /** The action, and what it runs from. */
  title: string;
  /** Those that nothing in the graph fills. */
  inputs: QueryInput[];
  ontology: OntologyModel;
  selected: GraphNode | null;
  /** Some instances of a class to choose from, and whether there are more. */
  instancesOf: (classIri: string) => Promise<{ nodes: Picked[]; more: boolean }>;
  /** What a node gives the inputs for its properties, or why it cannot. */
  valuesFrom: (id: string) => { values: Record<string, string | null>; whyNot?: string };
  busy: boolean;
  onRun: (given: { inputs: Record<string, string>; nodes: Record<string, string> }) => void;
  onClose: () => void;
}) {
  const [given, give] = useState<{ values: Record<string, string>; nodes: Record<string, Picked> }>({ values: {}, nodes: {} });
  const form = useRef<HTMLFormElement>(null);
  const [choices, setChoices] = useState<Record<string, { nodes: Picked[]; more: boolean }>>({});
  const wanted = [...new Set(inputs.flatMap(({ classIri, noNode }) => (classIri && !noNode ? [classIri] : [])))].sort();
  const [loading, setLoading] = useState(wanted.length > 0);
  useEffect(() => {
    let gone = false;
    // Without them, the reader can still use the selected node or an IRI.
    void Promise.all(wanted.map((iri) => instancesOf(iri).then((found) => [iri, found] as const, () => [iri, { nodes: [], more: false }] as const))).then((found) => {
      if (gone) return;
      setChoices(Object.fromEntries(found));
      setLoading(false);
    });
    return () => { gone = true; };
  }, [wanted.join(" ")]);
  useEffect(() => { if (!loading) form.current?.querySelector<HTMLElement>("input, select")?.focus(); }, [loading]);
  /** What the chosen node filled in, which the next one may replace. What the reader wrote stays. */
  const filled = useRef<Record<string, string>>({});
  // With several nodes, or for the ends of a relationship, it is open whose property an input stands for.
  const from = inputs.filter(({ classIri, noNode }) => classIri && !noNode);
  const only = from.length === 1 && !from[0]!.end ? from[0]!.name : null;
  const take = (next: typeof given) => {
    const node = only === null ? undefined : next.nodes[only];
    if (only === null || node?.id === given.nodes[only]?.id) return give(next);
    const own = node ? valuesFrom(node.id).values : {};
    const values = { ...next.values };
    for (const { name, property, classIri } of inputs) {
      if (property === undefined || classIri || (values[name] && values[name] !== filled.current[name])) continue;
      values[name] = filled.current[name] = own[name] ?? "";
    }
    give({ ...next, values });
  };
  const start = only === null ? undefined : given.nodes[only]?.id;
  const whyNot = useMemo(() => (start === undefined ? undefined : valuesFrom(start).whyNot), [start]);
  /** One that the node should have given. Left out, the query would find more, so the reader has to say it. */
  const lacks = ({ name, property, classIri }: QueryInput) => whyNot !== undefined && property !== undefined && !classIri && !given.values[name];
  const partly = wanted.filter((iri) => choices[iri]?.more);
  return (
    <section className="question" aria-label="Action" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
      <form ref={form} onSubmit={(event) => {
        event.preventDefault();
        onRun({ inputs: valuesOf(inputs.filter(({ name }) => !given.nodes[name]), given.values), nodes: Object.fromEntries(Object.entries(given.nodes).map(([name, { id }]) => [name, id])) });
      }}>
        <h2>{title}</h2>
        {loading ? <p className="note" role="status">Loading</p> : inputs.map((input) => <div key={input.name} className="input" role="group" aria-label={`Input ${input.name}`}><ValueField input={lacks(input) ? { ...input, optional: false } : input}
          giving={{ ontology, ...given, disabled: busy, give: take, ...(input.noNode ? { selected: null } : { selected, choices: Object.fromEntries(Object.entries(choices).map(([iri, { nodes }]) => [iri, nodes])) }) }} /></div>)}
        {inputs.some(lacks) && <p className="note missing" role="status"><TriangleAlert aria-hidden />{whyNot}</p>}
        {partly.map((iri) => <p key={iri} className="note">{nameOfClass(ontology, iri)}: the first {choices[iri]!.nodes.length.toLocaleString("en-US")} are listed. Select another in the graph to use it.</p>)}
        <div className="run">
          <button type="submit" className="button secondary" disabled={busy || loading}><Play />{busy ? "Running" : "Run"}</button>
          <button type="button" className="button" onClick={onClose}><X />Cancel</button>
        </div>
      </form>
    </section>
  );
}
