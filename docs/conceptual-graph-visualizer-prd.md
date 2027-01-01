---
title: Conceptual Graph Visualizer — Product Requirements Document
project: conceptual-graph-visualizer
org: arango-solutions-org
status: draft
version: 1.1.0
date: 2026-12-17
reconciled: 2026-12-26
amended: 2026-12-28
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
>
> Amended 2026-12-28: Phase 6 adds icons, an editable legend, saved SPARQL
> queries, contextual actions and rules attached to the ontology, and themes
> that hold all of them (`CGV-FR-11` to `CGV-FR-16`). Importing stock Arango
> Platform themes is no longer planned (§7).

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
- All of Phase 5 (`CGV-FR-10`), and the rest of Phase 6 (`CGV-FR-14`, and
  the query rules of `CGV-FR-15`).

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
| 5 | Standalone BYOC container. **Not started.** | Old Phase 3. The stock theme lifter of old Phase 5 is dropped (§7). |
| 6 | Themes and what they hold: icons, the editable legend, saved SPARQL queries, and contextual actions and rules attached to the ontology. **Icons, themes of styles, the editable legend, saved queries, actions on nodes, edges and the empty canvas, also those that the ontology carries, and rules with a property condition done; the rest open. Built before Phase 5.** | New. |
| — | `(binding → effect)` execution, expression grammar, client analytics, `describe` verbalization. Schema slots stay in spec 1.0. Execution stays unscheduled. | Old Phase 8. |

Phase 6 is built in this order: icons; then themes that hold styles only, with
their layers and their store in the browser; the legend, which edits them;
saved queries; contextual actions; and rules on the ontology. Each of the last
three adds its part to the theme.

## 4. Cross-cutting requirements

### CGV-CC-1 — Single core

A rule about what a graph means or how it looks is written once, in
`crates/cgv-core`. `@cgv/core`, `@cgv/react`, `cgv-py`, and `services/backend`
call that crate. They do not restate the rule. The same input produces the
same bytes from the native build, the WebAssembly module, and the Python
extension. Recorded answers live in `crates/cgv-core/tests/vectors`. A rule
change re-records them and names every answer that moved.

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
Choosing an icon from the name of a class that the ontology declares
(`CGV-FR-11`) is not sniffing: it changes how a class looks, never what a
node is.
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
colors, `present` / `null` / `partial` / `masked` handling, unknown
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

The edge of a relationship has an `instanceCount` too: how many links the
source stores from the one class to the other. `ArangoSparqlBackend` counts
them for at most 5 seconds, in a few requests, so that one with very many links
does not take the others along. If the source stores only the inverse of what is
drawn, it counts that. An edge without a count was not counted. That is
so for a relationship to several classes, where counting would compare every
link with every instance, for one from several classes where this one is stored
only as its subclasses, as a link from an instance of two of them would count
twice, and for a data fabric.

Drill-in replaces a class node with its instances without discarding the
summary the user came from. The host asks the backend; the canvas does not
query a store itself.

Classes and instances can also be shown together. `typeLinks` in the core gives
an edge (`rdf:type`) from each instance to its class node: to its most specific
class, and to each if it is of several that none of the others includes. On the
demo page a switch, off at first, brings the classes of what is shown and these
links, also for what is added later. The classes above those come too, linked to
them as in the summary. Switched off, the page shows what it would
show if the switch had never been on. Undo covers it.
A type link is no link to a neighbour: collapse goes past it. The legend does not
count the node of a class among its instances.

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
`#5` test in `CGV-FR-5` runs against this backend. A query it cites starts with a
comment that says what it does, in the ontology's labels, and names its variables
after classes and properties.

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
key. Its entity says so: `attributeState` has `masked` for that property, and
the details panel reads "Hidden by policy". No rule judges the value, not even
one that asks whether there is one: the node is not evaluated, and not hidden
as if it had none. An action that needs the value is disabled, with that as the
reason. The newest answer counts: an earlier value that it masks is removed
from the graph, also as a label, and no undo brings it back. If only some values
of a property are masked, its state is `partial`: nobody says which, so undo can
still return to the values of an earlier answer. A refused envelope, or one whose query is not a plain pattern, is a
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
  What it offers is a core rule (`contextMenu`).
- `<GraphDetailPanel/>` — read-only detail and the SQL or AQL citations on
  the element's provenance. Of several queries, each says what it gave the
  node, and the panel names the key if it joins them. A SPARQL query is shown in
  color, with its IRIs behind prefixes that it declares, and asks for the same as
  the one that ran. How it is written for a reader is a core rule (`describeSparql`).
- `<GraphStatusBanner/>` — partial leg, withheld source, stale `as_of`, and
  refusal. A refusal is visible. The canvas does not draw an empty success.
  `GraphView.meta` carries these as `partial`, `failedSources`, `withheldSources`
  (a count, never names), `staleSources` (the host decides what is stale), and
  `refusal`. Which notices they make, and what an element's detail is, are core
  rules (`graphStatus`, `describeElement`).
- Edge picking as a first-class target, distinct from node picking.
- Drag-to-pin: a dragged node writes its position back to the arena and
  the next paint keeps it.
- An `"arango"` color set alongside `light` and `dark`, with `"arangoDark"`
  for dark pages. The spec calls this setting `palette.theme`. It is one part
  of a theme in the sense of `CGV-FR-16`.

Actions stay `readOnly: true`. The canvas does not write the store.

The menu on the empty canvas lists the layouts that the toolbar has and marks
the current one. A layout chosen there is one step to undo, as in the toolbar.
Ctrl+A, or Cmd+A on a Mac, selects every node that is drawn, except in a text
box, where it selects the text.

After an expansion, an opened class or an action, the nodes that it added are
selected, so that the next step can start from them. If it added none, the
selection stays. Undoing it selects what was selected before. The details panel can be made wider, up to a limit that leaves
room for the graph, and the width is remembered in the browser.

### CGV-FR-10 — Phase 5 standalone container

A single container serves the static UI and the HTTP API. It can run
without an ArGOS host.

**Open.** Not started.

### CGV-FR-11 — Phase 6 icons

The canvas and the legend draw the `icon` that a class style or a rule names.
Spec 1.0 already accepts it and the resolver already returns it. `@cgv/react`
ships one icon set under a license that allows it. A name that the set lacks is
reported, and the class keeps its shape.

An icon that is set for a class, or that the class inherits from a superclass
(`CGV-FR-3`), always wins. Only a class with neither is given one
automatically:

- The choice is a rule in `cgv-core` (`CGV-CC-1`). It matches the words of the
  class's label and local name against the icon set's own keywords. The same
  ontology always gives the same icons.
- A class with no match takes the automatic icon of its nearest superclass that
  has one, by the same tie-break as styles.
- A class with no match at all keeps its shape. A poor guess is worse than none.
- Property names, attribute values and collection names play no part
  (`CGV-CC-8`).

An icon can be set to "none", which gives the class its plain shape and stops
an automatic or inherited one. The word is `"none"`, which spec 1.0 already
accepts, since `icon` is any string.

Shape and color stay readable without the icon, so that zooming out or a
missing icon loses nothing.

**Done.** The set is 94 drawings from [Lucide](https://lucide.dev) under the ISC
license, bundled in `@cgv/react`. The core holds their names and keywords
(`icons.rs`, `iconNames`). The last words of a class's name decide, so
"Customer Account" is an account. A word with several meanings counts only when
it is the whole name: "Order" is a purchase, "Court Order" gets no icon. Neither
does a name with a joining word, such as "Bill of Materials" or "Revenue per
Customer", unless the set knows the whole phrase. When the label gives no icon,
the local name is asked, but not for a word that the label has too. A node that
is too small to read an icon on is drawn without it.

### CGV-FR-12 — Phase 6 editable legend

The legend is where a reader changes how the graph looks, as in the Arango
Platform's visualizer, but by ontology class and relationship instead of
collection.

- **Class:** color, icon, shape, size, the property used as the label, and the
  properties shown on hover.
- **Relationship:** color, width, line style, arrows, and label.
- **Rules:** add, change, reorder, turn off and delete the rules of
  `CGV-FR-15`. The legend says how many elements each one changed.
- **Select** all elements of a class or relationship that are on screen.
- **Revert** one class, one relationship or everything to the saved theme.

An edit is a change to the display spec, checked by the validator
(`CGV-FR-1`), so the picture can always be reproduced from the spec. It takes
its turn in the arena's undo history and does not move nodes. A style set on a
class applies to its subclasses, and the legend says when a class inherits the
style it shows. Unsaved edits are marked, and survive a reload of the page.

**Done.** What is there:

- **Editing.** `GraphLegend` with `editing`: color, icon, shape, size, label and
  the properties shown on hover, of a class; color, width, line style, arrows
  and label of a relationship. Select all that are drawn, and revert one.
- **Hover.** The canvas draws the properties under the label of the node that
  the pointer is on, by their names in the ontology.
- **Arrows.** `arrow` of a relationship in spec 1.0: a head at the `target`,
  which is the default, at the `source`, at `both` ends or at `none`.
- **Rules.** The legend lists every rule of the spec in the order they run, with
  how many elements each one applies to. A rule can be added, changed, moved,
  turned off and deleted, and all of them set back to the saved theme. The
  rules of the host's own spec are listed, and not to be changed.
  `ruleTerms` in `cgv-core` says which properties a rule for a class can test,
  and which comparisons the ontology's datatype allows. A rule for edges is
  offered every property, those on screen first: the ontology does not say
  which ones a relationship has.
- **Off, and unfinished.** `enabled: false` in spec 1.0 turns a rule off and
  leaves it in the spec. A condition that needs a value and has none does
  nothing, and the validator warns of it.
- **Where a setting comes from.** `styleSettings` in `cgv-core` reads each
  setting off the resolver and names the class that has it.
- **Unsaved edits.** `useThemes` keeps them as the last layer of `CGV-FR-16`,
  checks each with the validator, saves them into the theme or as a new one, and
  drops them. `browserDrafts` keeps them over a reload.
- **Undo.** The page's undo history holds the look: the theme, the form it had,
  and the edits. So it goes back over a save too.
- **Borders.** A class with a color of its own and no border color gets a border
  of that color's shade. It had the one of the automatic color.

The rules attached in the ontology are `CGV-FR-15`.

### CGV-FR-13 — Phase 6 saved SPARQL queries

A reader can name a SPARQL query, save it, find it again, run it, change it and
delete it. A question in words can be saved with the SPARQL it became. The
answer is drawn as any other query's is (`CGV-FR-7`, `CGV-FR-8`).

A saved query is an ontology query template, in the format of
[`ontology-query-templates`](https://github.com/arango-solutions-org/ontology-query-templates):
one read-only `SELECT` over the ontology's terms (`sh:select`), with a
description, optional typed inputs (`sh:parameter`), and optional example
questions. The library loads and checks it. `services/backend` calls the
library and does not restate its checks. A query with inputs asks the reader
for them before it runs.

The library refuses some SPARQL that a source may answer, such as `VALUES` and
`MINUS`. A query without inputs can be saved all the same. It is marked as a
plain query, with the reason, and cannot be used as an action or a rule.

Queries name classes and properties, never collections, so a saved query is
not tied to one source. It works on each source that maps the terms it uses,
with the same datatypes, and that supports its SPARQL. AQL is not accepted.

**Done.** What is there:

- **Service.** `POST /api/v1/templates/write` and `/read` turn a query into a
  template in Turtle and back. `/query` takes the template with the values of its
  inputs. The service keeps no query.
- **Inputs.** Each `$name` in the pattern of a query is an input, unless the
  query selects it or also writes it `?name`. The reader gives its datatype, and
  can make it optional. The name is `rdfs:label`, which the library does not
  read, and inputs are listed in the order of the query.
- **Store.** The `QueryStore` interface, and `browserQueries`, which keeps the
  Turtle in the browser by the id of the ontology. `useSavedQueries` in
  `@cgv/react` lists, saves and deletes.
- **In a theme.** A query is kept in the theme in use, or as the reader's own, which
  is there with any theme. The reader chooses when saving. Of those with the same
  IRI the theme's is used, then the reader's own, then the ontology's
  (`CGV-FR-14`).
- **Page.** The Ask box on the demo page saves, finds, runs, changes, renames and
  deletes them.

An input with a class takes the node that is selected in the graph, or an IRI.

### CGV-FR-14 — Phase 6 contextual actions attached to the ontology

A contextual action is a saved query that takes what is selected as its input.
It is the counterpart of the Arango Platform's canvas actions, in SPARQL.

An action is attached to the class it is for, as a procedure is attached to a
frame. The ontology says what can be asked of an account, and every host that
loads the ontology offers it. The link is the library's `tq:template`:

```turtle
c:Account tq:template ex:accountContracts .

ex:accountContracts
    a tq:QueryTemplate ;
    rdfs:label "Show contracts" ;
    sh:description "Given an account, list its contracts." ;
    sh:prefixes <https://example.org/onto> ;
    sh:parameter [ sh:path ex:account ; sh:class c:Account ] ;
    tq:returns [ tq:var "contract" ; sh:class c:Contract ] ;
    sh:select """
      SELECT ?contract WHERE {
        $account a c:Account ; c:holds ?contract .
        ?contract a c:Contract .
      }
    """ .
```

- **Where it is offered.** An action on a class is offered on its instances and
  on those of its subclasses. An action on a relationship is offered on its
  edges. An action attached to the ontology itself, or to `cgv:Canvas`, is offered
  on the empty canvas. A template attached to nothing is only a saved query (`CGV-FR-13`).
  With several nodes selected, an action is offered if every one allows it.
- **On a class.** A node that stands for a class, or an edge between two of them,
  offers the same actions. There is no instance to start from yet, so the action
  asks for one, from a list of the first of them or as the node that is selected.
  The details panel lists the actions of a selected class, relationship, node or
  edge, with their descriptions.
- **Inputs from a node.** An input whose `sh:path` is a property of the class
  takes the node's value for it, from its `locator` first, written as the
  datatype that the input declares. An input with a `sh:class` takes the node if
  the node is of that class or a subclass. If several inputs could, the first
  required one in the template's own order does, and the reader is asked for the
  others. Where the source has no IRI for the node, the backend fills the input
  with a plan: a template that finds the instance by its declared key goes in
  first. The CDF adapter refuses sub-queries, so the two are joined flat (the
  library's `inline_flat`). An action that cannot be is disabled there.
- **Inputs from an edge.** Two paths of their own, `cgv:sourceNode` and
  `cgv:targetNode`, mark the inputs that take the nodes at its source and its
  target. A property that is only called `sourceNode` stays a property. Any other input takes the edge's value for its `sh:path`.
- **Inputs that cannot be filled.** An input that stands for the selection is
  never asked for. If the node has no key, or the value is masked, was not read
  or does not fit the datatype, the action is disabled, with the reason. An
  optional input is left out if the node is known to have no value, but not if
  the value was not read or nobody says: the answer would be wider than the
  reader expects. An
  input that has nothing to do with the selection, such as a date, is asked for.
- **Several nodes.** A template's input takes one value, so the action runs
  once for each node, up to a limit. The answers are added as one step of undo.
- **What it does.** The answer is added to the graph around the selection,
  within the same limits as an expansion. Edges come from the relationships that
  the query names. A query that names none adds nodes without a link to the
  selection. It changes no data
  (`readOnly: true`), and runs as the reader, with the reader's permissions.
- **Refusals.** An action that the library refuses is not offered, and the
  reason is in the diagnostics. One bad template does not take the others with
  it. What a source refuses is known only when the action runs, and is shown
  then (`<GraphStatusBanner/>`).

`ConceptualActionDef` in `@cgv/core` is what the menu receives. An action from
the ontology becomes one, and `applicableTypes` is the classes it is attached
to. Automatic templates, which the library makes for each class, may be offered
too, without repeating the menu's own expand entries.

**Done for nodes, edges and the empty canvas, from saved queries and from the
ontology; the rest open.** What is there:

- **In the ontology.** `queries` of the `OntologyModel` has each template that the
  ontology carries, as a Turtle text of its own with the prefixes it is declared
  to use. So one that is bad is told by itself. `read_turtle` fills it.
- **Changing one of the ontology.** The ontology is not written. A change, or taking
  it out of the menu, keeps a copy with the same IRI in the theme or as the
  reader's own, and that goes before the ontology's. Reverting drops the copy. The
  copy does not follow later changes to the ontology.
- **Attaching.** A saved query, in a theme or the reader's own, holds its
  `tq:template` triples in its own Turtle, as `offeredOn`. So an action goes
  where its theme goes. The Ask box offers a query that takes a node in the menu of
  its class, and the reader can turn that off.
- **On an edge.** The library names an input after its path, so a query for an edge
  has `$sourceNode`, `$targetNode` or both. One that takes neither end is not
  offered there. If a node is not of the class of its input, the action is switched
  off, or without that input if it is optional.
- **On the empty canvas.** `cgv:Canvas` also works for an ontology without a name,
  and in a theme. Nothing fills an input there, so all are asked for.
- **Offering.** `queryActions` turns a saved query into `ConceptualActionDef`s, one for
  each kind of menu.
  `cgv-core` decides which input takes the nodes, and says why an action is
  switched off: no input fits, or more than ten nodes are selected.
  An input whose path is a property of every selected node takes the value of each,
  written as its datatype, and of an edge the value that it has. The key of a node
  counts also where its attributes were not read. A property that only some of the
  nodes can have is asked for. In the Ask box, a reader who saves a query for the menu
  of a class can fill an input with the property of its name.
  A query on a class that has no input for a node or its values is not offered, nor is one that
  uses its input where the library lets no node go (`noNode`).
- **Running.** `/query` takes `nodes`, the `locator` of a node for an input. The
  source's `NodeBackend` says how the node is found by its keys, and that is
  joined into the query. The query also selects the keys of what it is about, so
  that the answer is linked to the node. On ArangoDB that changes none of its
  rows. A data fabric takes no optional keys, so there an entity without a key is
  left out, as in every query. An action that asks for more has a form on the demo page.
  The page says so if an action finds only what is already in the graph.

Still open, in this repository:

- the actions of an ontology behind a data fabric. Its catalog does not carry
  them;
- a query with `UNION` or a query within it gets no keys, so its answer may not
  be linked to the node. With `DISTINCT` and `LIMIT`, neither is what the query
  only passes through. The page then says which keys to select;
- a way in the Ask box to fill an input of a new query with a value of an edge;
- a try against a running data fabric.

And in the library, or around it: a display name (`rdfs:label` until then,
falling back to the description), the order of a template's inputs, a template attached to more than one class, and
loading that reports a bad template instead of stopping at it.

### CGV-FR-15 — Phase 6 rules attached to the ontology

A rule changes how the elements that meet a condition look: "accounts with
high risk are red". Spec 1.0 has such rules (`styles.rules`), each with a
class, a condition and a style. Phase 6 lets a rule be attached to its class in
the ontology, in the same way as an action.

A rule's condition takes one of two forms:

- **A property condition**, as in spec 1.0 (`when`). `cgv-core` evaluates it on
  the values already in the graph, with the same handling of missing values.
- **A query**, a template that returns the instances the rule applies to, for a
  condition that one element's values cannot answer, such as "accounts with an
  open ticket". The backend runs it for the nodes on screen, in batches and up
  to a limit. Only a node that was asked about, in an answer that is complete,
  can be drawn as not matching. Every other node is not evaluated: one beyond
  the limit or without a key, one whose source failed or refused, and every
  node while the reader has not allowed the rule.

An attached rule applies to subclasses, and has the same style properties and
priorities as a rule in a spec. A rule is about appearance only. It does not
infer facts, and does not add types or values to the graph.

**Done for property conditions, and for the styles of classes and
relationships.** What is there:

- **Terms.** The namespace `https://arango.ai/ns/conceptual-graph-visualizer#`
  has the names of spec 1.0: a class has `cgv:color` or `cgv:icon`, a
  relationship `cgv:lineStyle`, and a rule `cgv:when`, `cgv:apply` and
  `cgv:priority`. `cgv:rule` attaches a rule to its class or relationship. The
  schema of the spec is the only list of these names, so a new style property
  needs no new term.
- **A rule has an IRI,** which is its id, and is on one class. One without an IRI,
  on no class or on several is not used.
- **Reading.** `read_styles` in the backend turns the RDF into `styles` of the
  `OntologyModel`, and decides nothing. `ontologyLook` in `cgv-core` checks it
  with the validator of the spec. It sets aside a rule or a setting that cannot
  be used, says why, and uses the rest: a reader can seldom mend the ontology.
- **On the page.** The legend lists these rules. One can be changed, turned off,
  and set back to what the ontology says. A theme holds only the ones it changes,
  so the others follow the ontology.

**Open.**

- **Query rules.** They need the template library to fill one input with a list
  of nodes, and are not built before that: one query for each node does not fit
  the target of `CGV-NFR-1`.
- **A data fabric.** Its catalog carries no styles or rules, so there the ontology
  adds nothing yet.
- **Turning a rule on again.** A theme has a copy of each rule that it turns off.
  If the ontology has changed the rule since, turning it on brings back the copy,
  and the legend offers to revert it. A copy that no longer fits still keeps the
  rule off.
- **Moving a rule of the ontology,** or putting one of the theme before it. A theme
  has no way to say this.

### CGV-FR-16 — Phase 6 themes

A theme is a named, saved set of everything that makes a graph look and behave
a certain way:

| Part | Requirement |
|---|---|
| Color set, and the colors, shapes, sizes and labels of classes and relationships | `CGV-FR-3`, `CGV-FR-12` |
| Icon assignments | `CGV-FR-11` |
| Rules | `CGV-FR-15` |
| Saved queries | `CGV-FR-13` |
| Contextual actions | `CGV-FR-14` |

- **Bound to an ontology, not to a database.** A theme names the ontology it was
  written for (`ontologyRef`) and holds no collection name, `_id` or AQL. It
  works on every source that maps that ontology. Opened with another version, it
  sets aside each part that no longer fits, such as the style of a class that is
  gone, reports it, and applies the rest. The saved theme keeps those parts.
- **Not the layout.** A theme does not carry `layout`, and switching themes does
  not move nodes.
- **Attached without editing the ontology.** A theme attaches its actions and
  rules to classes from outside, so a reader needs no right to change the
  ontology.
- **A theme overrides the ontology.** There are four layers: automatic choices,
  what the ontology itself carries, the theme, and unsaved edits. For each
  setting of a class, the last layer that sets it wins, on the class or on a
  superclass. How specific the class is decides only within a layer: if the
  ontology makes `CustomerAccount` blue and the theme makes `Account` red,
  customer accounts are red. Rules apply after class styles, layer by layer, and
  by priority within a layer. An action or rule with the same id as one in an
  earlier layer replaces it, and a theme can hide one. A replaced rule runs where
  the first one did, or saving a small change to it could change the picture.
- **Saving keeps the picture.** Saving folds the edits into the theme. An edit to
  a class also clears the theme's own settings that it overrode on subclasses,
  so that the saved theme looks as the screen did.
- **Switching with unsaved edits.** Edits belong to the theme they were made on.
  The reader is asked to save or discard them. Undoing the switch brings back
  the theme and its edits.
- **Managing them.** Create from what is on screen, rename, describe, copy,
  switch, delete, set as default, export to a file and import from one. Switching
  is one step of undo.
- **Where they are kept.** In the browser first, then in a store that the host
  provides, so that a team can share them. Saving a theme writes that store
  only, never the ontology or the data.
- **Themes from someone else.** Every part is checked when a theme is opened.
  Its actions run only when chosen. Its query rules do not run until the reader
  allows them.

**Done for styles, and for saved queries with their actions; the rest open.**
What is there:

- **File format.** One JSON document: `themeVersion`, `spec`, a display spec
  without `layout`, and `queries`, each with its `iri` and its template as
  `turtle`, which also says which classes it is an action on. Its rules are those
  of the spec, with the names that they have on the ontology.
  A part that a version does not know is reported, and kept.
- **Queries are not part of the look.** One is saved in the theme at once, without
  the unsaved edits, and undo does not take it back. `openTheme` sets aside an
  entry that is no query. Whether a template can be used is for the service
  to say.
- **Layers.** `layerSpecs` in `cgv-core` folds any number of layers into one
  display spec that draws the same picture. The resolver and the validator go on
  with an ordinary spec, and saving edits is the same operation. The result can
  hold a setting that no layer has: under a class with several parents, the
  winning style is written on the class itself. A layer turns an earlier rule
  off by having it with `enabled: false`, takes one out by its id in
  `withoutRules`, and moves rules with a list of ids in `ruleOrder`. These two
  are no part of a spec. An edit holds only the rules that were changed, so
  saving it leaves the others as someone else may have saved them since.
- **Opening.** `openTheme` checks a theme against an ontology and sets parts
  aside.
- **Store.** The `ThemeStore` interface, and `browserThemes`, which keeps themes
  in the browser by the id of the ontology.
- **Managing.** `useThemes` in `@cgv/react`, and a card on the demo page: save, copy,
  rename, describe, set as default, export, import, delete. Switching is one
  step of undo.
- **The ontology's name.** Themes are kept by `ontologyRef.ontology_id`, which a
  host sets. The ready server for ArangoDB takes the ontology's own IRI, without
  a final `#` or `/`, and its `owl:versionInfo` or `owl:versionIRI`, from the
  Turtle file it is given. An ontology inferred from a database goes by the name
  of the database, since the tool names all of them alike. A fabric's catalog
  names no ontology, so two fabrics share themes unless the host tells them
  apart.

- **The ontology's layer.** `useThemes` puts what the ontology carries
  (`CGV-FR-15`) under the theme.

Still open: a store on a server, and writing a theme's rules as RDF. On the demo
page the choice of light or dark wins over the color set that a theme names.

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

- Writing ontology or instance data back. CGV is read-only. It saves themes in
  their own store (`CGV-FR-16`).
- Importing the themes, saved queries or canvas actions of the Arango Platform's
  visualizer. Its themes are keyed on collections, the physical schema, and its
  queries are AQL. Neither has a dependable translation to ontology classes and
  SPARQL. Phase 6 gives the same abilities on the ontology instead.
- Inferring facts with rules. A rule changes appearance (`CGV-FR-15`).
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
│  Phase 6: themes, saved SPARQL queries, actions and rules by class         │
│  A control-plane-graph 0.1.0 GraphView still mounts                        │
└────────────────────────────────────────────────────────────────────────────┘
```
