import assert from "node:assert/strict";
import { test } from "node:test";

import { browserDrafts, browserThemes, copyTheme, nameTheme, themeName, withoutQuery, withQueriesOf, withQuery, type Theme } from "../src/node.js";

const theme = (id: string, label = id): Theme => ({
  themeVersion: "1.0",
  spec: { specVersion: "1.0", id, label, ontologyRef: { system: "external", ontology_id: "bank", version: "1" }, styles: {} },
});

function memory() {
  const held = new Map<string, string>();
  return { held, getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => void held.set(key, value), removeItem: (key: string) => void held.delete(key) };
}

test("themes are kept by ontology, replaced by id, and removed with their place as the default", async () => {
  const store = browserThemes(memory());
  assert.deepEqual(await store.list("bank"), { themes: [], defaultId: null });
  await store.put("bank", theme("a"));
  await store.put("bank", theme("b"));
  await store.put("bank", theme("a", "Renamed"));
  await store.setDefault("bank", "a");
  assert.deepEqual(await store.list("bank"), { themes: [theme("a", "Renamed"), theme("b")], defaultId: "a" });
  assert.deepEqual((await store.list("other")).themes, []);
  await store.remove("bank", "a");
  assert.deepEqual(await store.list("bank"), { themes: [theme("b")], defaultId: null });
});

test("a copy has an id of its own, and a name leaves the rest of a theme as it was", () => {
  const first = nameTheme(theme("a"), { label: "First", description: "By risk" });
  assert.deepEqual(first, { ...theme("a", "First"), spec: { ...theme("a", "First").spec, description: "By risk" } });
  const copy = copyTheme(first, { label: "Second", description: "" });
  assert.match(copy.spec.id, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
  assert.notEqual(copy.spec.id, "a");
  assert.deepEqual({ ...copy.spec, id: "a" }, theme("a", "Second").spec);
});

test("a query of a theme is saved by its IRI, and what else the theme holds stays", () => {
  const query = (iri: string, turtle = iri) => ({ iri, turtle });
  assert.deepEqual(withQuery(theme("a"), { ...query("q1"), label: "Not kept" } as never), { ...theme("a"), queries: [query("q1")] });
  const all = { ...theme("a"), actions: [1], queries: [query("q1"), "none" as never, query("q2")] };
  assert.deepEqual(withQuery(all, query("q1", "changed")).queries, [query("q1", "changed"), "none", query("q2")]);
  assert.deepEqual(withQuery(all, query("q3")).queries, [...all.queries, query("q3")]);
  assert.deepEqual(withoutQuery(all, "q2"), { ...all, queries: [query("q1"), "none"] });
  assert.deepEqual(withoutQuery(withQuery(theme("a"), query("q1")), "q1"), theme("a"));
  assert.deepEqual(copyTheme(all, { label: "Copy" }).queries, all.queries);
  assert.deepEqual(withQueriesOf(all, theme("b")), { ...theme("a"), actions: [1] });
  assert.deepEqual(withQuery({ ...theme("a"), queries: null as never }, query("q1")).queries, [query("q1")]);
  for (const none of [null, []]) assert.deepEqual(withQueriesOf(all, { queries: none as never }), { ...theme("a"), actions: [1] });
  const unlike = { ...theme("a"), queries: {} as never };
  for (const change of [() => withQuery(unlike, query("q1")), () => withoutQuery(unlike, "q1")]) assert.throws(change, /cannot be read/);
});

test("a theme without a name that can be shown goes by its id", () => {
  assert.deepEqual([theme("a", "First"), theme("a", ""), theme("a", 7 as unknown as string)].map(themeName), ["First", "a", "a"]);
});

test("saved themes that cannot be read are an error, and are not written over", async () => {
  for (const broken of ["{", "[]", '{"themes":[{}]}']) {
    const storage = memory();
    storage.setItem("cgv-themes:bank", broken);
    const store = browserThemes(storage);
    await assert.rejects(store.list("bank"), /cannot be read/);
    await assert.rejects(store.put("bank", theme("a")), /cannot be read/);
    assert.equal(storage.held.get("cgv-themes:bank"), broken);
  }
});

test("changes that are not saved wait by ontology, with the theme they were made on", () => {
  const storage = memory();
  const drafts = browserDrafts(storage);
  assert.equal(drafts.read("bank"), null);
  const draft = { theme: theme("a"), edits: { styles: { classes: { Account: { size: 3 } } } }, behind: false };
  drafts.write("bank", draft);
  assert.deepEqual(drafts.read("bank"), draft);
  assert.equal(drafts.read("other"), null);
  drafts.write("bank", null);
  assert.equal(storage.held.size, 0);
  storage.setItem("cgv-theme-draft:bank", '{"theme":{}}');
  assert.throws(() => drafts.read("bank"), /cannot be read/);
});
