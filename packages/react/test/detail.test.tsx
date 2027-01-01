import assert from "node:assert/strict";
import { test } from "node:test";

import type { GraphEdge, GraphNode, GraphViewMeta, RefusalInfo } from "@cgv/core";
import { renderToStaticMarkup } from "react-dom/server";

import { GraphDetailPanel, type GraphDetailPanelProps } from "../src/GraphDetailPanel.js";
import { GraphEmpty } from "../src/GraphEmpty.js";
import { GraphStatusBanner } from "../src/GraphStatusBanner.js";
import { conformance } from "./fixtures.js";

/** The lines of what is shown. A query is one, whatever its colors. */
const text = (html: string) => html.replace(/<pre.*?<\/pre>/gs, (query) => `<pre>${query.replace(/<[^>]+>/g, "")}</pre>`).replace(/<[^>]+>/g, "\n").replace(/\n+/g, "\n").trim().split("\n").map((line) => line.replaceAll("&quot;", '"').replaceAll("&#x27;", "'"));
const panel = (element: GraphNode | GraphEdge, props: Partial<GraphDetailPanelProps> = {}) =>
  renderToStaticMarkup(<GraphDetailPanel element={element} ontology={conformance.ontology} {...props} />);
const banner = (meta: Partial<GraphViewMeta> | null, refused?: RefusalInfo) => renderToStaticMarkup(<GraphStatusBanner meta={meta} refused={refused ?? null} />);

test("the banner says nothing about a whole result", () => {
  // An empty live region, so that a notice that comes later is read out.
  assert.equal(banner(null), '<div aria-live="polite"></div>');
  assert.equal(banner({ abstractionLevel: "instance", partial: false }), banner(null));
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
  assert.ok(html.indexOf('role="alert"') < html.indexOf("No answer"));
  assert.deepEqual(text(banner({ partial: true })), ["Some sources gave no answer"]);
  assert.deepEqual(text(banner({ truncated: { shown: 10_000, reason: "row limit" } })), ["Showing the first 10,000 (row limit)"]);
  assert.deepEqual(text(banner({ refusal: { code: "UNANSWERABLE", message: "" } })), ["Refused (UNANSWERABLE)"]);
});

test("a status that cannot be read is said, not dropped", () => {
  const odd = { withheldSources: "hr-salaries", refusal: { code: "X", message: "Not allowed." } } as unknown as GraphViewMeta;
  assert.deepEqual(text(banner(odd)), ["Not allowed.", "Part of this result's status could not be read (withheldSources)"]);
  // Not even JSON.
  const logged: unknown[] = [];
  const { error } = console;
  console.error = (...args) => logged.push(args);
  try {
    assert.deepEqual(text(banner({ truncated: 1n } as unknown as GraphViewMeta)), ["The status of this result could not be read"]);
    assert.deepEqual(text(panel({ id: "a", label: "A", attributes: [1] } as unknown as GraphNode)), ["The details of this element could not be read"]);
  } finally {
    console.error = error;
  }
  assert.equal(logged.length, 2);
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
  // An arena's refusal is not in the graph's own meta.
  assert.deepEqual(text(renderToStaticMarkup(<GraphEmpty meta={undefined} refused={{ code: "ADMISSION_REFUSED", message: "Too many nodes." }} message="Nothing to draw." />)), ["Too many nodes."]);
});

test("the panel keeps a value, no value, one not loaded, and one hidden by a policy apart", () => {
  const lines = text(panel({
    id: "a7", label: "Account 7", class: "VendorAccount", attributes: { riskScore: null, active: false, limit: 0, taxId: "123-45" }, attributeState: { owner: "partial", limit: "partial", taxId: "masked" },
  }, { children: <button type="button">Expand</button> }));
  const after = (label: string) => lines[lines.indexOf(label) + 1];
  assert.equal(lines[1], "Account 7");
  assert.ok(lines.indexOf("Expand") > lines.indexOf("a7"));
  assert.equal(after("owner"), "Not loaded");
  assert.equal(after("active"), "No");
  assert.equal(after("limit"), "0 (incomplete)");
  assert.equal(after("taxId"), "Hidden by policy");
  assert.ok(!lines.join().includes("123-45"));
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
    "Sources", "crm", "postgres", "1. Query", "account, 1 row, as of 2026-11-30", "SQL", "SELECT 1", "SPARQL", "SELECT ?a",
    // The language is not guessed from the query.
    "ledger", "2. Query", "Native query", "FOR t IN transfers RETURN t", "Withheld by policy", "1 citation could not be read",
  ]);
  assert.doesNotMatch(html, /salaries|hr</);
});

test("of several queries, the panel says in which order they stand, what each gave, and how they are joined", () => {
  const [found, read] = [{ sourceId: "bank", kind: "arangodb", sparql: "SELECT ?a" }, { sourceId: "bank", kind: "arangodb", sparql: "SELECT ?n" }];
  const element: GraphNode = {
    id: "a", label: "A", locator: { classIri: "Account", keys: { name: "A" } }, provenance: {
      citations: [
        { ...found, gave: { properties: ["name"], relationships: [{ property: "transfersTo", count: 1, node: "b" }, { property: "transfersTo", incoming: true, count: 1, node: "c" }, { property: "ownedBy", count: 1200 }] } },
        { sourceId: "crm", sparql: "SELECT ?c", gave: { properties: ["name"] } },
        { sourceId: "bank", kind: "arangodb", nativeQuery: "FOR a", nativeLanguage: "AQL", shared: true },
        { ...read, gave: { properties: ["name", "riskScore"] } },
      ],
    },
  };
  const from = (html: string) => text(html).slice(text(html).indexOf("Sources"));
  assert.deepEqual(from(panel(element, { nameOf: (id) => id.toUpperCase() })), [
    "Sources", "bank", "arangodb",
    "1. Transfers To B; Transfers To, from C; ownedBy, 1,200 links out", "SPARQL", "SELECT ?a", "3. Risk Score", "SPARQL", "SELECT ?n",
    "As the source ran them", "AQL", "FOR a", "crm", "2. name", "SPARQL", "SELECT ?c", "Joined on name",
  ]);
  // One that did not give the key was joined in another way.
  const citations = [{ ...found, gave: { properties: ["riskScore"] } }, { ...read, gave: { properties: ["name"] } }];
  assert.equal(from(panel({ ...element, provenance: { citations } })).at(-1), "Each found this node");
  // Nobody says that a query found the node if it is not known what it gave.
  assert.equal(from(panel({ ...element, provenance: { citations: [citations[0]!, { sourceId: "crm", sparql: "SELECT ?c" }] } })).at(-1), "SELECT ?c");
  // Without names, an id says nothing to a reader.
  assert.ok(from(panel(element)).includes("1. Transfers To, 1 link out; Transfers To, 1 link in; ownedBy, 1,200 links out"));
});

test("a query is shown in color, and shorter", () => {
  const [sparql, nativeQuery] = ["# Lists banks.\nSELECT ?b WHERE { ?b a <https://example.org/bank#Bank> }", "SELECT 1"];
  const html = panel({ id: "a", label: "A", provenance: { citations: [{ sparql, nativeQuery }] } });
  const [sent, shown] = [...html.matchAll(/<pre.*?<\/pre>/gs)].map(([query]) => query);
  assert.equal(shown!.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">"), "# Lists banks.\nPREFIX bank: <https://example.org/bank#>\nSELECT ?b WHERE { ?b a bank:Bank }");
  assert.ok(new Set(shown!.match(/color:#\w+/g)).size >= 4);
  // Only what is said to be SPARQL is read as such.
  assert.doesNotMatch(sent!, /<span/);
});

test("two sources without a name stay two", () => {
  const lines = text(panel({ id: "a", label: "A", provenance: { citations: [{ nativeQuery: "SELECT 1", nativeLanguage: "SQL" }, { nativeQuery: "FOR a IN b RETURN a", nativeLanguage: "AQL" }] } }));
  assert.equal(lines.filter((line) => line === "Unnamed source").length, 2);
});

test("the panel does not name a withheld source, wherever else it is named", () => {
  const html = panel({ id: "a", label: "A", provenance: { source: "hr-salaries", citations: [{ source_id: "hr-salaries", withheld: true }, { source_id: "mirror", copy_of: "hr-salaries" }] } });
  assert.doesNotMatch(html, /hr-salaries/);
  assert.match(html, /Withheld by policy/);
});

test("the panel describes an edge by its relationship and its ends", () => {
  const edge: GraphEdge = { id: "e", source: "a", target: "b", property: "transfersTo", synthetic: true, attributes: { amount: 5 } };
  const lines = text(panel(edge, { nameOf: (id) => id.toUpperCase(), onSelectNode: () => {} }));
  assert.equal(lines[0], "Relationship (synthetic)");
  assert.deepEqual(lines.slice(lines.indexOf("From"), lines.indexOf("From") + 4), ["From", "A", "To", "B"]);
  assert.equal(lines[lines.indexOf("amount") + 1] ?? lines[lines.indexOf("Amount") + 1], "5");
  assert.equal(text(panel({ id: "e", source: "a", target: "b" }))[1], "Unnamed relationship");
});
