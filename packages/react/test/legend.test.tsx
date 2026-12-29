import assert from "node:assert/strict";
import { test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import { layerSpecs, styleSettings } from "@cgv/core";

import { GraphLegend, ShapeSwatch } from "../src/GraphLegend.js";
import { ICONS } from "../src/icons.js";
import { ClassEditor, RelationshipEditor } from "../src/LegendEditor.js";
import { countText, edgesDrawnAs, legendRows, nodesDrawnAs } from "../src/legend.js";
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

test("what is drawn as a class or a relationship leaves out what a rule hides", () => {
  const { resolved, session } = resolve(withHidden);
  session.close();
  const row = legendRows(resolved.columns.legend).classes[0]!;
  assert.equal(nodesDrawnAs(resolved, row.iri).length, 1);
  assert.equal(edgesDrawnAs(resolved, "transfersTo").length, 1);
  // The edges of an arena have no property of their own.
  const bare = { ...resolved, view: { ...resolved.view, edges: resolved.view.edges.map(({ id, source, target }) => ({ id, source, target })) } };
  assert.deepEqual(edgesDrawnAs(bare, "transfersTo"), []);
  assert.equal(edgesDrawnAs(bare, "transfersTo", (id) => resolved.view.edges.find((edge) => edge.id === id)).length, 1);
});

test("a row can be opened only where the legend can be changed", () => {
  const { resolved, session } = resolve(conformance);
  session.close();
  const drawn = (editing: boolean) => renderToStaticMarkup(
    <GraphLegend graph={resolved} ontology={conformance.ontology} {...(editing ? { editing: { spec: conformance.spec, edits: { styles: { classes: { VendorAccount: { size: 9 } } } }, onEdit: () => {} } } : {})} />);
  assert.equal(drawn(false).match(/aria-expanded/g), null);
  // Three classes and a relationship. What has no class of the ontology has no style to change.
  assert.equal(drawn(true).match(/aria-expanded/g)?.length, 4);
  assert.equal(drawn(true).match(/\(edited\)/g)?.length, 1);
});

test("the editor shows what is set, and names the class that it is from", () => {
  const spec = layerSpecs([conformance.spec, { styles: { classes: { Account: { size: 14 } } } }], conformance.ontology);
  const all = styleSettings(spec, conformance.ontology, { theme: "light", classes: ["TierOneCustomer"], relationships: ["transfersTo"] });
  const html = renderToStaticMarkup(<ClassEditor settings={all.classes.TierOneCustomer!} names={[["name", "Name"]]} theme="light" from={({ from }) => from ?? null} onChange={() => {}} />);
  assert.ok(html.includes('type="color" value="#4e79a7"') || /type="color"[^>]*value="#4e79a7"/.test(html));
  assert.ok(html.includes("From Account") && html.includes("From CustomerAccount"));
  assert.match(html, /aria-label="Square" aria-pressed="true"/);
  assert.match(html, />14</);
  const line = renderToStaticMarkup(<RelationshipEditor settings={all.relationships.transfersTo!} names={[]} theme="light" from={() => null} onChange={() => {}} />);
  assert.ok(!line.includes("From "));
  assert.match(line, />2\.5</);
  // Its edges can be dashed all the same, if they are synthetic.
  const { lineStyle: _, ...others } = all.relationships.transfersTo!;
  const automatic = renderToStaticMarkup(<RelationshipEditor settings={{ ...others, lineStyle: { value: "solid" } }} names={[]} theme="light" from={() => null} onChange={() => {}} />);
  assert.ok(!automatic.includes('aria-pressed="true"'));
});
