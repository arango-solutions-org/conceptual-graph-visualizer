# conceptual-graph-visualizer

A graph visualizer that styles a graph from its **conceptual model** (the ontology: classes,
their hierarchy, and properties), not from how the data happens to be stored.

**Status: early.** The contract core, the canvas and the backend are built and tested. The
backend reads graphs from ArangoDB and from a contextual data fabric. The canvas can also be used
without it: a host application supplies the graph and the ontology, and this draws them.

## Why

It exists because viewing contextual graphs and contextual layers needs an ontology-driven
visualizer. The first place it is used is
[arango-sparql-py](https://github.com/arango-solutions-org/arango-sparql-py), which runs SPARQL
queries over ArangoDB: the results are entities whose classes come from an ontology, and they
are drawn from that ontology, without styling written by hand for each query.

Ontology-driven means the look is resolved from the classes: every class gets a colour and a
shape from its place in the class tree, a subclass looks related to its parent, an entity of
several classes is drawn as its most specific one, and an entity whose class the ontology
lacks is drawn grey and counted, never guessed at. The same ontology gives the same picture
for every query.

## What is here

| Part | Where | State |
|---|---|---|
| **Contract core** (Rust): spec validator, conceptual identity, canonical order, layouts, class precedence, palette, style resolver with legend, a graph that changes in place with undo, and turning query results into graphs | [`crates/`](crates/README.md) | Built. One crate, compiled to WebAssembly, a Python extension and a command-line validator. All three are held to the same recorded answers in CI. |
| **`@cgv/core`** (TypeScript): types, and one typed function per rule | [`packages/core`](packages/core/README.md) | Built. Runs on the WebAssembly build. |
| **`@cgv/react`**: the canvas and legend, over sigma.js | [`packages/react`](packages/react/README.md) | Built. Draws what the core resolves, with layouts, expand and collapse, pinning, selection, context menus, details, status messages and undo. No icons yet. |
| **Backend** (FastAPI) | [`services/backend`](services/backend/README.md) | Built. Checks specs, and serves graphs from a data adapter over HTTP. |
| **Data adapters** | [`adapters`](services/backend/src/cgv_backend/adapters) | Two: [ArangoDB](services/backend/README.md#a-graph-from-arangodb), through `arango-sparql-py`, and a [contextual data fabric](services/backend/README.md#a-graph-from-a-data-fabric). |

The rules about what a graph means and how it looks are written once, in the Rust core. The
TypeScript and Python packages call it, so the browser and the backend cannot disagree. What is
built and what is still to come is in the [requirements](docs/conceptual-graph-visualizer-prd.md#3-roadmap).

## Using it

The canvas does not fetch data. A host gives it three things, its own or the backend's, and it
draws them:

- a **`GraphView`**: nodes with ids, labels, class IRIs and attribute values, and edges;
- an **`OntologyModel`**: classes, subclass links and properties;
- a **`DisplaySpec`**: which may declare no styles at all, in which case every colour and shape
  is derived from the class tree.

[`packages/react/README.md`](packages/react/README.md) shows the few lines this takes in a
React app. The packages are not published to a registry yet. A host installs both of them from
tarballs, which `npm pack --workspaces` builds and writes. Like the harness below, it needs
`rustup`, Node 22 or later, and `npm ci` first.

To see it draw, with `rustup`, Node 22 or later and `npm` installed:

```sh
npm ci
npm run harness --workspace @cgv/react
```

To see it over a real ArangoDB, `services/backend/demo/run.py` starts everything it needs in one
go: see [the demo](services/backend/README.md#the-demo).

## Contributing, security, license

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup and the checks. Report security problems as
[SECURITY.md](SECURITY.md) describes. MIT licensed: see [LICENSE](LICENSE).
