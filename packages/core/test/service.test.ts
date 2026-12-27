import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Fetch, graphService, GraphServiceError } from "../src/index.js";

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
    assert.deepEqual(calls.map(([url, init]) => [init.method, url]), [
      ["GET", "/api/v1/sources"],
      ["GET", "/api/v1/sources/a%20b%2Fc/ontology"],
      ["POST", "/api/v1/sources/bank/load"],
      ["POST", "/api/v1/sources/bank/expand"],
      ["POST", "/api/v1/sources/bank/query"],
      ["POST", "/api/v1/sources/bank/translate"],
      ["POST", "/api/v1/sources/bank/translate"],
    ]);
    assert.equal(calls[2]![1].body, "{}");
    assert.deepEqual(JSON.parse(calls[3]![1].body!), { seeds: [{ classIri: "A", keys: { k: 1 } }], hops: 2 });
    assert.deepEqual(JSON.parse(calls[4]![1].body!), { query: "SELECT ?a", limit: 5 });
    assert.deepEqual(JSON.parse(calls[5]![1].body!), { question: "Which accounts?" });
    assert.deepEqual(JSON.parse(calls[6]![1].body!), { question: "Which accounts?", timeoutMs: 900 });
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
