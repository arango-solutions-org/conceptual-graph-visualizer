import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { browserQueries, buildContextMenu, inputNames, queryAction } from "../src/node.js";

function storage(entries: Record<string, string> = {}) {
  const held = new Map(Object.entries(entries));
  return { held, getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => void held.set(key, value) };
}

describe("saved queries", () => {
  it("are actions on the classes that they are offered on", () => {
    const query = { iri: "urn:1", label: "Owners", sparql: "SELECT ?o", turtle: "T", examples: [], inputs: [{ name: "since", datatype: "date", optional: true }, { name: "account", classIri: "Account" }] };
    assert.equal(queryAction(query), null);
    assert.equal(queryAction({ ...query, offeredOn: [] }), null);
    // With no input for a node there is nothing that the menu could do.
    assert.equal(queryAction({ ...query, inputs: query.inputs.slice(0, 1), offeredOn: ["Account"] }), null);
    assert.equal(queryAction({ ...query, inputs: [{ name: "account", classIri: "Account", noNode: true }], offeredOn: ["Account"] }), null);
    const action = queryAction({ ...query, offeredOn: ["Account"] })!;
    assert.deepEqual(action.parameters, [{ name: "since", type: "date", required: false }, { name: "account", type: "Account", classIri: "Account", required: true }]);
    const ontology = { ref: { system: "external" as const, ontology_id: "bank", version: "1" }, classes: [{ iri: "Account", label: "Account" }, { iri: "Bank", label: "Bank" }], subClassEdges: [], properties: [] };
    const offered = (of: string) => buildContextMenu(ontology, [action], { target: "node", nodes: [{ id: "1", label: "1", class: of }] });
    assert.deepEqual(offered("Account"), [{ kind: "action", id: "urn:1", label: "Owners", nodeInput: "account" }]);
    assert.deepEqual(offered("Bank"), []);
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
