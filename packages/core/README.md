# @cgv/core

The typed TypeScript face of the [Rust contract core](../../crates/README.md). The rules
(spec validator, conceptual identity, canonical order, layouts, class precedence, palette,
style resolver, the arena, projections, element details, result status and the context menu) are
compiled to WebAssembly and shipped inside this package as `dist/cgv_core.wasm`. This package
adds the types and one function per rule.

## Loading

In Node the module is loaded at import, and every function can be called straight away:

```ts
import { validateSpec } from "@cgv/core";
validateSpec(spec, ontology);
```

Anywhere else, await `init` once with the bytes of the module, or a `fetch` of it, before
calling anything. Calls made before that throw.

```ts
import { init, validateSpec } from "@cgv/core";
await init(fetch(urlOfCgvCoreWasm)); // the file is exported as "@cgv/core/cgv_core.wasm"
```

A page with a content security policy must allow `'wasm-unsafe-eval'` in `script-src`.

## Repainting

`resolveVisualState(spec, view, ontology)` sends the whole graph on every call. A canvas
that repaints on each control change should open a `GraphSession` once per graph and read
the column answer:

```ts
const session = new GraphSession(view, ontology);
const columns = session.resolveColumns(spec); // one array per field, in session.nodeOrder
// ... on every spec change: session.resolveColumns(nextSpec)
session.close(); // when the graph is replaced; nothing closes it for you
```

At 5,000 nodes and 15,000 edges a repaint takes about 6 ms this way, against about 64 ms
through `resolveVisualState`. A graph that changes has to be opened again, or kept in an arena.
[`@cgv/react`](../react/README.md) does this for a React host.

## A graph that changes

An arena is a graph that the core keeps and changes in place. `GraphWorkerClient` runs it on a
worker thread, or on the calling thread where there is none:

```ts
const client = await GraphWorkerClient.create(wasmBytes);
const arena = await client.open(ontology);
await client.applyDelta(arena, { upsertNodes: nodes, upsertEdges: edges, meta });
await client.resolve(arena, spec); // places new nodes and styles all of them
let frame;
do frame = await client.stepLayout(arena, { ticks: 10 }); // x, y, size and color as typed arrays
while (!frame.settled);
await client.close(arena);
client.dispose();
```

- `stepLayout` runs `barnesHut` (the default), `linLog`, `radial` or `layeredDag`. `arrange` puts
  the whole graph in one of `radial`, `circular`, `grid`, `layeredDag` or `random` in one step.
- `pinPositions`, `unpinNodes` and `collapseNeighborhood` change it too. `undo` and `redo` go
  through the last 100 changes. `rememberView` puts a choice of layout or style among them.
- Leave `provenance` out of a delta if its citations are long, as those from `graphService` can be. A delta
  goes in as JSON, so a query that 1,000 nodes share goes in 1,000 times. Nothing is drawn from it:
  `describeNode` and `describeEdge` read the elements that you hold.
- A delta that would take it past 50,000 nodes or 150,000 edges changes nothing, and the receipt
  says so in `refused`.
- A page with a content security policy must also allow `blob:` in `worker-src`. Otherwise the arena
  runs on the calling thread, which needs `init` first.

In React, `useGraphArena` does all of this.

## Drawing a SPARQL result

`projectSparqlResult(ontology, result)` turns the answer of `arango-sparql-py`'s `/execute` to a
run with `graph: true` into a `GraphView`:

```ts
const { nodes, edges, meta, report } = projectSparqlResult(ontology, result, { rows: tableRows, sourceId: "bank" });
```

Classes come from the query's patterns, or else from the ontology's domains and ranges. Ids are
minted from the declared keys (`keyFields`), so another query, or the same data in another physical
layout, gives the same nodes. Select the keys to get canonical ids: an entity without them gets an
ephemeral id, and `report.unidentified` names the keys that are missing. A whole number that 64 bits
do not hold counts as missing, since it is read with digits lost: a source has to give such a key as
text. A float such as `1e25` is a key like any other, but a page writes one below `1e21` in digits,
and it then counts as such a whole number. Values that may be document ids are left out and counted
in `report.ambiguous`. Rows that are not a graph come back as `meta.refusal`.

## Drawing a data fabric's answer

`projectCdfEnvelope(ontology, envelope, { catalog })` does the same for the answer of a fabric that
joins several sources. It reads the answer's own SPARQL, so nothing else has to be asked for:

```ts
const { nodes, edges, meta, citations, report } = projectCdfEnvelope(ontology, envelope, { catalog });
```

A relationship that the catalog declares and that holds because two values are equal becomes an edge
with `synthetic: true`, which is drawn dashed. Two entities that only share the key of a third are not
linked: `report.undeclaredJoins` names the properties. Computed ranks, components and distances
are attributes under `urn:cdf:fn#`, and a shortest path is a synthetic edge.

An answer holds only the columns its question selects. An entity whose keys are among them is drawn;
any other is left out, and `report.unbound` names the keys still to select and counts the rows. Failed, out-of-date and withheld
sources are in `meta`, where `graphStatus` reads them.

`citations` has what each source ran. A node or edge has the places of its own in `provenance.cites`: what
its source ran for the answers that it is in, not what was asked about others. `withCitations(view)` puts
them in `provenance.citations`, where `describeNode` and `describeEdge` read them. For a node, `provenance.gave`
has what each of those gave it, in the same order. An answer that several sources ran for does not say. Do so for each answer
before you put several together. `graphService` has done it already.

Several answers go in as an array and come out as one graph. `widenFabricQuery(ontology, sparql, catalog)`
adds the keys that a question lacks before it is asked, and `fabricRelations(ontology, catalog)` lists the
classes that the catalog relates.

## Classes on their own

`classSummary(ontology, classIris?, linkCounts?)` gives a node per class, with `instanceCount` and
`uncoveredFraction` where the ontology has them, an edge per relationship, and an edge from each
subclass to its parent. `linkCounts` says how many links a relationship has from one class to another,
which its edge then has as `instanceCount`. A relationship that does not say which classes it connects is listed in
`report.unplaced`.

`typeLinks(ontology, nodes)` gives an edge (`rdf:type`) from each instance to the node that
`classSummary` has for its most specific class, for a graph that shows classes and instances together.

`identityKeys(ontology, classIri)` gives the class whose name goes into the ids, and the keys.

## Telling the reader

`graphStatus(meta, refused?)` lists what a result leaves out, the most serious first. `describeNode`
and `describeEdge` give an element's class, properties and sources, ready to show. The panel and
the banner of `@cgv/react` are drawn from these. `describeSparql(text, { shorten })` splits a query into
parts to color, each a `keyword`, `variable`, `name`, `value` or `comment`. With `shorten` its IRIs go
behind prefixes, which it then declares, so it still asks for the same.

## Asking the backend

`graphService(base, fetch)` has `sources`, `ontology`, `load`, `expand`, `query`, `translate`, `writeQuery` and `readQueries`, for the endpoints of
[services/backend](../../services/backend/README.md#over-http). `expand` takes each node's
`locator`. `query` draws the answer to a query in SPARQL, and `translate` turns a question in words
into one without running it. `writeQuery` gives the form in which a query is saved, `readQueries` reads
it, and `query` runs it as a `template` with its `inputs`, and in `nodes` the locators of nodes for inputs
that take one. `queryActions` makes actions for `buildContextMenu` of a saved query that is `offeredOn`
some classes, relationships or the `CANVAS`. The menu says in `nodeInput` which input takes the node, and in
`edgeInputs` which take the ends of an edge. `values` has what each node, or the edge, gives the inputs that
stand for a `property` of it, as text for `inputs`. A call that fails throws a `GraphServiceError` with a `code` and a message to show.

```ts
const service = graphService("/api/v1", (url, init) => fetch(url, init));
const { nodes, edges, meta } = await service.load("bank", { limit: 100 });
```

## Values cross as JSON

Inputs and answers pass through JSON. `undefined` fields are left out, `NaN` and infinities
arrive as `null`, and `-0` arrives as `0`.

## Building and testing

```sh
npm run build --workspace @cgv/core   # tsc, then cargo builds the core and copies the module into dist
npm test --workspace @cgv/core
```

Both need `cargo`; the compiler version and the `wasm32-unknown-unknown` target come from
[rust-toolchain.toml](../../rust-toolchain.toml). `npm run typecheck` does not.

The tests include every [shared case](../../crates/cgv-core/tests/vectors), which the
WebAssembly build must answer byte for byte as the native build recorded.
