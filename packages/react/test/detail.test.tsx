import assert from "node:assert/strict";
import { test } from "node:test";

import type { GraphEdge, GraphNode, GraphViewMeta, RefusalInfo } from "@cgv/core";
import { renderToStaticMarkup } from "react-dom/server";

import { GraphDetailPanel, type GraphDetailPanelProps } from "../src/GraphDetailPanel.js";
import { GraphEmpty } from "../src/GraphEmpty.js";
import { GraphStatusBanner } from "../src/GraphStatusBanner.js";
import { conformance } from "./fixtures.js";

const text = (html: string) => html.replace(/<[^>]+>/g, "\n").replace(/\n+/g, "\n").trim().split("\n").map((line) => line.replaceAll("&quot;", '"').replaceAll("&#x27;", "'"));
const panel = (element: GraphNode | GraphEdge, props: Partial<GraphDetailPanelProps> = {}) =>
  renderToStaticMarkup(<GraphDetailPanel element={element} ontology={conformance.ontology} {...props} />);
const banner = (meta: Partial<GraphViewMeta> | null, refused?: RefusalInfo) => renderToStaticMarkup(<GraphStatusBanner meta={meta} refused={refused ?? null} />);

test("the banner says nothing about a whole result", () => {
  assert.equal(banner(null), "");
  assert.equal(banner({ abstractionLevel: "instance", partial: false }), "");
});

test("the banner says what is missing, and a refusal first and as an alert", () => {
  const html = banner({
    partial: true, failedSources: ["crm", "ledger"], withheldSources: 1,
    staleSources: [{ source: "risk", asOf: "2026-11-30" }, { source: "kyc" }], truncated: { shown: 200, total: 1204, reason: "row limit" },
  }, { code: "ADMISSION_REFUSED", message: "Too many nodes." });
  assert.deepEqual(text(html), [
    "Too many nodes.", "No answer from crm and ledger", "1 source withheld by policy", "Out of date: risk (2026-11-30) and kyc", "Showing 200 of 1,204 (row limit)",
  ]);
  assert.equal(html.match(/role="alert"/g)?.length, 1);
  assert.ok(html.indexOf('role="alert"') < html.indexOf('role="status"'));
  assert.deepEqual(text(banner({ partial: true })), ["Some sources gave no answer"]);
  assert.deepEqual(text(banner({ refusal: { code: "UNANSWERABLE", message: "" } })), ["Refused (UNANSWERABLE)"]);
});

test("a status that cannot be read is said, not dropped", () => {
  const html = banner({ failedSources: "crm" } as unknown as GraphViewMeta);
  assert.match(html, /role="alert"/);
  assert.match(html, /could not be read/);
});

test("an empty canvas shows a refusal instead of an empty success", () => {
  const canvas = (meta?: GraphViewMeta, message = "Nothing to draw.") => renderToStaticMarkup(<GraphEmpty meta={meta} message={message} />);
  const refused: GraphViewMeta = { abstractionLevel: "instance", refusal: { code: "X", message: "Not allowed." } };
  assert.deepEqual(text(canvas()), ["Nothing to draw."]);
  assert.deepEqual(text(canvas(refused)), ["Not allowed."]);
  assert.match(canvas(refused), /role="alert"/);
  assert.deepEqual(text(canvas(refused, "No accounts.")), ["Not allowed."]);
  assert.deepEqual(text(canvas({ abstractionLevel: "instance", partial: true }, "No accounts.")), ["Some sources gave no answer"]);
  assert.deepEqual(text(canvas(refused, "")), [""]);
});

test("the panel keeps a value, no value, and one not loaded apart", () => {
  const lines = text(panel({
    id: "a7", label: "Account 7", class: "VendorAccount", attributes: { riskScore: null, active: false, limit: 0 }, attributeState: { owner: "partial", limit: "partial" },
  }, { children: <button type="button">Expand</button> }));
  const after = (label: string) => lines[lines.indexOf(label) + 1];
  assert.equal(lines[1], "Account 7");
  assert.ok(lines.indexOf("Expand") > lines.indexOf("a7"));
  assert.equal(after("owner"), "Not loaded");
  assert.equal(after("active"), "No");
  assert.equal(after("limit"), "0 (incomplete)");
  assert.ok(lines.includes("Not set"));
  assert.ok(!lines.includes("Sources"));
  assert.equal(text(panel({ id: "x", label: "X", class: "Mystery" }))[0], "Mystery (unknown class)");
  assert.equal(text(panel({ id: "x", label: "X" }))[0], "No class");
});

test("the panel lists each source with its queries, and tells nothing of a withheld one", () => {
  const html = panel({
    id: "a", label: "A", provenance: {
      citations: [
        { source_id: "crm", kind: "postgres", native_language: "SQL", native_query: "SELECT 1", sparql: "SELECT ?a", source_objects: ["account"], row_count: 1, as_of: "2026-11-30" },
        { source_id: "ledger", native_query: "FOR t IN transfers RETURN t" },
        { source_id: "hr", native_query: "FOR s IN salaries RETURN s", withheld: true },
        { note: "nothing known" },
      ],
    },
  });
  const lines = text(html);
  assert.deepEqual(lines.slice(lines.indexOf("Sources")), [
    "Sources", "crm", "postgres", "account, 1 row, as of 2026-11-30", "SQL", "SELECT 1", "SPARQL", "SELECT ?a",
    // The language is not guessed from the query.
    "ledger", "Native query", "FOR t IN transfers RETURN t", "Withheld by policy", "1 citation could not be read",
  ]);
  assert.doesNotMatch(html, /salaries|hr</);
});

test("the panel describes an edge by its relationship and its ends", () => {
  const edge: GraphEdge = { id: "e", source: "a", target: "b", property: "transfersTo", synthetic: true, attributes: { amount: 5 } };
  const lines = text(panel(edge, { nameOf: (id) => id.toUpperCase(), onSelectNode: () => {} }));
  assert.equal(lines[0], "Relationship (synthetic)");
  assert.deepEqual(lines.slice(lines.indexOf("From"), lines.indexOf("From") + 4), ["From", "A", "To", "B"]);
  assert.equal(lines[lines.indexOf("amount") + 1] ?? lines[lines.indexOf("Amount") + 1], "5");
  assert.equal(text(panel({ id: "e", source: "a", target: "b" }))[1], "Unnamed relationship");
});
