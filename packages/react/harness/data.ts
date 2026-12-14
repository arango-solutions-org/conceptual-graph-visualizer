// Made-up data for the harness: an account taxonomy, a graph of any size generated from a
// seed, and a few specs that differ in ways worth seeing side by side.

import type { DisplaySpec, GraphEdge, GraphNode, GraphView, OntologyModel } from "@cgv/core";

export const ontology: OntologyModel = {
  ref: { system: "external", ontology_id: "harness-accounts", version: "v1" },
  classes: [
    { iri: "Party", label: "Party", labelProperty: "name" },
    { iri: "Person", label: "Person" },
    { iri: "Organization", label: "Organization" },
    { iri: "Bank", label: "Bank" },
    { iri: "Account", label: "Account", labelProperty: "name" },
    { iri: "CustomerAccount", label: "Customer Account" },
    { iri: "TierOneCustomer", label: "Tier One Customer" },
    { iri: "VendorAccount", label: "Vendor Account" },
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
    { iri: "riskScore", label: "Risk Score", kind: "datatype", domain: ["Account"], range: ["number"], nullable: true },
    { iri: "amount", label: "Amount", kind: "datatype", domain: [], range: ["number"] },
    { iri: "transfersTo", label: "Transfers To", kind: "object", domain: ["Account"], range: ["Account"] },
    { iri: "ownedBy", label: "Owned By", kind: "object", domain: ["Account"], range: ["Party"] },
    { iri: "heldAt", label: "Held At", kind: "object", domain: ["Account"], range: ["Bank"] },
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

const ACCOUNT_CLASSES = ["CustomerAccount", "CustomerAccount", "CustomerAccount", "VendorAccount", "VendorAccount", "TierOneCustomer"];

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
    nodes.push({ id, label: `Bank ${i}`, class: "Bank", attributes: { name: `Bank ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? i : ""}` } });
    return id;
  });
  const personIds = Array.from({ length: people }, (_, i) => {
    const id = `urn:cgv:Party:id=person-${i}`;
    nodes.push({ id, label: `Person ${i}`, class: "Person", attributes: { name: `Person ${i}` } });
    return id;
  });
  const accountIds = Array.from({ length: accounts }, (_, i) => {
    const id = `urn:cgv:Account:id=${1000 + i}`;
    const scored = random();
    const node: GraphNode = { id, label: `Account ${1000 + i}`, class: pick(ACCOUNT_CLASSES), attributes: { name: `Acct ${1000 + i}` } };
    if (scored < 0.75) node.attributes!.riskScore = Math.round(random() ** 2 * 100) / 100;
    else if (scored < 0.9) node.attributes!.riskScore = null;
    else node.attributeState = { riskScore: "partial" }; // not loaded yet, which is not the same as absent
    nodes.push(node);
    edges.push({ id: `urn:cgv:edge:ownedBy:${i}`, source: id, target: pick(personIds), property: "ownedBy" });
    edges.push({ id: `urn:cgv:edge:heldAt:${i}`, source: id, target: pick(bankIds), property: "heldAt" });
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
