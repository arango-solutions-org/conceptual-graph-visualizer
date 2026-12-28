import assert from "node:assert/strict";
import { test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import { GraphLegend, ShapeSwatch } from "../src/GraphLegend.js";
import { ICONS } from "../src/icons.js";
import { countText, legendRows } from "../src/legend.js";
import { conformance, resolve, withHidden } from "./fixtures.js";

test("the legend lists the classes on screen with the core's look and the ontology's labels", () => {
  const { resolved, session } = resolve(conformance);
  session.close();
  const rows = legendRows(resolved.columns.legend, conformance.ontology);
  assert.deepEqual(
    rows.classes.map((c) => [c.iri, c.label, c.shape, c.color, c.count, c.proposed]),
    [
      ["CustomerAccount", "Customer Account", "square", "#4e79a7", 2, false],
      ["TierOneCustomer", "Tier One Customer", "square", "#4e79a7", 1, true],
      ["VendorAccount", "Vendor Account", "diamond", "#f28e2b", 1, false],
    ],
  );
  assert.equal(rows.classes[1]!.opacity, 0.72);
  assert.deepEqual(rows.unknownClass?.classes, ["MysteryClass"]);
  assert.equal(rows.noClass, null);
  assert.deepEqual(rows.relationships.map((r) => [r.property, r.label, r.width]), [["transfersTo", "Transfers To", 2.5]]);
  assert.deepEqual(rows.rules.map((r) => [r.id, r.label, r.count]), [["high-risk-modulate", "High Risk Modulation", 1]]);
});

test("a class's icon is in its swatch, and a name that the set lacks is not", () => {
  const swatch = (icon: string | null) => renderToStaticMarkup(<ShapeSwatch shape="circle" color="#ffffff" borderColor="#000000" opacity={1} icon={icon} />);
  assert.ok(swatch("bank").includes(ICONS.bank!));
  assert.ok(swatch("bank").includes('stroke="#000000" stroke-width="2"'));
  for (const name of ["spaceship", "constructor", "__proto__"]) assert.equal(swatch(name), swatch(null), name);
});

test("a rule's icon is in its swatch", () => {
  const { resolved, session } = resolve(conformance);
  session.close();
  const { legend } = resolved.columns;
  const marked = { ...legend, rules: [{ id: "late", label: "Late", scope: "node" as const, count: 1, icon: "warning" }] };
  assert.deepEqual(legendRows(marked).rules.map((r) => r.icon), ["warning"]);
  const html = renderToStaticMarkup(<GraphLegend graph={{ ...resolved, columns: { ...resolved.columns, legend: marked } }} />);
  assert.ok(html.includes(ICONS.warning!));
});

test("without an ontology the legend shows IRIs", () => {
  const { resolved, session } = resolve(conformance);
  session.close();
  const rows = legendRows(resolved.columns.legend);
  assert.deepEqual(rows.classes.map((c) => c.label), ["CustomerAccount", "TierOneCustomer", "VendorAccount"]);
  assert.equal(rows.relationships[0]!.label, "transfersTo");
});

test("hidden nodes and edges are counted apart, and grey is explained", () => {
  const { resolved, session } = resolve(withHidden);
  session.close();
  const rows = legendRows(resolved.columns.legend, withHidden.ontology);
  assert.equal(countText(rows.classes[0]!), "1 (1 hidden)");
  assert.equal(rows.noClass?.count, 1);
  assert.equal(rows.unknownClass?.count, 1);
  assert.deepEqual(rows.relationships.map((r) => [r.label, countText(r)]), [["No property", "1"], ["Transfers To", "1 (1 hidden)"]]);
  assert.deepEqual(rows.rules.map((r) => [r.label, r.scope, r.color]), [["Scored accounts", "node", null], ["Large transfer", "edge", "#ff0000"]]);
});

test("the component renders those rows, and nothing before there is a graph", () => {
  assert.equal(renderToStaticMarkup(<GraphLegend graph={null} />), "");
  const { resolved, session } = resolve(conformance);
  session.close();
  const html = renderToStaticMarkup(<GraphLegend graph={resolved} ontology={conformance.ontology} />);
  const said = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const text of ["Customer Account 2", "Tier One Customer (proposed, 72%) 1", "Vendor Account 1", "Unknown class 1", "Transfers To 1", "High Risk Modulation 1"]) {
    assert.ok(said.includes(text), `legend should say "${text}"\n${said}`);
  }
  assert.ok(!html.includes("No class"));
  assert.ok(html.includes('fill="#f28e2b"'));
});
