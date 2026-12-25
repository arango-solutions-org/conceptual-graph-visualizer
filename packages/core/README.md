# @cgv/core

The typed TypeScript face of the [Rust contract core](../../crates/README.md). The rules
(spec validator, conceptual identity, canonical order, seeded layout, class precedence,
palette, style resolver) are compiled to WebAssembly and shipped inside this package as
`dist/cgv_core.wasm`. This package adds the types and one function per rule.

Two things are still TypeScript because the core does not have them yet: the context-menu
builder (`buildContextMenu`) and `getLegalPropertiesForClass`.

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
through `resolveVisualState`. A graph that changes has to be opened again.
[`@cgv/react`](../react/README.md) does this for a React host.

## Drawing a SPARQL result

`projectSparqlResult(ontology, result)` turns the answer of `arango-sparql-py`'s `/execute` to a
run with `graph: true` into a `GraphView`:

```ts
const { nodes, edges, meta, report } = projectSparqlResult(ontology, result, { rows: tableRows, sourceId: "bank" });
```

Classes come from the query's patterns, or else from the ontology's domains and ranges. Ids are
minted from the declared keys (`keyFields`), so another query, or the same data in another
physical layout, gives the same nodes. Select the keys to get canonical ids: an entity without
them gets an ephemeral id, and `report.unidentified` names the keys that are missing. Values that
may be document ids are left out and counted in `report.ambiguous`. Rows that are not a graph
come back as `meta.refusal`.

## Classes on their own

`classSummary(ontology, classIris?)` gives a node per class, with `instanceCount` and
`uncoveredFraction` where the ontology has them, an edge per relationship, and an edge from each
subclass to its parent. A relationship that does not say which classes it connects is listed in
`report.unplaced`.

`identityKeys(ontology, classIri)` gives the class whose name goes into the ids, and the keys.

## Asking the backend

`graphService(base, fetch)` has `sources`, `ontology`, `load` and `expand`, for the endpoints of
[services/backend](../../services/backend/README.md#over-http). `expand` takes each node's
`locator`. A call that fails throws a `GraphServiceError` with a `code` and a message to show.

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
