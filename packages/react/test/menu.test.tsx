import assert from "node:assert/strict";
import { test } from "node:test";

import type { ConceptualActionDef } from "@cgv/core";
import { renderToStaticMarkup } from "react-dom/server";

import { GraphContextMenu, type GraphContextMenuProps, type GraphMenuContext } from "../src/GraphContextMenu.js";
import { conformance, ID } from "./fixtures.js";

const action = (id: string, target: "node" | "edge", type: string): ConceptualActionDef => ({
  id, label: id, target, applicableTypes: [type], query: { language: "sparql", template: "" }, readOnly: true,
});
const actions = [action("audit", "node", "Account"), action("vendor check", "node", "VendorAccount"), action("trace", "edge", "transfersTo")];
const node = (id: string) => conformance.view.nodes.find((n) => n.id === id)!;

function labels(context: GraphMenuContext, props: Partial<GraphContextMenuProps> = {}): string[] {
  const html = renderToStaticMarkup(
    <GraphContextMenu at={{ x: 0, y: 0 }} context={context} ontology={conformance.ontology} actions={actions} onChoose={() => {}} onClose={() => {}} {...props} />,
  );
  return [...html.matchAll(/role="menuitem"[^>]*>(.*?)<\/div>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));
}

test("the menu lists the host's commands, then what the ontology and the actions allow", () => {
  const vendor = conformance.view.nodes.find((n) => n.class === "VendorAccount")!;
  const commands = [{ id: "pin", label: "Pin", run: () => {} }];
  const one = labels({ target: "node", nodes: [vendor] }, { commands });
  assert.equal(one[0], "Pin");
  assert.deepEqual(one.slice(-2), ["audit", "vendor check"]);
  assert.ok(one.includes("Expand Transfers To"));
  // Several nodes get only what all of them allow.
  assert.deepEqual(labels({ target: "node", nodes: [vendor, node(ID.A1)] }).slice(-1), ["audit"]);
  assert.deepEqual(labels({ target: "edge", edgeProperty: "transfersTo" }), ["trace"]);
});

test("the actions can stand under a heading of their own, with an icon", () => {
  const html = renderToStaticMarkup(
    <GraphContextMenu at={{ x: 0, y: 0 }} context={{ target: "node", nodes: [node(ID.A1)] }} ontology={conformance.ontology} actions={actions} actionsTitle="Queries" actionIcon={<i />} onChoose={() => {}} onClose={() => {}} />,
  );
  const [others, own] = html.split('role="group" aria-label="Queries"');
  assert.ok(others!.includes("Expand Transfers To") && !others!.includes("<i>") && !others!.includes("audit"));
  assert.ok(own!.includes("audit") && own!.includes("<i></i>") && !own!.includes("Expand"));
});

test("the host can leave out or disable an entry, and an empty menu is not drawn", () => {
  const context: GraphMenuContext = { target: "node", nodes: [node(ID.A1)] };
  const kept = labels(context, { refine: (item) => (item.kind === "expand" ? null : item) });
  assert.deepEqual(kept, ["audit"]);
  assert.deepEqual(labels({ target: "canvas" }), []);
});

test("commands of one group stand under its heading, and a choice says which is in use", () => {
  const choice = (id: string, checked: boolean) => ({ id, label: id, group: "Layout", checked, run: () => {} });
  const html = renderToStaticMarkup(
    <GraphContextMenu at={{ x: 0, y: 0 }} context={{ target: "canvas" }} ontology={conformance.ontology} onChoose={() => {}} onClose={() => {}}
      commands={[{ id: "fit", label: "Fit", run: () => {} }, choice("Grid", false), choice("Radial", true)]} />,
  );
  assert.equal(html.match(/role="group"/g)!.length, 2);
  assert.equal(html.match(/aria-label="Layout"/g)!.length, 1);
  assert.deepEqual([...html.matchAll(/role="menuitemradio" aria-checked="(\w+)"/g)].map((m) => m[1]), ["false", "true"]);
  assert.equal(html.match(/<svg/g)!.length, 1);
});
