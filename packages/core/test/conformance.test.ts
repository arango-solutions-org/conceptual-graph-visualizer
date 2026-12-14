import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildContextMenu,
  resolveVisualState,
  type ConceptualActionDef,
  type DisplaySpec,
  type GraphView,
  type OntologyModel,
} from "../src/node.js";

const TAXONOMY: OntologyModel = {
  ref: { system: "aoe", ontology_id: "account-taxonomy", version: "v1.0.0" },
  classes: [
    { iri: "Account", label: "Account", labelProperty: "name" },
    { iri: "CustomerAccount", label: "Customer Account" },
    { iri: "VendorAccount", label: "Vendor Account" },
    { iri: "TierOneCustomer", label: "Tier One Customer" },
    { iri: "HybridAccount", label: "Hybrid Account" },
  ],
  subClassEdges: [
    { subClass: "CustomerAccount", superClass: "Account", confidence: 1.0 },
    { subClass: "VendorAccount", superClass: "Account", confidence: 1.0 },
    { subClass: "TierOneCustomer", superClass: "CustomerAccount", confidence: 0.72, proposed: true },
    { subClass: "HybridAccount", superClass: "CustomerAccount", confidence: 1.0 },
    { subClass: "HybridAccount", superClass: "VendorAccount", confidence: 1.0 },
  ],
  properties: [
    { iri: "riskScore", label: "Risk Score", kind: "datatype", domain: ["Account"], range: ["number"], nullable: true },
    { iri: "transfersTo", label: "Transfers To", kind: "object", domain: ["Account"], range: ["Account"] },
    {
      iri: "ownedBy",
      label: "Owned By (FK)",
      kind: "object",
      domain: ["CustomerAccount"],
      range: ["Account"],
      unsupportedInMvp: true,
      unsupportedReason: "FOREIGN_KEY traversal is not supported yet.",
    },
  ],
};

const SPEC: DisplaySpec = {
  specVersion: "1.0",
  id: "golden-account-spec",
  label: "Golden Account Spec",
  ontologyRef: { system: "aoe", ontology_id: "account-taxonomy", version: "v1.0.0" },
  palette: { mode: "treeColors", theme: "dark", seed: 7 },
  styles: {
    classes: {
      Account: { shape: "circle", icon: "bank", size: 12 },
      CustomerAccount: { color: "#4e79a7", shape: "square" },
      VendorAccount: { color: "#f28e2b", shape: "diamond" },
    },
    relationships: {
      transfersTo: { color: "#80cbc4", width: 2.5, lineStyle: "solid" },
    },
    rules: [
      {
        id: "high-risk-modulate",
        label: "High Risk Modulation",
        scope: "node",
        class: "Account",
        priority: 10,
        when: {
          property: "riskScore",
          op: ">=",
          value: 0.8,
          missing: { policy: "notEvaluated" },
        },
        apply: {
          mode: "modulate",
          modulate: { mix: "semantic.bad", amount: 0.5 },
          borderColor: "semantic.bad",
        },
      },
    ],
  },
  layout: { algorithm: "forceAtlas2", seed: 7 },
};

function makeGraphView(): GraphView {
  return {
    nodes: [
      {
        id: "urn:cgv:Account:tenant=acme:id=A1",
        label: "A1 fallback",
        class: "TierOneCustomer",
        classes: ["Account", "CustomerAccount", "TierOneCustomer"],
        identityKind: "canonical",
        attributes: { name: "Acme Corp", riskScore: 0.92 },
        attributeState: { name: "present", riskScore: "present" },
      },
      {
        id: "urn:cgv:Account:tenant=acme:id=A2",
        label: "A2 Null Risk",
        class: "VendorAccount",
        classes: ["VendorAccount"],
        identityKind: "canonical",
        attributes: { riskScore: null },
        attributeState: { riskScore: "null" },
      },
      {
        id: "urn:cgv:Account:tenant=acme:id=A3",
        label: "A3 Partial",
        class: "CustomerAccount",
        classes: ["CustomerAccount"],
        identityKind: "canonical",
        attributes: {},
        attributeState: { riskScore: "partial" },
      },
      {
        id: "urn:cgv:Unknown:id=U1",
        label: "Unclassed Node",
        class: "MysteryClass",
        classes: ["MysteryClass"],
        identityKind: "ephemeral",
        attributes: {},
      },
      {
        id: "urn:cgv:Account:tenant=acme:id=H1",
        label: "Hybrid Multi-Label",
        classes: ["VendorAccount", "CustomerAccount"],
        identityKind: "canonical",
        attributes: { name: "Hybrid Co", riskScore: 0.1 },
      },
    ],
    edges: [
      {
        id: "urn:cgv:edge:transfersTo:A1->A2",
        source: "urn:cgv:Account:tenant=acme:id=A1",
        target: "urn:cgv:Account:tenant=acme:id=A2",
        property: "transfersTo",
        label: "transfers",
      },
      {
        // Dangling edge should be canonically dropped
        id: "urn:cgv:edge:dangling",
        source: "urn:cgv:Account:tenant=acme:id=A1",
        target: "urn:cgv:Account:missing",
        property: "transfersTo",
      },
    ],
    meta: {
      seedless: false,
      abstractionLevel: "instance",
    },
  };
}

describe("resolveVisualState conformance", () => {
  it("resolves Fresnel inheritance, proposed confidence opacity, 3-valued null/partial, unknown class, and multi-class tie-break", () => {
    const state = resolveVisualState(SPEC, makeGraphView(), TAXONOMY, { theme: "dark" });

    // 1. Subclass inheritance + proposed confidence + rule modulation
    const a1 = state.nodes["urn:cgv:Account:tenant=acme:id=A1"]!;
    assert.equal(a1.resolvedClass, "TierOneCustomer");
    assert.equal(a1.shape, "square"); // inherited from CustomerAccount
    assert.equal(a1.icon, "bank"); // inherited from Account
    assert.equal(a1.size, 12); // inherited from Account
    assert.equal(a1.label, "Acme Corp"); // from Account.labelProperty = "name"
    assert.equal(a1.isProposed, true);
    assert.equal(a1.confidence, 0.72);
    assert.equal(a1.opacity, 0.72); // uncertainty rendered visibly
    assert.equal(a1.borderColor, "#f87171"); // semantic.bad in dark theme
    assert.notEqual(a1.color, "#4e79a7"); // modulated toward semantic.bad
    assert.equal(a1.status, "evaluated");

    // 2. Null attribute triggers missing.policy = "notEvaluated" rather than matching/failing silently
    const a2 = state.nodes["urn:cgv:Account:tenant=acme:id=A2"]!;
    assert.equal(a2.resolvedClass, "VendorAccount");
    assert.equal(a2.shape, "diamond");
    assert.equal(a2.status, "not-evaluated");

    // 3. Partial attribute never evaluates as absent/false -> status = "partial" + reduced opacity
    const a3 = state.nodes["urn:cgv:Account:tenant=acme:id=A3"]!;
    assert.equal(a3.status, "partial");
    assert.ok(a3.opacity <= 0.7);

    // 4. Unknown class -> explicit "not-evaluated", never sniffed
    const u1 = state.nodes["urn:cgv:Unknown:id=U1"]!;
    assert.equal(u1.resolvedClass, null);
    assert.equal(u1.status, "not-evaluated");

    // 5. Multi-class LABELS tie-break: same depth & confidence -> lexicographically first IRI wins
    const h1 = state.nodes["urn:cgv:Account:tenant=acme:id=H1"]!;
    assert.equal(h1.resolvedClass, "CustomerAccount"); // "CustomerAccount" < "VendorAccount"
    assert.equal(state.diagnostics.ambiguousPrecedenceNodeCount, 1);

    // 6. Dangling edge dropped; real edge styled via relationship style
    assert.equal(Object.keys(state.edges).length, 1);
    const e1 = state.edges["urn:cgv:edge:transfersTo:A1->A2"]!;
    assert.equal(e1.color, "#80cbc4");
    assert.equal(e1.width, 2.5);
  });

  it("is 100% invariant to input node/edge ordering (physical-layout invariance prerequisite)", () => {
    const view1 = makeGraphView();
    const view2: GraphView = {
      ...view1,
      nodes: [...view1.nodes].reverse(),
      edges: [...view1.edges].reverse(),
    };

    const s1 = resolveVisualState(SPEC, view1, TAXONOMY, { theme: "dark" });
    const s2 = resolveVisualState(SPEC, view2, TAXONOMY, { theme: "dark" });

    assert.deepEqual(s1, s2);
    assert.deepEqual(Object.keys(s1.nodes), Object.keys(s2.nodes));
  });

  it("preserves frozen coordinates on paint-only updates (paint never relayouts)", () => {
    const view = makeGraphView();
    const darkState = resolveVisualState(SPEC, view, TAXONOMY, { theme: "dark" });
    const frozen = new Map(
      Object.values(darkState.nodes).map((n) => [n.id, { x: n.x, y: n.y }])
    );
    const lightState = resolveVisualState(SPEC, view, TAXONOMY, {
      theme: "light",
      frozenPositions: frozen,
    });

    for (const id of Object.keys(darkState.nodes)) {
      assert.equal(lightState.nodes[id]!.x, darkState.nodes[id]!.x);
      assert.equal(lightState.nodes[id]!.y, darkState.nodes[id]!.y);
    }
  });

  it("supports seedless query-result graphs with ephemeral identities", () => {
    const seedless: GraphView = {
      nodes: [
        {
          id: "urn:cgv:ephemeral:n1",
          label: "Anon 1",
          classes: ["CustomerAccount"],
          identityKind: "ephemeral",
          attributes: { name: "Anon Co", riskScore: 0.2 },
        },
        {
          id: "urn:cgv:ephemeral:n2",
          label: "Anon 2 (missing riskScore)",
          classes: ["CustomerAccount"],
          identityKind: "ephemeral",
        },
      ],
      edges: [],
      meta: { seedless: true, partial: false, abstractionLevel: "instance" },
    };
    const state = resolveVisualState(SPEC, seedless, TAXONOMY);
    assert.equal(state.nodes["urn:cgv:ephemeral:n1"]!.resolvedClass, "CustomerAccount");
    assert.equal(state.nodes["urn:cgv:ephemeral:n1"]!.status, "evaluated");
    assert.equal(state.nodes["urn:cgv:ephemeral:n1"]!.label, "Anon Co");
    assert.equal(state.nodes["urn:cgv:ephemeral:n2"]!.status, "not-evaluated");
  });
});

describe("buildContextMenu type-scoped actions & expand", () => {
  const ACTIONS: ConceptualActionDef[] = [
    {
      id: "act-account-audit",
      label: "Audit Account Trail",
      target: "node",
      applicableTypes: ["Account"],
      query: { language: "sparql", template: "CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }" },
      readOnly: true,
    },
    {
      id: "act-customer-kyc",
      label: "Run Customer KYC Neighborhood",
      target: "node",
      applicableTypes: ["CustomerAccount"],
      query: { language: "sparql", template: "CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }" },
      readOnly: true,
      permissionRef: "example:kyc:read",
    },
    {
      id: "act-vendor-only",
      label: "Vendor Invoice Check",
      target: "node",
      applicableTypes: ["VendorAccount"],
      query: { language: "sparql", template: "CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }" },
      readOnly: true,
    },
  ];

  it("offers subclass-matched actions and disabled FK expand with explicit reason for CustomerAccount", () => {
    const view = makeGraphView();
    const customerNode = view.nodes[0]!; // TierOneCustomer -> CustomerAccount -> Account
    const menu = buildContextMenu(TAXONOMY, ACTIONS, { target: "node", nodes: [customerNode] });

    const ids = menu.map((m) => m.id);
    assert.ok(ids.includes("act-account-audit"));
    assert.ok(ids.includes("act-customer-kyc"));
    assert.ok(!ids.includes("act-vendor-only"));

    const fkExpand = menu.find((m) => m.id === "expand:ownedBy");
    assert.ok(fkExpand);
    assert.equal(fkExpand.disabled, true);
    assert.ok(fkExpand.disabledReason?.includes("not supported yet"));
  });

  it("intersects applicable actions across multi-select (Customer + Vendor -> only Account action)", () => {
    const view = makeGraphView();
    const menu = buildContextMenu(TAXONOMY, ACTIONS, {
      target: "node",
      nodes: [view.nodes[0]!, view.nodes[1]!],
    });
    const actionIds = menu.filter((m) => m.kind === "action").map((m) => m.id);
    assert.deepEqual(actionIds, ["act-account-audit"]);
  });
});
