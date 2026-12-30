import assert from "node:assert/strict";
import { test } from "node:test";

import { editRules, editStyle, hasRules, hasStyle, isEmptyLayer, isSameRule, layerSpecs, styleSettings, type DisplaySpec, type OntologyModel, type SpecLayer, type StaticRuleSpec } from "../src/node.js";

test("a change to one setting keeps the others, and taking out the last change leaves an empty layer", () => {
  const first = editStyle({}, "classes", "Account", { color: "#ff0000" });
  const both = editStyle(first, "classes", "Account", { size: 12 });
  assert.deepEqual(both, { styles: { classes: { Account: { color: "#ff0000", size: 12 } } } });
  const more = editStyle(both, "relationships", "ownedBy", { width: 3 });
  assert.deepEqual(first, { styles: { classes: { Account: { color: "#ff0000" } } } });
  assert.ok(hasStyle(more, "relationships", "ownedBy") && !hasStyle(more, "classes", "ownedBy") && !hasStyle({}, "classes", "toString"));
  const back = editStyle(more, "classes", "Account", null);
  assert.deepEqual(back.styles?.relationships, { ownedBy: { width: 3 } });
  assert.ok(!hasStyle(back, "classes", "Account") && !isEmptyLayer(back));
  assert.deepEqual(editStyle(back, "relationships", "ownedBy", null), {});
});

test("a layer with rules or a palette is not empty", () => {
  const rule = { id: "a", label: "A", scope: "node", when: { property: "p", op: "notNull" }, apply: { size: 3 } } as const;
  const layers: SpecLayer[] = [{ styles: { rules: [rule] } }, { palette: { theme: "light" } }];
  assert.deepEqual(layers.map(isEmptyLayer), [false, false]);
  assert.ok(isEmptyLayer({ styles: { classes: {}, rules: [] } }));
});

test("rules can be changed, moved, added and taken out, and the rules below follow", () => {
  const ontology: OntologyModel = { ref: { ontology_id: "o" }, classes: [], properties: [] } as unknown as OntologyModel;
  const rule = (id: string, size = 1): StaticRuleSpec => ({ id, label: id, scope: "node", when: { property: "p", op: "notNull" }, apply: { size } });
  const below = { specVersion: "1.0", id: "s", ontologyRef: ontology.ref, styles: { rules: [rule("a"), rule("b"), rule("c")] } } as DisplaySpec;
  let layer: SpecLayer = {};
  const now = () => styleSettings(layerSpecs([below, layer], ontology), ontology, {}).rules.map((each) => each.rule);
  const make = (change: (rules: StaticRuleSpec[]) => StaticRuleSpec[]) => {
    const was = now();
    const next = change(was);
    layer = editRules(layer, was, next);
    assert.deepEqual(now().map(({ priority: _, ...each }) => each), next.map(({ priority: _, ...each }) => each));
  };
  make(([a, b, c]) => [a!, { ...b!, enabled: false }, c!]);
  // What did not change stays with the layers below, and follows a change there.
  assert.deepEqual(layer.styles?.rules?.map(({ id }) => id), ["b"]);
  const changed = { ...below, styles: { rules: [rule("a"), rule("b"), rule("bb"), rule("c", 99)] } };
  assert.deepEqual(layerSpecs([changed, layer], ontology).styles.rules?.map(({ id, enabled, apply }) => [id, enabled, apply.size]), [["a", undefined, 1], ["b", false, 1], ["bb", undefined, 1], ["c", undefined, 99]]);
  make(([a, b, c]) => [a!, c!, b!]);
  make((all) => [...all, rule("new", 4)]);
  make(([a, ...others]) => [...others, a!]);
  make((all) => all.filter(({ id }) => id !== "b"));
  assert.deepEqual(layer.withoutRules, ["b"]);
  assert.ok(hasRules(layer) && !isEmptyLayer(layer));
  const styled = editStyle(layer, "classes", "A", { size: 2 });
  assert.deepEqual(editRules(styled, now(), null), { styles: { classes: { A: { size: 2 } } } });
  assert.deepEqual(editRules(layer, now(), null), {});
  assert.equal(editRules({}, now(), []).withoutRules?.length, 3);
  assert.ok(isEmptyLayer({ withoutRules: [], styles: {} }) && !hasRules({ withoutRules: [], ruleOrder: [] }));
});

test("two rules are the same whatever their place, and the order that their parts are written in", () => {
  const rule: StaticRuleSpec = { id: "a", label: "A", scope: "node", when: { property: "tier", op: "in", value: [1, 2] }, apply: { size: 3, color: "#112233" } };
  assert.ok(isSameRule(rule, { ...rule, priority: 4, enabled: true, apply: { color: "#112233", size: 3 } }));
  for (const other of [{ enabled: false }, { label: "B" }, { class: "Bank" }, { apply: { size: 3 } }, { when: { ...rule.when, value: [2, 1] } }]) assert.ok(!isSameRule(rule, { ...rule, ...other }));
});
