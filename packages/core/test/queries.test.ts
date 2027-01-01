import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { browserQueries, buildContextMenu, CANVAS, inputNames, queryActions, type ContextMenuContext, type SavedQuery } from "../src/node.js";

function storage(entries: Record<string, string> = {}) {
  const held = new Map(Object.entries(entries));
  return { held, getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => void held.set(key, value) };
}

describe("saved queries", () => {
  it("are actions on what they are offered on", () => {
    const query = { iri: "urn:1", label: "Owners", sparql: "SELECT ?o", turtle: "T", examples: [], inputs: [{ name: "since", datatype: "date", optional: true }, { name: "account", classIri: "Account" }] };
    const ontology = { ref: { system: "external" as const, ontology_id: "bank", version: "1" }, iri: "urn:bank", classes: [{ iri: "Account", label: "Account" }, { iri: "Bank", label: "Bank" }], subClassEdges: [], properties: [] };
    const node = (of: string) => ({ id: of, label: of, class: of });
    const at = (more: Partial<SavedQuery>, context: ContextMenuContext) => buildContextMenu(ontology, queryActions({ ...query, ...more }), context);
    const onNode = (of: string): ContextMenuContext => ({ target: "node", nodes: [node(of)] });
    const said = { kind: "action", id: "urn:1", label: "Owners" };
    assert.deepEqual(queryActions(query), []);
    assert.deepEqual(queryActions({ ...query, offeredOn: [] }), []);
    assert.deepEqual(queryActions({ ...query, offeredOn: ["Account"] })[0]!.parameters, [{ name: "since", type: "date", required: false }, { name: "account", type: "Account", classIri: "Account", required: true }]);
    assert.deepEqual(at({ offeredOn: ["Account"] }, onNode("Account")), [{ ...said, nodeInput: "account" }]);
    assert.deepEqual(at({ offeredOn: ["Account"] }, onNode("Bank")), []);
    assert.deepEqual(at({ offeredOn: ["Account"] }, { target: "canvas" }), []);
    // With no input for a node there is nothing that the menu of one could do.
    assert.deepEqual(at({ offeredOn: ["Account"], inputs: query.inputs.slice(0, 1) }, onNode("Account")), []);
    assert.deepEqual(at({ offeredOn: ["Account"], inputs: [{ name: "account", classIri: "Account", noNode: true }] }, onNode("Account")), []);

    const edge: ContextMenuContext = { target: "edge", edgeProperty: "sends", ends: { source: node("Account"), target: node("Bank") } };
    const ends = [{ name: "sourceNode", classIri: "Account", end: "source" as const }, { name: "targetNode", classIri: "Bank", end: "target" as const }];
    assert.deepEqual(at({ offeredOn: ["sends"], inputs: ends }, edge), [{ ...said, edgeInputs: { source: "sourceNode", target: "targetNode" } }]);
    assert.deepEqual(at({ offeredOn: ["sends"], inputs: ends }, { ...edge, edgeProperty: "owns" }), []);
    assert.deepEqual(at({ offeredOn: ["sends"] }, edge), []);
    // Nothing could fill an input for an end that can take no node, and it is never asked for.
    const [from, to] = [ends[0]!, { ...ends[1]!, noNode: true }];
    assert.equal(at({ offeredOn: ["sends"], inputs: [from, to] }, edge)[0]!.disabled, true);
    assert.deepEqual(at({ offeredOn: ["sends"], inputs: [from, { ...to, optional: true }] }, edge), [{ ...said, edgeInputs: { source: "sourceNode" } }]);
    assert.deepEqual(at({ offeredOn: ["sends"], inputs: [to] }, edge), []);
    assert.equal(at({ offeredOn: ["sends"], inputs: ends }, { ...edge, ends: { source: node("Bank"), target: node("Bank") } })[0]!.disabled, true);

    const scored = { ...ontology, properties: [{ iri: "score", label: "Score", kind: "datatype" as const, domain: ["Account"], range: [] }] };
    const own = { ...query, offeredOn: ["Account", "sends"], inputs: [{ name: "score", datatype: "decimal", property: "score" }] };
    const taking = (given: SavedQuery, context: ContextMenuContext) => buildContextMenu(scored, queryActions(given), context);
    const has = { ...node("Account"), attributes: { score: 0.5, other: "x" } };
    assert.deepEqual(taking(own, { target: "node", nodes: [has] }), [{ ...said, values: [{ score: "0.5" }] }]);
    assert.deepEqual(taking(own, { target: "node", nodes: [{ ...node("Account"), attributeState: { score: "partial" }, locator: { classIri: "Account", keys: { score: 2 } } }] }), [{ ...said, values: [{ score: "2" }] }]);
    assert.deepEqual(taking(own, onNode("Account")), [{ ...said, disabled: true, disabledReason: "Score is not known here." }]);
    const masked = { ...node("Account"), attributeState: { score: "masked" as const } };
    for (const optional of [false, true]) {
      // Left out, it would make the query find more, and nobody would know why.
      assert.deepEqual(taking({ ...own, inputs: [{ ...own.inputs[0]!, optional }] }, { target: "node", nodes: [masked] }), [{ ...said, disabled: true, disabledReason: "Score is hidden by policy." }]);
    }
    // Also if an earlier answer gave it as the key.
    assert.equal(taking(own, { target: "node", nodes: [{ ...masked, locator: { classIri: "Account", keys: { score: 2 } } }] })[0]!.disabledReason, "Score is hidden by policy.");
    assert.deepEqual(taking(own, { ...edge, attributes: { score: 3 } }), [{ ...said, values: [{ score: "3" }] }]);
    assert.deepEqual(taking({ ...own, inputs: [{ name: "least", datatype: "decimal", property: "least" }] }, onNode("Account")), []);

    for (const canvas of [CANVAS, "urn:bank"]) assert.deepEqual(at({ offeredOn: [canvas] }, { target: "canvas" }), [said]);
  });

  it("are kept by ontology, and one takes the place of the one with its IRI", async () => {
    const store = browserQueries(storage());
    await store.put("bank", { iri: "urn:1", turtle: "a" });
    await store.put("bank", { iri: "urn:2", turtle: "b" });
    await store.put("bank", { iri: "urn:1", turtle: "c" });
    assert.deepEqual(await store.list("bank"), [{ iri: "urn:1", turtle: "c" }, { iri: "urn:2", turtle: "b" }]);
    assert.deepEqual(await store.list("other"), []);
    await store.remove("bank", "urn:1");
    assert.deepEqual(await store.list("bank"), [{ iri: "urn:2", turtle: "b" }]);
  });

  it("are not written over when they cannot be read", async () => {
    for (const text of ["{", "{}", '[{"iri": 1}]']) {
      const kept = storage({ "cgv-queries:bank": text });
      const store = browserQueries(kept);
      await assert.rejects(store.list("bank"), /cannot be read/);
      await assert.rejects(store.put("bank", { iri: "urn:1", turtle: "a" }), /cannot be read/);
      assert.equal(kept.held.get("cgv-queries:bank"), text);
    }
  });
});

describe("inputNames", () => {
  it("finds what a query asks for, in its order", () => {
    assert.deepEqual(inputNames("SELECT ?a WHERE { ?a <urn:p> $held ; <urn:r> ?r FILTER(?r > $min && ?r < $größe || $min = 1) }"), ["held", "min", "größe"]);
    assert.deepEqual(inputNames("SELECT ?a { ?a ?b ?c }"), []);
  });

  it("leaves out the variables of the query itself", () => {
    assert.deepEqual(inputNames("SELECT $a (COUNT($b) AS $n) WHERE { $a <urn:p> $b ; <urn:q> $c . ?c <urn:r> $d }"), ["d"]);
    assert.deepEqual(inputNames("SELECT * WHERE { $s $p $o }"), [], "it writes all of its variables this way");
    assert.deepEqual(inputNames("SELECT * WHERE { ?s ?p $o }"), ["o"]);
    assert.deepEqual(inputNames("select ?a { ?a <urn:p> $b BIND(1 as $one) FILTER(?a > $one) { select $b (max(?x) as $c) { ?x ?y $z } } ?a <urn:q> $c }"), ["z"]);
    assert.deepEqual(inputNames("SELECT ?a { ?a c:select $b ; c:as $d }"), ["b", "d"], "names that look like keywords");
    assert.deepEqual(inputNames("SELECT ?a { ?a ?b ?c VALUES $x { 1 2 } VALUES ($y $z) { (1 $n) } FILTER(?c = $x + $y) }"), ["n"]);
  });

  it("does not look into text, names and comments", () => {
    const sparql = `PREFIX c: <urn:$no#> # $no
      SELECT ?a WHERE { ?a <urn:x#$no> "$no \\" $no" ; c:p '$no' ; c:q """ " $no """ ; c:r $yes . # $no
      FILTER(?a < $two && 3 > 2) }`;
    assert.deepEqual(inputNames(sparql), ["yes", "two"]);
    assert.deepEqual(inputNames("SELECT ?a { ?a c:x\\#y $n ; c:it\\'s $m . ?a c:b '$no' }"), ["n", "m"], "escapes in a name");
    assert.deepEqual(inputNames("SELECT ?a { ?a <urn:p> $gro\u0308\u00DFe }"), ["gro\u0308\u00DFe"]);
  });
});
