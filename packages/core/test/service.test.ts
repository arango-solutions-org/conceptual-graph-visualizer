import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { describeEdge, describeNode, type Fetch, graphService, GraphServiceError, type OntologyModel, type SavedQuery, withCitations } from "../src/node.js";

type Call = Parameters<Fetch>;

function answering(status: number, body: unknown): { calls: Call[]; fetch: Fetch } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (...call) => {
      calls.push(call);
      return { ok: status < 400, status, json: async () => { if (body === undefined) throw new Error("not JSON"); return body; } };
    },
  };
}

describe("graphService", () => {
  it("asks each endpoint as the backend serves it", async () => {
    const { calls, fetch } = answering(200, []);
    const service = graphService("/api/v1/", fetch);
    await service.sources();
    await service.ontology("a b/c");
    await service.load("bank");
    await service.expand("bank", { seeds: [{ classIri: "A", keys: { k: 1 } }], hops: 2 });
    await service.query("bank", { query: "SELECT ?a", limit: 5 });
    await service.translate("bank", "Which accounts?");
    await service.translate("bank", "Which accounts?", { timeoutMs: 900 });
    await service.query("bank", { template: "T", inputs: { least: "0.5" } });
    await service.query("bank", { template: "T", nodes: { account: { classIri: "A", keys: { k: 1 } } } });
    const query = { iri: "urn:q", label: "Q", sparql: "SELECT", inputs: [], examples: [] };
    await service.writeQuery({ ...query, turtle: "T", plain: null } as SavedQuery);
    await service.writeQuery({ ...query, offeredOn: [] });
    await service.readQueries(Array.from({ length: 101 }, (_, i) => `T${i}`));
    assert.deepEqual(calls.map(([url, init]) => [init.method, url]), [
      ["GET", "/api/v1/sources"],
      ["GET", "/api/v1/sources/a%20b%2Fc/ontology"],
      ["POST", "/api/v1/sources/bank/load"],
      ["POST", "/api/v1/sources/bank/expand"],
      ["POST", "/api/v1/sources/bank/query"],
      ["POST", "/api/v1/sources/bank/translate"],
      ["POST", "/api/v1/sources/bank/translate"],
      ["POST", "/api/v1/sources/bank/query"],
      ["POST", "/api/v1/sources/bank/query"],
      ["POST", "/api/v1/templates/write"],
      ["POST", "/api/v1/templates/write"],
      ["POST", "/api/v1/templates/read"],
      ["POST", "/api/v1/templates/read"],
    ]);
    assert.equal(calls[2]![1].body, "{}");
    assert.deepEqual(JSON.parse(calls[3]![1].body!), { seeds: [{ classIri: "A", keys: { k: 1 } }], hops: 2 });
    assert.deepEqual(JSON.parse(calls[4]![1].body!), { query: "SELECT ?a", limit: 5 });
    assert.deepEqual(JSON.parse(calls[5]![1].body!), { question: "Which accounts?" });
    assert.deepEqual(JSON.parse(calls[6]![1].body!), { question: "Which accounts?", timeoutMs: 900 });
    assert.deepEqual(JSON.parse(calls[7]![1].body!), { template: "T", inputs: { least: "0.5" } });
    assert.deepEqual(JSON.parse(calls[8]![1].body!), { template: "T", nodes: { account: { classIri: "A", keys: { k: 1 } } } });
    assert.deepEqual(JSON.parse(calls[10]![1].body!), { ...query, offeredOn: [] });
    assert.deepEqual(JSON.parse(calls[9]![1].body!), { ...query, turtle: "T" }, "and nothing that a host added");
    assert.deepEqual(JSON.parse(calls[12]![1].body!), { templates: ["T100"] });
  });

  it("puts its citations on each node and edge, where their details are read", async () => {
    const citations = [{ sourceId: "crm", nativeQuery: "SELECT 1", nativeLanguage: "SQL" }, { sourceId: "crm", nativeQuery: "SELECT 2" }];
    const own = { sourceId: "notes" };
    const nodes = [
      { id: "a", label: "A", provenance: { source: "crm", cites: [0, 1] } },
      { id: "b", label: "B", provenance: { source: "crm", cites: [1, 7], citations: [own] } },
      { id: "c", label: "C", provenance: { source: "crm" } },
    ];
    const edges = [{ id: "e", source: "a", target: "b", provenance: { source: "crm", cites: [1] } }];
    const ontology: OntologyModel = { ref: { system: "external", ontology_id: "o", version: "1" }, classes: [], subClassEdges: [], properties: [] };
    const service = graphService("", answering(200, { nodes, edges, citations }).fetch);
    for (const view of [await service.load("x"), await service.expand("x", { seeds: [] }), await service.query("x", { query: "" })]) {
      const steps = citations.map((citation, i) => ({ ...citation, step: i + 1 }));
      assert.deepEqual(view.nodes.map((node) => describeNode(node, ontology).citations), [steps, [own, citations[1]], []]);
      assert.deepEqual(describeEdge(view.edges[0]!, ontology).citations, [citations[1]]);
      // Views are kept together, and a place counts in its own view only.
      assert.ok(![...view.nodes, ...view.edges].some(({ provenance }) => provenance && "cites" in provenance));
      // One record, however many elements cite it.
      assert.equal(view.nodes[0]!.provenance!.citations![1], view.edges[0]!.provenance!.citations![0]);
      assert.deepEqual(withCitations(view), view);
    }
    assert.deepEqual(nodes[0]!.provenance.cites, [0, 1]);

    // What each query gave a node goes with it, and only there.
    const gave = [{ properties: ["name"] }, {}];
    const told = withCitations({ nodes: [{ id: "a", label: "A", provenance: { cites: [0, 1], gave } }], edges: [], citations });
    assert.deepEqual(told.nodes[0]!.provenance, { citations: [{ ...citations[0], gave: gave[0] }, citations[1]] });
    assert.equal(told.nodes[0]!.provenance!.citations![1], citations[1]);
    const read = describeNode(told.nodes[0]!, ontology).citations[0]!;
    assert.deepEqual(read.properties, [{ iri: "name", label: "name" }]);
  });

  it("raises what the backend says went wrong", async () => {
    const { fetch } = answering(504, { code: "TIMEOUT", message: "Too slow." });
    await assert.rejects(graphService("", fetch).load("bank"), (error) =>
      error instanceof GraphServiceError && error.code === "TIMEOUT" && error.message === "Too slow." && error.status === 504);
  });

  it("does not show an answer it cannot read", async () => {
    for (const [status, body] of [[200, undefined], [500, "<html>"], [422, { detail: [{ input: "secret" }] }]] as const) {
      await assert.rejects(graphService("", answering(status, body).fetch).sources(), { code: "UNEXPECTED", status });
    }
    await assert.rejects(graphService("", async () => { throw new Error("refused"); }).sources(), { code: "UNREACHABLE" });
  });
});
