# @cgv/react

The conceptual graph canvas: React components over sigma.js and graphology that paint what
[`@cgv/core`](../core/README.md) resolves, with a legend.

The canvas decides nothing about how a node looks. Colour, border, shape, size, opacity, line
style, label, visibility and position all come from the core's answer, so the same spec over
the same data gives the same picture on every surface.

## Using it

```tsx
import { GraphCanvas, GraphLegend, loadCore, useConceptualGraph } from "@cgv/react";
import wasmUrl from "@cgv/core/cgv_core.wasm?url"; // Vite; any way of getting the file's URL will do

loadCore(fetch(wasmUrl)); // once, anywhere

function Graph({ view, ontology, spec, theme }) {
  const { graph, loading, error } = useConceptualGraph({ view, ontology, spec, theme });
  const [selected, setSelected] = useState<string | null>(null);
  if (error) return <p>{error.message}</p>;
  return (
    <>
      <GraphCanvas graph={graph} selected={selected} onSelect={setSelected} onClearSelection={() => setSelected(null)} />
      <GraphLegend graph={graph} ontology={ontology} />
    </>
  );
}
```

- **`view`** is a `GraphView` and **`ontology`** an `OntologyModel`, as `@cgv/core` types them.
  Keep the same objects between renders unless the data changed: a new object reopens the
  graph inside the core.
- **`spec`** is a `DisplaySpec`. A new spec, or a new `theme`, repaints in place.
- The canvas fills its parent, which must have a size.
- A page with a content security policy must allow `'wasm-unsafe-eval'` in `script-src`.

`GraphCanvas` takes a ref with `fitAll()`, `focusNode(id)`, `positions()` and `nodeViewport(id)`.

For a graph that grows and shrinks in place, `useGraphArena` keeps it in an arena in the core
and lays it out in steps:

```tsx
const arena = useGraphArena({ wasm, ontology, spec, theme });

<GraphCanvas
  graph={arena.graph}
  positions={arena.positions}
  pinned={arena.pinned}
  incremental
  nodeScale="graph"
  onNodeDrop={arena.pin}
/>
```

`wasm` is the bytes of `cgv_core.wasm`, for the worker, or null until they are fetched. `loadCore` is
needed as well. The page's content security policy must allow `blob:` in `worker-src`; otherwise the
arena runs on the page's own thread, and `arena.usingWorker` is false. The graph starts empty:
`arena.apply({ upsertNodes, upsertEdges, meta })` adds to it, and `arena.collapse`, `pin`, `unpin`,
`undo` and `redo` change it.

`nodeScale="graph"` measures node sizes in layout units, as the layout does when it keeps nodes
from overlapping (`preventOverlap`, on by default).

`layout` picks how the graph is laid out, and can change at any time:

| `layout` | |
|---|---|
| `barnesHut`, `linLog` | Force directed. `linLog` draws clusters tighter. A change to the graph moves placed nodes little. |
| `radial` | Rings around the node with the most neighbours |
| `circular`, `grid` | In the order of the ids |
| `layeredDag` | Rows by longest path, sources at the top |
| `random` | Scattered |

All but the force layouts arrange the whole graph again after each change, and the nodes glide to
their places. Pinned nodes stay put in every layout.

Undo and redo cover changes to the graph. To cover the choice of layout or style as well, pass the
settings they come from as `view`, and take them back in `onView`:

```tsx
interface Settings { layout: ArenaLayout; style: "risk" | "plain" }

const [view, setView] = useState<Settings>({ layout: "barnesHut", style: "risk" });
const arena = useGraphArena({
  wasm, ontology, spec: specs[view.style], layout: view.layout,
  view, onView: (back) => setView(back as Settings),
});
```

Undoing a layout puts every node back where it was.

## Themes

A theme is a saved look for an ontology: colors, icons, shapes, sizes, labels and rules, by class and
relationship. It has no layout, so it moves no nodes. `useThemes` lists the themes there are and says
which is in use:

```tsx
// These two once, outside of the component.
const provided: [Theme] = [{ themeVersion: "1.0", spec: { specVersion: "1.0", id: "plain", label: "Plain", ontologyRef: ontology.ref, styles: {} } }];
const store = browserThemes(localStorage);
const drafts = browserDrafts(localStorage);

const themes = useThemes({ ontology, provided, store, drafts });
const spec = useMemo(
  () => (themes.loading ? null : layerSpecs([base, ...themes.layers], ontology)),
  [base, themes.loading, themes.layers, ontology],
);

{spec && <Workspace spec={spec} />}
```

`themes.loading` is true until the core is loaded and the saved themes are read. A graph that opened
before would start in one theme and change to the default one.

- `themes.choose`, `save`, `copy`, `rename`, `remove`, `setDefault` and `add` do what their names say. If one
  does nothing, `themes.problem` says why. `add` takes the text of a file; the file is
  `JSON.stringify(themes.whole())`.
- `layerSpecs` puts the theme over what your page sets itself. For each setting of a class the later
  layer wins, on the class or on one above it. The result is an ordinary display spec.
- The first of `themes.layers` is what the ontology itself says of the look, in `ontology.styles`: class and
  relationship styles, and rules. `themes.carried.setAside` lists what cannot be used of it, and why.
- `themes.opened.setAside` lists what the ontology has no place for, such as the style of a class that
  is gone. The rest is used, and the saved theme keeps all of it.
- `browserThemes` keeps themes on the device. To share them in a team, give your own `ThemeStore`.
- `theme` of the canvas, light or dark, wins over the color set that a theme names.

### Changing how the graph looks

With `editing`, a class or relationship in the legend opens. A reader sets its color, icon, shape, size,
label or what is shown on hover there, or the width, style and arrows of its line. All rules are listed, with how many nodes or edges
each one applies to, and can be added, changed, moved, turned off and deleted:

```tsx
<GraphLegend
  graph={arena.graph}
  ontology={ontology}
  editing={{
    spec, // what is drawn, with the changes in it
    edits: themes.edits,
    onEdit: themes.edit,
    onSelect: (ids) => setSelected(new Set("nodes" in ids ? ids.nodes : [])),
    edgeOf: (id) => edgesById.get(id),
    nodeOf: (id) => nodesById.get(id), // its values are offered in a rule
    fixedRules: ["class"], // the rules of your own spec, which a reader cannot change
  }}
/>
```

- A change is on screen at once and is not saved. `themes.modified` says that there are some,
  `themes.save` puts them in the theme, `themes.copy` saves them as a new one, and `themes.discard`
  drops them. `drafts` keeps them over a reload.
- A rule that the ontology carries can be changed, turned off and set back, and the theme keeps the changed
  rule in its place. It cannot be moved or deleted.
- A theme of `provided` cannot take changes: offer `copy`.
- `themes.choose` drops the changes. Ask first if `themes.modified`.
- `save` and `rename` read the store first. Changes go on top of what someone else has saved since.
- For undo, put `themes.look` in the `view` of `useGraphArena`, and give it to `themes.recall` in
  `onView`. That goes back over a save too: the graph looks as it did, and `modified` says that the
  saved theme differs.
- A change on a class is on its subclasses too, and wins over what the theme sets on them. Only a
  change made on the subclass itself wins over it. The legend says which class a setting is from.
- Rules run from top to bottom, and the last one that sets something wins. A rule without a value to
  compare with does nothing, and the validator warns of it.
- For an editor of your own, `styleSettings` in `@cgv/core` says what is set and which rules there are,
  `ruleTerms` what a rule can test, and `editStyle` and `editRules` make the changes.

## Saved queries

`useSavedQueries` lists the SPARQL queries that are saved for an ontology, saves and deletes them:

```tsx
const queryStore = browserQueries(localStorage);

const queries = useSavedQueries({ ontologyId: ontology.ref.ontology_id, store: queryStore, service, theme: themes.queries, carried: ontology.queries });
const save = () => queries.save({ iri: `urn:cgv:query:${freshId("query")}`, label: "Risky accounts", sparql, inputs }, queries.themeTakes);
```

- Each is kept as an ontology query template in Turtle. `service` is the `graphService` of
  `@cgv/core`: the backend writes and reads the templates, and fills in their values.
- `inputNames` gives the inputs of a query, each `$name` in its pattern. Ask the reader for their
  values, then run the query with `service.query(sourceId, { template: turtle, inputs })`.
- A query that is no template, such as one with `MINUS`, can be saved if it has no inputs. Its `plain`
  says why.
- With `theme`, the queries of the theme in use are listed too, marked `inTheme`. `save` puts a new query in
  the theme if its second argument is true, and one that is there already stays where it is. In a theme of
  `provided` the queries are `fixed`: they can only be saved as new ones.
- With `carried`, those of the ontology are listed too, marked `inOntology`. They cannot be deleted. To `save` a
  change to one keeps a copy with its IRI, which goes before it: in the theme, or as the reader's own. With
  `offeredOn: []` that takes it out of the menu. The copy has the ontology's in `under`, and once the copy is
  deleted that is back.
- A query is no part of a theme's look. Saving one in a theme does not save the unsaved changes to its
  styles, and undo does not take it back. A copy or an exported file of the theme has its queries.
- `browserQueries` keeps the reader's own on the device. To share them in a team, give your own `QueryStore`.
- A query is `offeredOn` classes, relationships or the `CANVAS`: there it is an action of the menu below.

## The context menu

`onContextMenu` hears a right-click, or a long press on a touch screen, and says whether it was on a
node, an edge, or neither. `GraphContextMenu` opens there:

```tsx
const [menu, setMenu] = useState<ContextRequest | null>(null);
const node = menu?.target === "node" ? nodesById.get(menu.id) : undefined;

<GraphCanvas graph={arena.graph} onContextMenu={setMenu} />
{menu && node && (
  <GraphContextMenu
    at={menu}
    context={{ target: "node", nodes: [node] }}
    ontology={ontology}
    actions={actions}
    commands={[{ id: "collapse", label: "Collapse", run: () => arena.collapse(node.id) }]}
    onChoose={(item) => run(item, node.id)}
    onClose={() => setMenu(null)}
  />
)}
```

It lists your `commands`, then an expand entry for each relationship the ontology gives the node's
class, then the `actions` declared for its type. For several nodes it lists what all of them allow.
The menu runs no query: `onChoose` says what was chosen, and for a saved query `item.nodeInput` says
which input takes the node. Give its `locator` to `query` in `nodes`. For an edge, give the menu the nodes that it
links as `ends`, and `item.edgeInputs` says which inputs take them. `item.values` has one entry for each node, in
the order given, or one for the edge: the values that go into `inputs`. Leave out those that are null, and ask
the reader only for inputs that are named in none of the three. Give the menu an edge's `attributes` and
`attributeState` too, or none of its values are known. Actions are read only.
`actionsTitle` and `actionIcon` set the actions apart from the rest.

Commands that share a `group` stand under it as a heading. For a choice of one from several, give each
a `checked`, and the one in use gets a tick:

```tsx
const [menu, setMenu] = useState<ContextRequest | null>(null);
const [layout, setLayout] = useState<ArenaLayout>("barnesHut");
const layouts: ReadonlyArray<[ArenaLayout, string]> = [["barnesHut", "Force directed"], ["grid", "Grid"]];

{menu?.target === "canvas" && (
  <GraphContextMenu
    at={menu}
    context={{ target: "canvas" }}
    ontology={ontology}
    commands={layouts.map(([id, label]) => ({ id, label, group: "Layout", checked: id === layout, run: () => setLayout(id) }))}
    onChoose={() => {}}
    onClose={() => setMenu(null)}
  />
)}
```

## Details and sources

`GraphDetailPanel` shows what is known about one node or edge: its class or relationship, its
properties, and the sources behind it, each with the query that was run. It is read only. Your own
buttons go in as `children`.

```tsx
const [edge, setEdge] = useState<string | null>(null);
const element = edge ? edgesById.get(edge) : undefined;

<GraphCanvas graph={arena.graph} selectedEdge={edge} onSelectEdge={setEdge} onClearSelection={() => setEdge(null)} />
{element && <GraphDetailPanel element={element} ontology={ontology} theme={theme} nameOf={nameOf} onSelectNode={goTo} />}
```

- `element` is the `GraphNode` or `GraphEdge` as you hold it. The canvas's own `graph.view` has ids
  and labels only. The arena does not need `provenance`: leave it out of what you `apply`, or each
  query goes in once for every element that cites it.
- With `onSelectEdge`, a click within 6 pixels of an edge selects it. A node under the pointer comes first.
- A property with no value reads "Not set", one that was not fetched "Not loaded",
  and one that a policy withholds (`masked`) "Hidden by policy".
- Sources come from `provenance.citations`, which the views of `graphService` have if their source says
  what it ran, as the two adapters of the backend do. The fields read are `sourceId`, `kind`, `nativeQuery`,
  `nativeLanguage`, `sparql`, `shared`, `sourceObjects`, `rowCount`, `asOf`, `copyOf` and `withheld`, in camel
  or snake case. A query is headed "SQL" or "AQL" only if `nativeLanguage` says so.
- If several queries are behind an element, each has a number and says what it gave: "1. Held at Northgate
  Savings", "2. Name, Risk score". If every one gave the node's key, the panel says that they are joined
  on it. A query that the source ran for several of these is `shared` and stands below them, without a
  number. This comes from `gave` in each citation, which `graphService` fills. For the names of other
  nodes, give the panel `nameOf`.
- Of a citation marked `withheld`, nothing but that is shown. Beside one, `source` and `copyOf` are
  shown only if another citation names the same source.
- Whatever you send has still reached the browser, and an open citation's query and `sourceObjects`
  are shown as they are. Leave out what the reader may not see.
- A field of the wrong type is passed over. A citation with none of the fields is counted.
- A `sparql` query is shown in color, with prefixes in place of full IRIs, and that is also what is copied.
  `SparqlText` colors the `parts` that `describeSparql` gives, for a query of your own.

## What a result leaves out

`GraphStatusBanner` says when the picture is not the whole, current answer, and shows nothing when
it is. Keep it mounted: screen readers announce changes to an element that is already there.

```tsx
<GraphStatusBanner meta={arena.graph?.view.meta} refused={arena.refused} theme={theme} />
```

| `meta` | Shown |
|---|---|
| `refusal`, `admissionRefusal` | The message, first and as an alert |
| `partial`, `failedSources` | No answer from crm |
| `withheldSources` | 2 sources withheld by policy. A count, never names. |
| `staleSources` | Out of date: crm (2026-11-30). You decide what is stale. |
| `truncated` | Showing 200 of 1,204 (row limit) |

For an arena, send `meta` with the delta it belongs to: each one replaces the last, and undo brings
the one before back. A delta that the arena itself refuses changes nothing, `meta` included:
`arena.refused` says why, until nodes or edges next change.

A canvas with no nodes shows these lines instead of `emptyMessage`, so that a refusal does not look
like an empty result. Give it `refused={arena.refused}` too. With `emptyMessage=""` it shows nothing,
for a page that has its own message. A field of `meta` that cannot be read is named, without what it
holds.

## Selecting several nodes

`selected` takes one id or a set of them. A click with Shift, or Ctrl (Cmd on a Mac),
held calls `onSelect` with `add: true`. Shift and a drag on the empty canvas call `onSelectBox` with
the nodes in the box, unless Escape gives it up:

```tsx
const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

<GraphCanvas
  graph={arena.graph}
  selected={selected}
  onSelect={(id, { add }) => setSelected(add ? toggled(selected, id) : new Set([id]))}
  onSelectBox={(ids) => setSelected(new Set([...selected, ...ids]))}
  onClearSelection={() => setSelected(new Set())}
/>
```

`toggled` is yours: it adds the id, or takes it out if it is there. `arena.pinAll` pins several
nodes as one step to undo. A drag moves only the node it starts on.

## The state of the view

The canvas adds these to what the core resolved. None of them moves a node.

- With the pointer on a node, everything but the node, its neighbours and the selected
  nodes fades.
- Selected nodes have a ring. A pinned node has a dot in its middle.
- Labels never overlap. The node in focus is labelled first, then its neighbours, then larger
  nodes. A label goes below its node, or else on its right, on its left or above it, and rather
  where no line crosses it. If none of these has room, it is not drawn. Small nodes get theirs when
  zoomed in.
- With 40 edges or fewer, each has its label, if there is room. With more, edge labels are drawn for
  the node in focus, if it has 12 edges with room for a label or fewer, and for every edge when
  zoomed in.
- An edge from a node to itself is a loop beside the node ([loops.ts](src/loops.ts)).
- The view follows a running layout smoothly, and holds still once someone pans or zooms.

The themes are `light`, `dark`, `arango` and `arangoDark`. `CHROME[theme].background` is the page
colour each is made for.

## Paint never relayouts

A change of spec or theme sends only the spec to the core and repaints the existing graph.
No node or edge is added or removed, and nothing is laid out again. With `useConceptualGraph` a
node moves only when the spec's own `layout` changes, and the positions are the core's seeded
layout, so they are the same wherever the same graph is drawn. In an arena, nodes move when the
graph or its `layout` changes.

## What is drawn

| From the resolver | Drawn as |
|---|---|
| `color`, `borderColor`, `opacity` | Fill and border, premultiplied for sigma's blending. A class with a color of its own and no `borderColor` gets a border of a darker shade, or a lighter one in `dark`. An empty `borderColor` asks for that shade where a class above sets a border |
| `shape` | Circle, square, diamond, hexagon or triangle, with rounded corners ([shapes.ts](src/shapes.ts)) |
| `icon` | Inside the shape, white where that has a contrast of 3 to 1 with the color, and dark on a lighter one. Not on a node too small to read it on |
| `size`, `x`, `y`, `label`, `hidden` | As given |
| Edge `color`, `width`, `opacity`, `label`, `hidden` | As given |
| Edge `lineStyle`, `arrow` | Solid, dashed or dotted, with a head on the outline of the target, the source, both or neither ([edgeProgram.ts](src/edgeProgram.ts)) |
| `hoverInfo` | Under the label of the node that the pointer is on, in the order of `hoverInfoAttributes`. Give the canvas the `ontology` for the names of the properties |
| `legend` | [GraphLegend](src/GraphLegend.tsx): classes, unknown and unclassed counts, relationships, rules. With `editing`, a reader changes them |

Not built yet: dragging several selected nodes together, and a ready-built browser file for hosts
without a build step.

### Icons

A class gets the icon that its name asks for: "Customer Account" gets `account`. Set another in the
display spec, for a class and its subclasses or in a rule, or `"none"` for the plain shape:

```json
{ "styles": { "classes": { "Customer": { "icon": "user" }, "Note": { "icon": "none" } } } }
```

`iconNames()` of `@cgv/core` lists the names. The drawings are from [Lucide](https://lucide.dev),
under the license in [LICENSE-icons](LICENSE-icons). [icons.mjs](scripts/icons.mjs) writes
[icons.ts](src/icons.ts) from them.

## The harness

```sh
npm run harness --workspace @cgv/react         # two pages, served by Vite
npm run harness:build --workspace @cgv/react   # the same pages, built into harness/dist
node packages/react/harness/check.mjs          # opens the built pages in Chromium and checks them
```

`index.html` has switches for spec, theme, layout and size. `arena.html` has a graph that changes:
expand, collapse, pin, undo, the menu, details and the banner. It draws made-up data, or the sources
of a running [backend](../../services/backend/README.md#over-http) if `CGV_API_URL` says where it is.

[check.mjs](harness/check.mjs) serves the built harness under a strict content security
policy and checks, in a real browser, that the graph is drawn, that a change of spec or theme
moves no node, that a change of layout does, and that the page says so when the policy
refuses WebAssembly. On the arena page it checks what is listed above, with a worker and without,
and against a made-up backend. It needs a Chromium for Playwright (`npx playwright install chromium`,
once) and does not run in CI.

## Testing

```sh
npm test --workspace @cgv/react
```

The examples above are type-checked. The unit tests run in Node without WebGL: the graph is
built and repainted from the core's answer on the shared cases, and checked against
`resolveVisualState` node by node. Sigma itself is exercised only by the browser check above.
