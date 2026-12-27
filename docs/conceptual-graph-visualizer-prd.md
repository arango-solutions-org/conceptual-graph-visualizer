---
title: Conceptual Graph Visualizer — Product Requirements Document
project: conceptual-graph-visualizer
org: arango-solutions-org
status: draft
version: 1.0.0
date: 2026-12-17
reconciled: 2026-12-26
consumers:
  - arango-solutions-org/arango-sparql-py
  - arango-solutions-org/contextual-data-fabric
  - arango-solutions-org/argos
---

# Conceptual Graph Visualizer — Product Requirements Document

> **Source of truth (`PRD_FILE: docs/conceptual-graph-visualizer-prd.md`).**
> Implementation, commits, and pull requests trace to the markers in this file:
> `CGV-CC-*` cross-cutting invariants, `CGV-FR-*` functional requirements,
> `CGV-NFR-*` performance and operational budgets.
>
> Reconciled 2026-12-17 with the archived pre-migration `PRD.md`,
> `IMPLEMENTATION-PLAN.md`, and `SPEC.md`. Those documents deferred
> `arango-sparql-py` embedding and contextual-data-fabric to their Phases 6–7
> and left `(binding → effect)` execution in their Phase 8. This document pulls
> the SPARQL and CDF integration forward and keeps the Phase 8 schema slots in
> spec 1.0. The archived phase numbers are historical; the roadmap below is
> the one to build.
>
> Reconciled 2026-12-26 with the code on `main`: §2, §3, and the "Open" notes
> below say what is built and what is not.

---

## 1. Purpose

Querying knowledge graphs and virtualized data fabrics produces conceptual
answers: entities typed by an ontology, connected by explicit edges, foreign-key
value joins, or in-memory topology walks. A visualizer that styles by collection
name or `_id` breaks across labeled property graphs, multi-collection property
graphs, and federated SQL or warehouse legs. A visualizer that treats each
paint as a fresh JSON snapshot cannot expand a neighborhood without tearing
down WebGL state.

**Objective.** A WebAssembly conceptual graph engine and discovery workspace
(`cgv-core`, `@cgv/core`, `@cgv/react`, `cgv-py`, `cgv_backend`) that projects
single-store SPARQL results and federated CDF answers onto one ontology-styled
canvas, and that supports incremental multi-hop discovery. `arango-sparql-py`
and `contextual-data-fabric` are the first two backends. ArGOS hosts keep
working through the `control-plane-graph` 0.1.0 view model.

## 2. What already shipped

Phase 0 of the archived plan finished on 2026-12-11 through 2026-12-13: the
contract core is a Rust crate, compiled to WebAssembly, to a PyO3 extension,
and to `cgv validate`. `@cgv/core` and the backend call that crate. The shared
cases in `crates/cgv-core/tests/vectors` hold the three builds to the same
bytes. The canvas draws a resolved graph, including click selection and node
drag.

Phases 1, 2, and 4 of the roadmap below, and most of Phase 3, followed from
2026-12-18 through 2026-12-25:

- **Phase 1.** The arena with undo, its worker bridge, the Barnes-Hut and
  LinLog layouts, and whole-graph arrangements.
- **Phase 2.** The SPARQL projector, `ArangoSparqlBackend`, the class summary,
  the graph endpoints, and the `#4` vs `#5` test, which CI runs against a real
  ArangoDB.
- **Phase 3, in part.** `project_cdf_envelope` and `CdfFederationAdapter`.
- **Phase 4.** The context menu, detail panel, status banner, edge picking,
  drag-to-pin, and the `arango` and `arangoDark` themes.

**Open:**

- Per-leg streaming and the four lenses (`CGV-FR-8`).
- `buildContextMenu` and `getLegalPropertiesForClass` are still TypeScript
  (`CGV-CC-1`).
- All of Phase 5 (`CGV-FR-10`).

## 3. Roadmap

Old phase numbers in parentheses are the archived `SPEC.md` phases. They are
not the build order.

| Phase | Build | Archived phase |
|---|---|---|
| 0 | Contract core, validator, identity, resolver, canvas shell. **Done.** | Phase 0 |
| 1 | Mutable WASM `GraphArena`, binary `TypedArray` Web Worker bridge, Barnes-Hut ForceAtlas2 / LinLog, anchored radial expansion, `layeredDag`. **Done.** | New. Replaces the pairwise seeded layout as the scale path. |
| 2 | Rust conceptual projector: `EntityLocator`, `project_sparql_result` over `arango-sparql-py` `GraphShape`, `ArangoSparqlBackend` with `classSummary`, `expand_nodes`, and the `#4` vs `#5` invariance test. **Done.** | Old Phases 1 and 7, pulled forward. |
| 3 | `project_cdf_envelope` and `CdfFederationAdapter`: dashed `synthetic: true` edges for CDF value-based `joinKeys` / `manifest.links`, mapping of `cdf:pageRank`, `cdf:component`, and `cdf:shortestPath`, progressive per-leg delta streaming, and the four standard lenses. **Projector and adapter done; streaming and lenses open.** | Old Phase 6, pulled forward. |
| 4 | `@cgv/react` object-centric workspace: `<GraphContextMenu/>`, `<GraphDetailPanel/>` with SQL/AQL citations, `<GraphStatusBanner/>`, edge picking, drag-to-pin sync, `"arango"` theme. **Done.** | Old Phase 2, plus the federation chrome. |
| 5 | Standalone BYOC container and the one-way stock `_graphThemeStore` lifter. **Not started.** | Old Phases 3 and 5. |
| — | `(binding → effect)` execution, expression grammar, client analytics, `describe` verbalization. Schema slots stay in spec 1.0. Execution stays unscheduled. | Old Phase 8. |

## 4. Cross-cutting requirements

### CGV-CC-1 — Single core

A rule about what a graph means or how it looks is written once, in
`crates/cgv-core`. `@cgv/core`, `@cgv/react`, `cgv-py`, and `services/backend`
call that crate. They do not restate the rule. The same input produces the
same bytes from the native build, the WebAssembly module, and the Python
extension. Recorded answers live in `crates/cgv-core/tests/vectors`. A rule
change re-records them and names every answer that moved.

**Open.** Two rules are still TypeScript, in `@cgv/core`: `buildContextMenu`
and `getLegalPropertiesForClass`. They move to the core.

### CGV-CC-6 — Phase 8 slots stay in spec 1.0

`packages/core/schema/spec-1.0.schema.json` keeps the forward-compatible
properties `bindings`, `analytics`, `composition`, `layers`, and `describe`,
and the `$defs` they use (`binding`, `effectItem`, `controlRef`). Removing
them is a breaking schema change and is out of scope. Spec 1.0 continues to
syntax-check those properties, including the `select.where` scans and
`NON_CANONICAL_CONTROL_REF`.

Nothing in v1.0 executes a binding, an analytic, a composition policy, a
layer stack, or `describe`. When one of those properties is present and
non-empty, `cgv-core` reports a diagnostic that the slot is populated and
unexecuted. It does not drop the slot, and it does not return `valid: true`
with an empty diagnostic list. The shared vectors pin the syntax checks and
the unexecuted diagnostic, a warning with the code `UNEXECUTED_SLOT`.

Any other setting that the resolver does not act on, such as
`layout.policy: reflow`, is a warning too, with the code
`SETTING_WITHOUT_EFFECT`.

`legend` is not in this set. The resolver already returns a legend.

### CGV-CC-8 — `control-plane-graph` 0.1.0 superset, and no type sniffing

`GraphView` in `@cgv/core` and in `services/backend` is a strict superset of
`control-plane-graph` 0.1.0 (`argos/graph/src/view.ts`). A view that only
sets `id`, `label`, `class`, `review`, `check`, and `attributes` on nodes,
and `id`, `source`, `target`, `label`, and `property` on edges, remains
valid. Widening fields are optional.

Each node may carry `locator?: EntityLocator`. `EntityLocator` is the
conceptual handle a follow-up SPARQL expansion needs: class IRI, declared
key attributes, and an optional source id. It carries no physical `_id`,
`_key`, `_from`, `_to`, or collection name. Hosts that omit `locator` still
render.

`@cgv/react` stays a backwards-compatible superset of that package: the same
view model, sigma.js 3 and graphology, and a canvas a host can mount with a
`GraphView` plus an ontology and a spec. New components are additive.

**§6.1.2, carried forward.** The visualizer consumes ASA, CSI, and OWL
strictly. It does not infer entity types by sniffing field names such as
`label`, `labels`, `type`, `_type`, `kind`, or `entityType`. A missing
analyzer bundle fails loudly (`ANALYZER_NOT_INSTALLED` or an equivalent
diagnostic). It does not invent classes and return a successful picture.
Profiling a property's distribution for a future binding candidate is
allowed. Deciding what the entities are is the analyzer's job.

## 5. Functional requirements

### CGV-FR-1 — Display spec validator

`validateSpec` checks `spec-1.0.schema.json` and the semantic rules already
pinned by the shared vectors: physical-key rejection, unknown class and
property, domain mismatch, nullable `missing` policy, duplicate rule ids,
`==` on a rule operator, non-canonical `#/controls/…` `$ref`, `fa6-solid:`
icon prefixes, collection-prefixed class keys, and `source.` / `target.` on
a rule property. Diagnostics carry a JSON Pointer, a stable code, and a
suggestion where one exists. These warn and still validate: `working`
ontology versions, hue-only class styles, multi-parent classes, relationship
names that the ontology does not declare, colors that are not `#rrggbb`,
`#rgb` or a known semantic role, populated slots that nothing executes, and
settings without effect.

### CGV-FR-2 — Conceptual identity

Node ids are minted from the root class and the declared key fields, with
reserved characters percent-encoded, tenant scope when a tenant is given,
and `identityKind: "ephemeral"` when a key is missing or empty. Edge ids are
minted from the property IRI and the two endpoint ids. Two tenants that
share a business key do not share an id.

### CGV-FR-3 — Resolution, palette, order, and seeded layout

The core resolves a visual state from a spec, a `GraphView`, and an
ontology: Fresnel specificity, the documented DAG tie-break, HCL tree
colors, three-valued `present` / `null` / `partial` handling, unknown
classes drawn as not-evaluated, and a legend computed from what is on
screen. Nodes and edges are ordered by conceptual id before layout. The
seeded layouts are `forceAtlas2`, `circular`, and `grid`. A style or theme
change does not move nodes whose positions were pinned. A spec may size
nodes by degree (`styles.defaults.nodeSizeByDegree`).

This requirement is the Phase 0 layout. `CGV-FR-6` replaces the force
algorithm for large graphs. It does not remove circular or grid.

### CGV-FR-4 — Class summary and instance drill-in

`GraphView.meta.abstractionLevel` is `"classSummary"` or `"instance"`.
A class-summary view is one node per ontology class, with counts and
coverage taken from ASA or CSI statistics (`instanceCount`,
`uncoveredFraction`), one aggregated edge per relationship, and one edge from
each subclass to its parent, whose count includes it. Reciprocal
pairs declared with `owl:inverseOf` draw as one edge. Where the ontology has
no count, `ArangoSparqlBackend` counts. A count that cannot be had is
`partial`, and a relationship without a known domain and range is reported.

Drill-in replaces a class node with its instances without discarding the
summary the user came from. The host asks the backend; the canvas does not
query a store itself.

### CGV-FR-5 — Physical-model invariance (`#4` vs `#5`)

The same business entities stored as account-taxonomy encoding `#4`
(discriminated labeled property graph) and encoding `#5` (multi-collection
property graph) produce the same `ResolvedVisualState` and the same seeded
coordinates. A CI test loads both shapes through `ArangoSparqlBackend` and
compares them. Collection names and `_id` values do not appear in the
resolved state.

### CGV-FR-6 — Phase 1 arena and layout

`cgv-core` keeps a mutable `GraphArena` across paints: upsert, expand,
collapse, pin, prune, and undo are deltas, not a new graph document.
A choice of layout or style takes its turn in the same undo history.
Layout runs off the main thread in a Web Worker. The worker exchanges
binary `TypedArray` columns (`Float32Array` positions and sizes,
`Uint32Array` colors), not a JSON snapshot of the graph.

The layout algorithms are Barnes-Hut ForceAtlas2, LinLog, anchored radial
expansion, and `layeredDag`. ForceAtlas2 is O(N log N). Expanding a
neighborhood anchors the nodes already on screen.

`arrangeArena` rearranges the whole graph on screen in one step: `radial`,
`circular`, `grid`, `layeredDag`, or `random`. It gives each node room for its
resolved size and leaves pinned nodes in place. It does not change what
`stepLayout`'s `radial` and `layeredDag` do, which is to place new nodes only.

### CGV-FR-7 — Phase 2 SPARQL projector and Arango backend

`project_sparql_result` lifts `arango-sparql-py` tabular bindings and
`GraphShape` into `GraphNode` and `GraphEdge` deltas. Class comes from the
query pattern or the ontology, never from a sniffed field. Unknown classes
are not-evaluated. A node minted here matches a node of the same conceptual
identity reached by browsing. An entity whose declared key the rows lack is
ephemeral and reported with the missing keys. A value that may be a store
id, and that the ontology does not explain, is reported and not shown.

`ArangoSparqlBackend` implements `ConceptualBackend` for one ArangoDB
source: `list_sources`, `get_ontology`, `load` at `classSummary` and
bounded instance level, and `expand_nodes`. Expand is bounded, ordered by
conceptual id, and returns truncation when the cap is hit. The nearest
neighbours stay, and a seed is named by its `locator`, since an id cannot be
turned back into a query. `services/backend` serves a backend's sources,
ontologies, loads, expansions and queries over HTTP; the host decides which sources a
caller reaches. The `#4` vs
`#5` test in `CGV-FR-5` runs against this backend.

### CGV-FR-8 — Phase 3 CDF federation

`project_cdf_envelope` lifts a CDF `AnswerEnvelope` plus the catalog link
manifest into deltas. The query's patterns are read from the envelope's own
SPARQL. A value join declared by `joinKeys` or `manifest.links` that has no
physical edge becomes an edge with `synthetic: true`, drawn dashed. A
`joinKeys` join links only where the value identifies one of the two
entities; any other is reported. `cdf:pageRank`, `cdf:component`, and
`cdf:shortestPath` map onto node or edge attributes the lenses can read.

An envelope holds only the selected columns. An entity is drawn if the rows
hold its declared key, and otherwise reported with the number of rows and
the keys still to select. A masked value is neither shown nor used as a
key. A refused envelope, or one whose query is not a plain pattern, is a
refusal and not an empty graph.

`CdfFederationAdapter` asks a running fabric over HTTP: loads, the class
overview, expansions, and questions in SPARQL or in words. The fabric does
every join. A question that selects no keys is widened with them first, and
the answers to several questions are projected as one graph. A question in
words becomes SPARQL that the reader can see and change before it is run
again, and the words that it does not use are named. A query that is refused says why and leaves the graph as it was.

**Open** from here to the end of this requirement: an answer arrives whole
today, and there are no lenses.

Results stream per leg. A late or refused leg updates the arena by delta.
The four lenses are Semantic, Source and Delivery Mode, Freshness and
Governance, and Centrality. A lens changes paint. It does not recompute
the layout unless the user asks.

### CGV-FR-9 — Phase 4 workspace

`@cgv/react` provides:

- `<GraphContextMenu/>` — ontology-typed actions and expand, including
  multi-select intersection, opened from a right-click on a node or an edge.
- `<GraphDetailPanel/>` — read-only detail and the SQL or AQL citations on
  the element's provenance.
- `<GraphStatusBanner/>` — partial leg, withheld source, stale `as_of`, and
  refusal. A refusal is visible. The canvas does not draw an empty success.
  `GraphView.meta` carries these as `partial`, `failedSources`, `withheldSources`
  (a count, never names), `staleSources` (the host decides what is stale), and
  `refusal`. Which notices they make, and what an element's detail is, are core
  rules (`graphStatus`, `describeElement`).
- Edge picking as a first-class target, distinct from node picking.
- Drag-to-pin: a dragged node writes its position back to the arena and
  the next paint keeps it.
- An `"arango"` theme alongside `light` and `dark`, with `"arangoDark"`
  for dark pages.

Actions stay `readOnly: true`. The canvas does not write the store.

### CGV-FR-10 — Phase 5 standalone container and stock themes

A single container serves the static UI and the HTTP API. It can run
without an ArGOS host. Stock `_graphThemeStore` documents lift one way
into a display spec. The lift reports every property it could not carry.
It does not write the stock document back.

**Open.** Not started.

## 6. Performance budgets

### CGV-NFR-1 — Off-thread incremental layout

Past the seeded Phase 0 layouts, force layout runs in the worker from
`CGV-FR-6` and is O(N log N). A paint that only changes style does not
run layout. The interactive target carried by the backend protocol is
5,000 nodes and 15,000 edges. Above the admission ceiling (50,000 nodes
or 150,000 edges) the backend refuses with a structured admission error
instead of truncating quietly.

### CGV-NFR-2 — Column transfer

A repaint of an open graph reads column arrays. It does not resend the
graph as JSON. Positions the user pinned survive that repaint.

## 7. Non-goals

- Writing ontology or instance data back. CGV is read-only.
- Executing cross-source joins in the browser. CDF and `arango-sparql-py`
  own join execution, masking, and admission.
- Executing Phase 8 bindings, analytics, composition, layers, or `describe`.
  The slots stay valid in the schema (`CGV-CC-6`). Execution is a later
  spec change.
- Replacing the SPARQL or Cypher editor. Hosts keep their editors.
- Heuristic entity-type detection (`CGV-CC-8`).

## 8. Target shape

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Host backends                                                              │
│  ArangoSparqlBackend (Phase 2)          CdfFederationAdapter (Phase 3)     │
│  • SPARQL GraphShape                    • AnswerEnvelope + manifest.links  │
│  • classSummary, expand_nodes           • synthetic edges, per-leg deltas  │
│  • #4 LPG vs #5 PG invariance           • pageRank, component, shortestPath│
└──────────────────────────────┬─────────────────────────────────────────────┘
                               │ GraphDelta + EntityLocator
                               ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ cgv-core (Web Worker)                                                      │
│  GraphArena deltas · Barnes-Hut / LinLog / radial / layeredDag             │
│  Ontology, Fresnel, tree colors, three-valued lens resolution              │
│  TypedArray columns out · Phase 8 slots diagnosed, not executed            │
└──────────────────────────────┬─────────────────────────────────────────────┘
                               ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ @cgv/react                                                                 │
│  Canvas, legend, context menu, detail panel, status banner                 │
│  A control-plane-graph 0.1.0 GraphView still mounts                        │
└────────────────────────────────────────────────────────────────────────────┘
```
