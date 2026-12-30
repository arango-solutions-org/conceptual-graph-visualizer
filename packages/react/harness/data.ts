// Made-up data for the harness: an account taxonomy, a graph of any size generated from a
// seed, and a few specs that differ in ways worth seeing side by side.

import type { ConceptualActionDef, DisplaySpec, GraphEdge, GraphNode, GraphView, GraphViewMeta, OntologyModel, ProvenanceInfo } from "@cgv/core";

export const ontology: OntologyModel = {
  ref: { system: "external", ontology_id: "harness-accounts", version: "v1" },
  classes: [
    { iri: "Party", label: "Party", labelProperty: "name" },
    { iri: "Person", label: "Person" },
    { iri: "Organization", label: "Organization" },
    { iri: "Bank", label: "Bank" },
    { iri: "Account", label: "Account", labelProperty: "name" },
    { iri: "CustomerAccount", label: "Customer account" },
    { iri: "TierOneCustomer", label: "Tier one customer" },
    { iri: "VendorAccount", label: "Vendor account" },
  ],
  subClassEdges: [
    { subClass: "Person", superClass: "Party", confidence: 1 },
    { subClass: "Organization", superClass: "Party", confidence: 1 },
    { subClass: "Bank", superClass: "Organization", confidence: 1 },
    { subClass: "CustomerAccount", superClass: "Account", confidence: 1 },
    { subClass: "VendorAccount", superClass: "Account", confidence: 1 },
    { subClass: "TierOneCustomer", superClass: "CustomerAccount", confidence: 0.72, proposed: true },
  ],
  properties: [
    { iri: "name", label: "Name", kind: "datatype", domain: ["Party", "Account"], range: ["string"] },
    { iri: "riskScore", label: "Risk score", kind: "datatype", domain: ["Account"], range: ["number"], nullable: true },
    { iri: "amount", label: "Amount", kind: "datatype", domain: [], range: ["number"] },
    { iri: "transfersTo", label: "Transfers to", kind: "object", domain: ["Account"], range: ["Account"] },
    { iri: "ownedBy", label: "Owned by", kind: "object", domain: ["Account"], range: ["Party"] },
    { iri: "heldAt", label: "Held at", kind: "object", domain: ["Account"], range: ["Bank"] },
  ],
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BANKS = ["Northgate Savings", "Harbor Mutual", "Kestrel Bank", "Elm Street Credit Union", "Ostrava Commerzbank", "Banco del Sur"];
const FIRST = ["Amara", "Bastian", "Chiara", "Dmitri", "Elif", "Farah", "Gustavo", "Hana", "Ivo", "Jelena", "Kofi", "Leila", "Mateus", "Nadia", "Oskar", "Priya", "Rafael", "Saoirse", "Tomasz"];
const LAST = ["Okafor", "Lindqvist", "Moretti", "Volkov", "Demir", "Haddad", "Ferreira", "Sato", "Novak", "Petrovic", "Mensah", "Rahimi", "Costa", "Haidari", "Bergman", "Raman", "Ortega", "Byrne", "Zielinski", "Tanaka", "Weiss", "Dubois", "Kaya"];

const bankName = (i: number) => BANKS[i % BANKS.length]! + (i < BANKS.length ? "" : `, branch ${Math.floor(i / BANKS.length) + 1}`);
const personName = (i: number) => `${FIRST[i % FIRST.length]} ${LAST[i % LAST.length]}`;

const ACCOUNT_CLASSES = ["CustomerAccount", "CustomerAccount", "CustomerAccount", "VendorAccount", "VendorAccount", "TierOneCustomer"];

/** One citation, in the shape a federated query answers with. */
const cite = (source: string, kind: string, language: string, object: string, query: string, sparql: string): Record<string, unknown> => ({
  source_id: source, kind, native_language: language, source_objects: [object], native_query: query, sparql, row_count: 1, as_of: "2026-12-22",
});

function partySource(id: string, type: string): ProvenanceInfo {
  return { citations: [cite("reference", "arangodb", "AQL", "parties", `FOR p IN parties\n  FILTER p._key == "${id}"\n  RETURN { name: p.name }`, `SELECT ?name WHERE {\n  ?party a :${type} ; :id "${id}" ; :name ?name\n}`)] };
}

function accountSource(number: number, scored: boolean, owner?: string, bank?: string): ProvenanceInfo {
  // What each query gave the account itself.
  const links = [["ownedBy", owner], ["heldAt", bank]].flatMap(([property, node]) => (node ? [{ property, count: 1, node }] : []));
  const given = links.length > 0 ? [{ gave: { properties: ["name"], relationships: links } }, { gave: { properties: ["riskScore"] } }] : [{}, {}];
  return {
    citations: [
      { ...given[0], ...cite("crm", "postgres", "SQL", "account", `SELECT name, owner_id, bank_id\nFROM account\nWHERE account_no = ${number}`, `SELECT ?name ?owner ?bank WHERE {\n  ?account :number ${number} ; :name ?name ;\n    :ownedBy ?owner ; :heldAt ?bank\n}`) },
      ...(scored ? [{ ...given[1], ...cite("risk", "arangodb", "AQL", "risk_scores", `FOR r IN risk_scores\n  FILTER r.account == ${number}\n  RETURN r.score`, `SELECT ?score WHERE {\n  ?account :number ${number} ; :riskScore ?score\n}`) }] : []),
      ...(number % 5 === 0 ? [{ source_id: "withheld", kind: "withheld", sparql: "", row_count: 0 }] : []),
    ],
  };
}

const transferSource = (key: number): ProvenanceInfo => ({
  citations: [cite("ledger", "arangodb", "AQL", "transfers", `FOR t IN transfers\n  FILTER t._key == "${key}"\n  RETURN { from: t._from, to: t._to, amount: t.amount }`, "SELECT ?from ?to ?amount WHERE {\n  ?from :transfersTo ?to {| :amount ?amount |}\n}")],
});

/** What a result can say about itself. The arena page's settings switch between these. */
export const RESULTS: ReadonlyArray<{ id: string; label: string; meta: GraphViewMeta }> = [
  { id: "whole", label: "Complete", meta: { abstractionLevel: "instance" } },
  { id: "partial", label: "Partial", meta: { abstractionLevel: "instance", partial: true, failedSources: ["ledger"] } },
  { id: "withheld", label: "Withheld", meta: { abstractionLevel: "instance", withheldSources: 2 } },
  { id: "stale", label: "Stale", meta: { abstractionLevel: "instance", staleSources: [{ source: "crm", asOf: "2026-11-30" }] } },
  { id: "refused", label: "Refused", meta: { abstractionLevel: "instance", refusal: { code: "UNANSWERABLE", message: "No connected source holds transfers before 2020." } } },
];

/** A graph of about `size` nodes: accounts, their owners, a few banks, and some nodes the ontology cannot place. */
export function makeView(size: number, seed = 11): GraphView {
  const random = mulberry32(seed);
  const pick = <T,>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const banks = Math.max(1, Math.round(size / 60));
  const people = Math.max(2, Math.round(size * 0.25));
  const accounts = Math.max(3, size - banks - people - Math.round(size * 0.04) - 1);

  const bankIds = Array.from({ length: banks }, (_, i) => {
    const id = `urn:cgv:Party:id=bank-${i}`;
    nodes.push({ id, label: bankName(i), class: "Bank", attributes: { name: bankName(i) }, provenance: partySource(`bank-${i}`, "Bank") });
    return id;
  });
  const personIds = Array.from({ length: people }, (_, i) => {
    const id = `urn:cgv:Party:id=person-${i}`;
    nodes.push({ id, label: personName(i), class: "Person", attributes: { name: personName(i) }, provenance: partySource(`person-${i}`, "Person") });
    return id;
  });
  const accountIds = Array.from({ length: accounts }, (_, i) => {
    const id = `urn:cgv:Account:id=${1000 + i}`;
    const scored = random();
    const node: GraphNode = { id, label: `Account ${1000 + i}`, class: pick(ACCOUNT_CLASSES), attributes: { name: `Account ${1000 + i}` } };
    if (scored < 0.75) node.attributes!.riskScore = Math.round(random() ** 2 * 100) / 100;
    else if (scored < 0.9) node.attributes!.riskScore = null;
    else node.attributeState = { riskScore: "partial" }; // not loaded yet, which is not the same as absent
    const [owner, bank] = [pick(personIds), pick(bankIds)];
    node.provenance = accountSource(1000 + i, scored < 0.75, owner, bank);
    nodes.push(node);
    edges.push({ id: `urn:cgv:edge:ownedBy:${i}`, source: id, target: owner, property: "ownedBy", provenance: accountSource(1000 + i, false) });
    edges.push({ id: `urn:cgv:edge:heldAt:${i}`, source: id, target: bank, property: "heldAt", provenance: accountSource(1000 + i, false) });
    return id;
  });
  for (let i = 0; i < Math.round(accounts * 0.9); i++) {
    const source = pick(accountIds);
    const target = pick(accountIds);
    if (source === target) continue;
    edges.push({
      id: `urn:cgv:edge:transfersTo:${i}`,
      source,
      target,
      property: "transfersTo",
      attributes: { amount: Math.round(random() ** 3 * 50000) },
      provenance: transferSource(i),
      ...(random() < 0.08 ? { synthetic: true } : {}),
    });
  }
  // What the ontology cannot place is drawn grey and counted, never guessed at.
  for (let i = 0; i < Math.round(size * 0.04); i++) {
    const id = `urn:cgv:Legacy:id=${i}`;
    nodes.push({ id, label: `Legacy record ${i}`, class: "LegacyRecord" });
    edges.push({ id: `urn:cgv:edge:legacy:${i}`, source: id, target: pick(accountIds) });
  }
  nodes.push({ id: "urn:cgv:Unclassed:id=0", label: "Unclassed note" });
  return { nodes, edges };
}

/** The actions the arena page's menu offers, by type. */
export const actions: ConceptualActionDef[] = [
  {
    id: "same-owner",
    label: "Find accounts with same owner",
    target: "node",
    applicableTypes: ["Account"],
    query: { language: "sparql", template: "CONSTRUCT { ?other :ownedBy ?owner } WHERE { ?this :ownedBy ?owner . ?other :ownedBy ?owner }" },
    readOnly: true,
  },
  {
    id: "onward",
    label: "Follow transfers onward",
    target: "edge",
    applicableTypes: ["transfersTo"],
    query: { language: "sparql", template: "CONSTRUCT { ?a :transfersTo ?b } WHERE { ?target :transfersTo* ?a . ?a :transfersTo ?b }" },
    readOnly: true,
  },
];

/** What those queries would find. The page has no database, so they run on the made-up data. */
export function answer(action: string, id: string, edges: readonly GraphEdge[]): string[] {
  const from = (source: string, property: string) => edges.filter((edge) => edge.source === source && edge.property === property).map((edge) => edge.target);
  if (action === "same-owner") {
    const owners = new Set(from(id, "ownedBy"));
    return [...owners, ...edges.filter((edge) => edge.property === "ownedBy" && owners.has(edge.target)).map((edge) => edge.source)];
  }
  const found = new Set(edges.filter((edge) => edge.id === id).map((edge) => edge.target));
  for (const account of found) for (const next of from(account, "transfersTo")) found.add(next);
  return [...found];
}

export type LayoutName = "forceAtlas2" | "circular" | "grid";

const base = (id: string, layout: LayoutName): Pick<DisplaySpec, "specVersion" | "id" | "label" | "ontologyRef" | "palette" | "layout"> => ({
  specVersion: "1.0",
  id,
  label: id,
  ontologyRef: ontology.ref,
  palette: { mode: "treeColors", theme: "dark", seed: 7 },
  layout: { algorithm: layout, seed: 7 },
});

const highRisk = {
  id: "high-risk",
  label: "High risk (score 0.8 or more)",
  scope: "node" as const,
  class: "Account",
  when: { property: "riskScore", op: ">=" as const, value: 0.8, missing: { policy: "notEvaluated" as const } },
  apply: { mode: "modulate" as const, modulate: { mix: "semantic.bad", amount: 0.75 }, size: 16 },
};

/** The arena page's own look: every colour from the theme, and size from the number of edges. */
export const accountSpec = (layout: LayoutName): DisplaySpec => ({
  ...base("accounts", layout),
  styles: {
    classes: { Account: { size: 12 }, Party: { size: 12 }, Bank: { size: 15 } },
    defaults: { nodeSize: 10, nodeSizeByDegree: { factor: 0.3, max: 3 } },
    relationships: {
      transfersTo: { width: 1.5 },
      ownedBy: { width: 1 },
      heldAt: { width: 1, opacity: 0.6 },
    },
    rules: [
      { ...highRisk, label: "High risk (0.8 or more)", apply: { color: "semantic.bad", borderColor: "semantic.bad" } },
      {
        id: "large-transfer",
        label: "Large transfer (over 20,000)",
        scope: "edge",
        when: { property: "amount", op: ">", value: 20000 },
        apply: { color: "semantic.warn", width: 2.5 },
      },
    ],
  },
});

/** The specs the harness switches between. Same ontology, same data; only the declared look differs. */
export const specs: Record<string, (layout: LayoutName) => DisplaySpec> = {
  "Derived from the class tree": (layout) => ({
    ...base("derived", layout),
    styles: { classes: {}, relationships: {}, rules: [] },
  }),
  "Risk and large transfers": (layout) => ({
    ...base("risk", layout),
    styles: {
      classes: { Account: { size: 11 }, Party: { size: 8 }, Bank: { size: 18 } },
      relationships: {
        transfersTo: { color: "#80cbc4", width: 1.5 },
        ownedBy: { width: 1, opacity: 0.6, lineStyle: "dotted" },
        heldAt: { width: 1, opacity: 0.35 },
      },
      rules: [
        highRisk,
        {
          id: "large-transfer",
          label: "Large transfer (over 20,000)",
          scope: "edge",
          when: { property: "amount", op: ">", value: 20000 },
          apply: { color: "semantic.warn", width: 4 },
        },
      ],
    },
  }),
  "Restyled by hand": (layout) => ({
    ...base("restyled", layout),
    styles: {
      classes: {
        Account: { color: "#4e79a7", shape: "square", size: 10 },
        VendorAccount: { color: "#f28e2b", shape: "diamond" },
        Party: { color: "#59a14f", shape: "triangle", size: 9 },
        Bank: { color: "#b07aa1", shape: "hexagon", size: 18 },
      },
      relationships: { transfersTo: { color: "#9c755f", width: 2 } },
      rules: [],
    },
  }),
  "Hide accounts with no score": (layout) => ({
    ...base("hide-unscored", layout),
    styles: {
      classes: { Bank: { size: 18 } },
      relationships: {},
      rules: [
        {
          id: "scored-only",
          label: "Scored accounts",
          scope: "node",
          class: "Account",
          when: { property: "riskScore", op: ">=", value: 0, missing: { policy: "hide" } },
          apply: { borderColor: "semantic.good" },
        },
      ],
    },
  }),
};
