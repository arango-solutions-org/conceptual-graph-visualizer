import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { classSummary, describeSparql, typeLinks } from "../src/node.js";

describe("a query for a reader", () => {
  const written = '# Lists banks.\nSELECT ?b WHERE { ?b a <https://example.org/bank#Bank> ; <https://example.org/bank#name> "<x> ?y" }';

  it("is its parts in a row", () => {
    const { text, parts } = describeSparql(written);
    assert.equal(text, written);
    assert.equal(parts.map((part) => part.text).join(""), written);
    assert.deepEqual(parts[0], { text: "# Lists banks.", kind: "comment" });
    assert.ok(parts.some(({ text: part, kind }) => part === '"<x> ?y"' && kind === "value"));
  });

  it("can have prefixes in place of its IRIs", () => {
    const { text, parts } = describeSparql(written, { shorten: true });
    assert.equal(text, '# Lists banks.\nPREFIX bank: <https://example.org/bank#>\nSELECT ?b WHERE { ?b a bank:Bank ; bank:name "<x> ?y" }');
    assert.equal(parts.map((part) => part.text).join(""), text);
  });

  it("is as it was if it cannot be read", () => {
    const broken = 'SELECT ?b WHERE { ?b <https://example.org/bank#name> "open';
    assert.equal(describeSparql(broken, { shorten: true }).text, broken);
    assert.equal(describeSparql("").text, "");
  });
});

describe("classes with their instances", () => {
  const ontology = {
    ref: { system: "external" as const, ontology_id: "bank", version: "1" },
    classes: [{ iri: "Account", label: "Account" }, { iri: "Savings", label: "Savings" }],
    properties: [],
    subClassEdges: [{ subClass: "Savings", superClass: "Account", confidence: 1 }],
  };

  it("link each instance to the node of its class", () => {
    const [link, ...others] = typeLinks(ontology, [{ id: "a1", classes: ["Account", "Savings"] }, ...classSummary(ontology).nodes]);
    assert.deepEqual([link!.source, link!.target, others], ["a1", "Savings", []]);
  });
});
