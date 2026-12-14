import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateSpec, type DisplaySpec, type OntologyModel } from "../src/node.js";

const SAMPLE_ONTOLOGY: OntologyModel = {
  ref: {
    system: "aoe",
    ontology_id: "account-taxonomy",
    version: "v1.0.0",
  },
  classes: [
    { iri: "Account", label: "Account", labelProperty: "name" },
    { iri: "CustomerAccount", label: "Customer Account" },
    { iri: "VendorAccount", label: "Vendor Account" },
    { iri: "TierOneCustomer", label: "Tier One Customer" },
  ],
  subClassEdges: [
    { subClass: "CustomerAccount", superClass: "Account", confidence: 1.0 },
    { subClass: "VendorAccount", superClass: "Account", confidence: 1.0 },
    { subClass: "TierOneCustomer", superClass: "CustomerAccount", confidence: 1.0 },
  ],
  properties: [
    {
      iri: "riskScore",
      label: "Risk Score",
      kind: "datatype",
      domain: ["Account"],
      range: ["number"],
      nullable: true,
    },
    {
      iri: "tier",
      label: "Customer Tier",
      kind: "datatype",
      domain: ["CustomerAccount"],
      range: ["string"],
      nullable: false,
    },
    {
      iri: "transfersTo",
      label: "Transfers To",
      kind: "object",
      domain: ["Account"],
      range: ["Account"],
    },
  ],
};

function validSpec(): DisplaySpec {
  return {
    specVersion: "1.0",
    id: "spec-account-risk",
    label: "Account Risk View",
    ontologyRef: {
      system: "aoe",
      ontology_id: "account-taxonomy",
      version: "v1.0.0",
    },
    palette: {
      mode: "treeColors",
      theme: "dark",
      seed: 42,
    },
    styles: {
      classes: {
        Account: { color: "#4e79a7", shape: "circle", icon: "user" },
        CustomerAccount: { shape: "square", labelAttribute: "name" },
      },
      relationships: {
        transfersTo: { color: "#9aa0a6", width: 2, lineStyle: "solid" },
      },
      rules: [
        {
          id: "high-risk",
          label: "High Risk Account",
          scope: "node",
          class: "Account",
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
    layout: { algorithm: "forceAtlas2", seed: 42 },
  };
}

describe("validateSpec", () => {
  it("accepts a valid canonical spec with zero errors", () => {
    const res = validateSpec(validSpec(), SAMPLE_ONTOLOGY);
    assert.equal(res.valid, true, JSON.stringify(res.errors, null, 2));
    assert.equal(res.errors.length, 0);
  });

  it("rejects physical leakage keys like collection, nodeConfigMap, _id, and collection: prefixes", () => {
    const bad: Record<string, unknown> = {
      ...validSpec(),
      collection: "accounts",
      styles: {
        classes: {
          "accounts:Account": { color: "#ff0000" },
        },
      },
    };
    const res = validateSpec(bad, SAMPLE_ONTOLOGY);
    assert.equal(res.valid, false);
    const paths = res.errors.map((e) => e.path);
    assert.ok(paths.includes("/collection"), `expected /collection in ${paths}`);
    assert.ok(
      res.errors.some((e) => e.code === "PHYSICAL_LEAKAGE" && e.path.includes("accounts:Account"))
    );
  });

  it("rejects double-equals '==' operator with exact JSON pointer and '=' suggestion", () => {
    const spec = validSpec();
    (spec.styles.rules![0]!.when as { op: string }).op = "==";
    const res = validateSpec(spec, SAMPLE_ONTOLOGY);
    assert.equal(res.valid, false);
    const err = res.errors.find((e) => e.code === "INVALID_OPERATOR");
    assert.ok(err);
    assert.equal(err.path, "/styles/rules/0/when/op");
    assert.ok(err.suggestion?.includes('"="'));
  });

  it("rejects non-canonical '#/controls/...' $ref and suggests { $control }", () => {
    const spec = validSpec();
    (spec.styles.rules![0]!.when as { value: unknown }).value = {
      $ref: "#/controls/riskThreshold",
    };
    const res = validateSpec(spec, SAMPLE_ONTOLOGY);
    assert.equal(res.valid, false);
    const err = res.errors.find((e) => e.code === "NON_CANONICAL_CONTROL_REF");
    assert.ok(err);
    assert.equal(err.path, "/styles/rules/0/when/value/$ref");
    assert.ok(err.suggestion?.includes('"$control": "riskThreshold"'));
  });

  it("rejects deferred source./target. cross-scope property paths in v1.0", () => {
    const spec = validSpec();
    spec.styles.rules!.push({
      id: "edge-cross-scope",
      label: "Edge cross-scope check",
      scope: "edge",
      when: { property: "source.riskScore", op: ">", value: 0.5 },
      apply: { color: "#ff0000" },
    });
    const res = validateSpec(spec, SAMPLE_ONTOLOGY);
    assert.equal(res.valid, false);
    const err = res.errors.find((e) => e.code === "DEFERRED_CROSS_SCOPE_QUALIFIER");
    assert.ok(err);
    assert.equal(err.path, "/styles/rules/1/when/property");
  });

  it("rejects fa6-solid: icon names", () => {
    const spec = validSpec();
    spec.styles.classes!.Account!.icon = "fa6-solid:user";
    const res = validateSpec(spec, SAMPLE_ONTOLOGY);
    assert.equal(res.valid, false);
    const err = res.errors.find((e) => e.code === "INVALID_ICON_PREFIX");
    assert.ok(err);
    assert.equal(err.path, "/styles/classes/Account/icon");
    assert.ok(err.suggestion?.includes('"user"'));
  });

  it("flags unknown class IRIs with nearest Levenshtein suggestion", () => {
    const spec = validSpec();
    spec.styles.classes!["CustomerAccont"] = { shape: "diamond" };
    const res = validateSpec(spec, SAMPLE_ONTOLOGY);
    assert.equal(res.valid, false);
    const err = res.errors.find((e) => e.code === "UNKNOWN_CLASS");
    assert.ok(err);
    assert.ok(err.suggestion?.includes("CustomerAccount"));
  });

  it("rejects rule whose property domain does not cover the rule class", () => {
    const spec = validSpec();
    spec.styles.rules!.push({
      id: "wrong-domain",
      label: "Wrong Domain",
      scope: "node",
      class: "VendorAccount",
      when: { property: "tier", op: "=", value: "gold" },
      apply: { color: "#ffd700" },
    });
    const res = validateSpec(spec, SAMPLE_ONTOLOGY);
    assert.equal(res.valid, false);
    const err = res.errors.find((e) => e.code === "DOMAIN_MISMATCH");
    assert.ok(err);
    assert.equal(err.path, "/styles/rules/1/when/property");
  });

  it("requires explicit missing policy on nullable properties", () => {
    const spec = validSpec();
    delete spec.styles.rules![0]!.when.missing;
    const res = validateSpec(spec, SAMPLE_ONTOLOGY);
    assert.equal(res.valid, false);
    const err = res.errors.find((e) => e.code === "MISSING_NULL_POLICY");
    assert.ok(err);
    assert.equal(err.path, "/styles/rules/0/when/missing");
  });

  it("emits warnings for unpinned working ontologyRef, hue-only encoding, and DAG multiple inheritance", () => {
    const spec = validSpec();
    spec.ontologyRef = { system: "aoe", ontology_id: "account-taxonomy", version: "working" };
    spec.styles.classes!.VendorAccount = { color: "#e15759" }; // hue-only without shape/icon

    const dagOntology: OntologyModel = {
      ...SAMPLE_ONTOLOGY,
      classes: [...SAMPLE_ONTOLOGY.classes, { iri: "HybridAccount", label: "Hybrid" }],
      subClassEdges: [
        ...SAMPLE_ONTOLOGY.subClassEdges,
        { subClass: "HybridAccount", superClass: "CustomerAccount", confidence: 1.0 },
        { subClass: "HybridAccount", superClass: "VendorAccount", confidence: 1.0 },
      ],
    };

    const res = validateSpec(spec, dagOntology);
    assert.equal(res.valid, true);
    const codes = new Set(res.warnings.map((w) => w.code));
    assert.ok(codes.has("UNPINNED_WORKING_VERSION"));
    assert.ok(codes.has("HUE_ONLY_ENCODING"));
    assert.ok(codes.has("DAG_MULTIPLE_INHERITANCE"));
  });
});
