import assert from "node:assert/strict";
import { test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import { layerSpecs, ruleTerms, styleSettings, type StaticRuleSpec } from "@cgv/core";

import { GraphLegend, ShapeSwatch } from "../src/GraphLegend.js";
import { DARK_INK } from "../src/color.js";
import { ICONS } from "../src/icons.js";
import { ClassEditor, RelationshipEditor } from "../src/LegendEditor.js";
import { RuleEditor, shownValue, valueOf } from "../src/LegendRules.js";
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
  assert.ok(swatch("bank").includes(`stroke="${DARK_INK}" stroke-width="2"`));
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

test("the node of a class is none of its instances", () => {
  const view = { nodes: [{ id: "VendorAccount", label: "Vendor account", class: "VendorAccount" }], edges: [] };
  const alone = resolve({ ...conformance, view });
  const among = resolve({ ...conformance, view: { ...view, nodes: [...view.nodes, { id: "v1", label: "First", class: "VendorAccount" }] } });
  for (const { session } of [alone, among]) session.close();
  const row = ({ resolved }: typeof alone) => legendRows(resolved.columns.legend).classes[0]!;
  assert.deepEqual([countText(row(alone)), countText(row(among))], ["", "1"]);
  assert.equal(countText({ count: 0, hiddenCount: 0, classNode: "hidden" }), "Hidden");
  assert.deepEqual(nodesDrawnAs(among.resolved, "VendorAccount"), ["v1"]);
});

test("a row can be opened only where the legend can be changed", () => {
  const { resolved, session } = resolve(conformance);
  session.close();
  const drawn = (editing: boolean) => renderToStaticMarkup(
    <GraphLegend graph={resolved} ontology={conformance.ontology} {...(editing ? { editing: { spec: conformance.spec, edits: { styles: { classes: { VendorAccount: { size: 9 } } } }, onEdit: () => {}, fixedRules: [] } } : {})} />);
  assert.equal(drawn(false).match(/aria-expanded/g), null);
  // Three classes, a relationship and a rule. What has no class of the ontology has no style to change.
  assert.equal(drawn(true).match(/aria-expanded/g)?.length, 5);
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
  assert.ok(!/aria-label="(Solid|Dashed|Dotted)" aria-pressed="true"/.test(automatic) && /aria-label="To the target" aria-pressed="true"/.test(automatic));
});

test("with editing, the legend has the rules that did nothing and those that are off too", () => {
  const { resolved, session } = resolve(conformance);
  session.close();
  const off: StaticRuleSpec = { id: "off", label: "Not now", scope: "node", enabled: false, when: { property: "riskScore", op: "notNull" }, apply: { icon: "star" } };
  const idle: StaticRuleSpec = { ...off, id: "idle", label: "Idle", enabled: true, class: "Party" };
  const edits = { styles: { rules: [off, idle] } };
  const html = renderToStaticMarkup(<GraphLegend graph={resolved} ontology={conformance.ontology} editing={{ spec: layerSpecs([conformance.spec, edits], conformance.ontology), edits, onEdit: () => {}, fixedRules: [] }} />);
  const said = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(said, /Rules If several apply, the last one wins\. High Risk Modulation 1 Idle 0 Not now Off Add rule Revert rules/);
  // The page's own rules are there, and do not open.
  const fixed = (ids: string[]) => renderToStaticMarkup(<GraphLegend graph={resolved} ontology={conformance.ontology} editing={{ spec: conformance.spec, edits: {}, onEdit: () => {}, fixedRules: ids }} />);
  assert.equal(fixed([]).match(/aria-expanded/g)?.length, 5);
  assert.equal(fixed(["high-risk-modulate"]).match(/aria-expanded/g)?.length, 4);
  assert.ok(fixed(["high-risk-modulate"]).includes("High Risk Modulation"));
});

test("the editor of a rule offers what can be compared, and shows what the rule has", () => {
  const editor = (rule: StaticRuleSpec, terms = ruleTerms(conformance.ontology)) => renderToStaticMarkup(
    <RuleEditor rule={rule} color="#ff0000" borderColor="#00ff00" theme="light" places={{ classes: [["Account", "Account"]], relationships: [] }} termsFor={() => terms} seen={() => ["b", "a", "a", null, ["x"]]} named={false} onChange={() => {}} />);
  const score: StaticRuleSpec = { id: "r", label: "Risky", scope: "node", class: "Account", when: { property: "riskScore", op: ">=", value: 0.8, missing: { policy: "treatAs", value: 0 } }, apply: { size: 30, mode: "modulate", modulate: { mix: "semantic.bad", amount: 0.5 } } };
  const html = editor(score);
  assert.match(html, /<option value="node Account" selected="">Account/);
  assert.match(html, /<option value="&gt;=" selected="">is at least/);
  assert.match(html, /type="number"[^>]*value="0.8"/);
  // A policy that is not offered to a new rule is shown for one that has it.
  assert.match(html, /<option value="treatAs" selected="">As 0/);
  // A rule that mixes a color in has a color to show.
  assert.match(html, /aria-label="Remove color"/);
  assert.match(html, /aria-label="Remove size"/);
  // A property that the ontology lacks stays what the rule tests, and its values on screen are offered.
  const elsewhere = editor({ ...score, when: { property: "gone", op: "=" }, apply: {} });
  assert.match(elsewhere, /<option value="gone" selected="">gone/);
  assert.match(elsewhere, /<datalist[^>]*><option value="a"><\/option><option value="b"><\/option><\/datalist>/);
  // One that a policy hides is not among them, also if the host sent it.
  assert.equal(shownValue({ attributes: { gone: "a" }, attributeState: { gone: "masked" } }, "gone"), undefined);
  assert.equal(shownValue({ attributes: { gone: "a" }, attributeState: { gone: "partial" } }, "gone"), "a");
  assert.ok(!elsewhere.includes("Remove "));
  // A border of its own is no color of the node.
  const bordered = editor({ ...score, apply: { borderColor: "semantic.good" } });
  assert.ok(bordered.includes('aria-label="Remove border"') && !bordered.includes('aria-label="Remove color"'));
  assert.ok(!editor({ ...score, apply: { color: "#ff0000", borderColor: "#ff0000" } }).includes("Remove border"));
  // Values with a comma are in quotes.
  assert.match(editor({ ...score, when: { property: "gone", op: "in", value: ["Smith, John", "Lee"] } }), /value="&quot;Smith, John&quot;, Lee"/);
});

test("what is typed becomes a value of the type that the property has", () => {
  const term = (kind: "number" | "boolean" | "text" | "any") => ({ property: "p", label: "P", kind, nullable: false, ops: [] });
  assert.equal(valueOf("0.5", term("number"), "=", []), 0.5);
  assert.equal(valueOf("x", term("number"), "=", []), undefined);
  assert.equal(valueOf(" ", term("text"), "=", []), undefined);
  assert.equal(valueOf("5", term("text"), "=", []), "5");
  // Without a type in the ontology, a value is like those on screen.
  assert.equal(valueOf("5", term("any"), "=", [3, 4]), 5);
  assert.equal(valueOf("5", term("any"), "=", []), 5);
  assert.equal(valueOf("5", term("any"), "=", ["3", 4]), "5");
  assert.equal(valueOf("4", term("any"), "=", ["3", 4]), 4);
  assert.equal(valueOf("007", term("any"), "=", [3]), "007");
  assert.equal(valueOf("true", term("any"), "=", [false]), true);
  assert.equal(valueOf("5", term("any"), ">", ["3"]), 5);
  // What the rule had before is kept if it is typed again, and says nothing of the type of others.
  assert.equal(valueOf("5", term("any"), "=", [1, 2], ["abc"]), 5);
  assert.deepEqual(valueOf("7, 8", term("any"), "in", ["a"], [7]), [7, "8"]);
  assert.equal(valueOf("5", term("any"), "=", ["5"], [5]), "5");
  // One from the list keeps its spaces.
  assert.equal(valueOf("Acme ", term("text"), "=", ["Acme", "Acme "]), "Acme ");
  assert.equal(valueOf("Acme", term("text"), "=", ["Acme "]), "Acme ");
  assert.deepEqual(valueOf('"Smith, John", Lee, "a ""b"" ", , 4', term("any"), "in", ["Lee", 4]), ["Smith, John", "Lee", 'a "b"', 4]);
  assert.equal(valueOf(" , ", term("text"), "in", []), undefined);
});

test("a spec that the core refuses does not stop the page", () => {
  const { resolved, session } = resolve(conformance);
  session.close();
  const spec = { ...conformance.spec, styles: { rules: [{ id: "half", label: "Half", scope: "node", apply: {} }] } } as unknown as typeof conformance.spec;
  const drawn = (graph: typeof resolved | null) => renderToStaticMarkup(<GraphLegend graph={graph} ontology={conformance.ontology} editing={{ spec, edits: {}, onEdit: () => {}, fixedRules: [] }} />);
  assert.equal(drawn(null), "");
  // The graph from before is still there, with what its rules did.
  assert.ok(drawn(resolved).includes("Rules applied"));
});
