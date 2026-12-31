# cgv-backend

The source-neutral FastAPI backend. Its spec validator ([validator.py](src/cgv_backend/validator.py))
and conceptual identity rules ([identity.py](src/cgv_backend/identity.py)) are typed calls into
the [Rust contract core](../../crates/README.md), through the Python extension `cgv_core_rs`
built from [crates/cgv-py](../../crates/cgv-py). The browser package `@cgv/core` calls the
same core, so both give the same verdicts and mint the same ids.

[projector.py](src/cgv_backend/projector.py) turns a SPARQL result, or the answer of a data fabric,
into a graph, also in the core.

## A graph from ArangoDB

`ArangoSparqlBackend` asks a running
[arango-sparql-py](https://github.com/arango-solutions-org/arango-sparql-py) service in SPARQL.
Install the `arangodb` extra.

```python
from cgv_backend.adapters.arangodb import ArangoSource, ArangoSparqlBackend, SparqlService, connect
from cgv_backend.protocol import LoadRequest, OntologyRef, SourceRef

client = connect(
    "http://localhost:8000", url="http://localhost:8529", database="bank", user="root", password=password
)

bank = SourceRef(
    backendKind="arangodb",
    sourceId="bank",
    displayName="Bank",
    ontologyRef=OntologyRef(system="external", ontology_id="bank", version="1"),
)
backend = ArangoSparqlBackend([ArangoSource(bank, SparqlService(client, turtle=turtle))])
view = backend.load_subgraph(bank, LoadRequest(limit=200))
```

- `connect` gives an `httpx.Client` that signs in, and again when its session has ended.
- `turtle` is the ontology with its physical mapping. Without it, the service has to find one
  itself, which needs its schema analyzer. That one has no `owl:hasKey`, so its nodes are
  ephemeral and cannot be expanded.
- `expand_nodes` finds a node by its `locator`, so pass each seed's locator in `seeds`.
- A view that stops at its limit says so in `meta.truncated`, without a total.
- Failures are `BackendError`s. Show `message` to a reader; `detail` can name collections.
- The time limit covers the whole request.
- One request makes at most 50 calls to the service, each with up to 30 queries. A graph with
  hundreds of classes, or a high limit, can need more. `meta.truncated` then gives "request limit"
  as its reason, and `report.unasked` lists the classes, relationships and properties that were left
  out, wholly or in part. Name some classes in `classIris`, or raise
  `ArangoSource(..., requests=...)`. The service allows 100 calls a minute by default
  (`COMPUTE_RATE_LIMIT_PER_MINUTE`), for all requests of one session together. Raise that with it: a
  request that the service refuses shows nothing.
- One query gives at most 10,000 rows. If the relationships of what is shown, or a property with
  several values, have more, the rest is left out and the reason is "row limit". A higher `limit`
  does not bring it. Load fewer nodes, or expand one.
- What the source cannot be asked about, such as a class without a collection or a relationship
  that is not stored as edges, is listed in `report.unavailable`, and `meta.partial` is true.
- The view's `citations` have the SPARQL that found what is shown, and the `provenance.cites` of a
  node or edge the places there of its own. For a node, `provenance.gave` has the properties and relationships
  that each of those gave it. Each query starts with a comment that says what it does, and its variables are
  named after classes and properties, so the text differs from the one that was sent. `ArangoSource(..., cite_aql=True)` adds the AQL that the
  database ran for it. The AQL names stored fields and collections, so it is off unless you say so. It
  is that of a whole request, which can hold several queries, and the values it was given are not
  in it.
- The tenant is `SourceRef.tenantId`. It goes into the ids and to the service.
- A datatype property below `rdfs:label` (`rdfs:subPropertyOf`) is what a node is called.
  One without a domain is for every class. Without any, a node is called by its key.

### How the ontology says things look

The Turtle can say how classes and relationships look, and carry rules on them. A theme lies on top of
it. The names are those of a display spec ([schema](../../packages/core/schema/spec-1.0.schema.json)),
in one namespace:

```turtle
@prefix cgv: <https://arango.ai/ns/conceptual-graph-visualizer#> .

:Bank cgv:shape "square" ; cgv:icon "bank" .
:transfersTo cgv:lineStyle "dashed" .
:Account cgv:hoverInfoAttributes ( :accountId :riskScore ) ; cgv:rule :highRisk .

:highRisk a cgv:Rule ; rdfs:label "High risk" ; cgv:priority 20 ;
    cgv:when [ cgv:property :riskScore ; cgv:op ">=" ; cgv:value 0.8 ] ;
    cgv:apply [ cgv:color "semantic.bad" ; cgv:size 18 ] .
```

- `cgv:rule` attaches a rule to one class, with its subclasses, or to one relationship. A rule has an
  IRI, which is its id: a theme changes the rule by that.
- What a spec has as a list is an RDF list, also with one item. A property is given by its IRI.
- [styles.py](src/cgv_backend/styles.py) puts this into `styles` of the `OntologyModel` as it is written.
  The core checks it. A setting or a rule that cannot be used is left out, with the reason in
  `setAside` of `ontologyLook`, and the rest is used.
- For an ontology from elsewhere, `read_styles` takes an `rdflib` graph. The catalog of a data fabric
  carries no styles.

### What the ontology lets a reader ask

The Turtle can carry queries, and say in which menus they are. Each is a template of
[ontology-query-templates](https://github.com/arango-solutions-org/ontology-query-templates):

```turtle
@prefix tq: <https://arango.ai/ns/ontology-query-templates#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .

:Account tq:template :senders .

:senders a tq:QueryTemplate ; rdfs:label "Senders" ;
    sh:parameter [ sh:path :account ; sh:class :Account ] ;
    sh:select """PREFIX : <https://example.org/bank#>
SELECT ?from WHERE { ?from a :Account ; :transfersTo $account . $account a :Account }""" .
```

An input for a value whose `sh:path` is a property of the ontology, such as `[ sh:path :riskScore ; sh:datatype
xsd:decimal ]`, takes the value that the node has there. It is not asked for. If the node's risk score is not
loaded, or it has none, the menu shows the query switched off, with the reason.

A query on a relationship is in the menu of its edges. Its inputs for the nodes at the two ends have the paths
`cgv:sourceNode` and `cgv:targetNode`. One on `cgv:Canvas`, or on the ontology itself, is in the menu of the empty
canvas:

```turtle
@prefix cgv: <https://arango.ai/ns/conceptual-graph-visualizer#> .

:transfersTo tq:template :passedThrough .
cgv:Canvas tq:template :riskyAccounts .

:passedThrough a tq:QueryTemplate ; rdfs:label "Passed through" ;
    sh:parameter [ sh:path cgv:sourceNode ; sh:class :Account ] , [ sh:path cgv:targetNode ; sh:class :Account ] ;
    sh:select """PREFIX : <https://example.org/bank#>
SELECT ?through WHERE { $sourceNode :transfersTo ?through . ?through :transfersTo $targetNode }""" .
```

They are the `queries` of the `OntologyModel`, each with its `iri` and as a `turtle` of its own.
`POST /api/v1/templates/read` says what each holds, or why it cannot be used. A template needs an IRI. For an
ontology from elsewhere, `carried_templates` takes an `rdflib` graph. The catalog of a data fabric
carries none.

## A graph from a data fabric

`CdfFederationAdapter` asks a running contextual data fabric, which joins several sources and decides
what the caller may see. Install the `fabric` extra.

```python
import httpx
from cgv_backend.adapters.fabric import CdfFederationAdapter, FabricService, FabricSource
from cgv_backend.protocol import LoadRequest, OntologyRef, SourceRef

client = httpx.Client(base_url="http://localhost:8000", headers={"Authorization": f"Bearer {token}"})
crm = SourceRef(
    backendKind="cdf",
    sourceId="crm",
    displayName="Customers",
    ontologyRef=OntologyRef(system="cdf", ontology_id="crm", version="1"),
)
backend = CdfFederationAdapter([FabricSource(crm, FabricService(client))])
view = backend.load_subgraph(crm, LoadRequest(limit=200))
view = backend.execute_query(crm, "sparql", "SELECT ...", {})
view = backend.ask_question(crm, "Which accounts have documents?")
```

- The client carries the caller's token, and what is read from the catalog is kept. So make a
  backend per caller, not one for all.
- The ontology is read from the fabric's catalog, which does not say what an entity is called.
  Pass an `OntologyModel` as `ontology` to add `labelProperty`, and keys that the catalog lacks.
- A class without a key can be drawn, but not expanded.
- Classes under one parent in the catalog keep ids of their own. If two sources number the same
  things alike, say so with subclass edges in `ontology`: then they are one node.
- The fabric has a time limit of its own. For a request that may take longer than 30 seconds it is
  told until when it may work: the time limit of the request, less a little for the answer to
  arrive. That is a time of day, so the `Date` of its answers is read to allow for a clock that
  differs. If it refuses the time, it is asked again without, and its own limit holds for the next
  ten minutes.
- Of a question in words, `report.unmatched` lists the words that the query does not use. If it is
  empty, the query can still say something else: `translate_question` gives it to look at.
- A question that selects only names is asked with the keys that it lacks. One that cannot be drawn
  is not asked, and `meta.refusal` says why. It takes no parameters.
- One request asks the fabric at most 50 questions, four at a time: one for each class, and one for
  each relationship between two. Up to half are kept for the relationships, so of a fabric with many
  linked classes about 25 are shown. `meta.truncated` then gives "question limit" as its reason, and
  `report.unasked` lists the classes and relationships that were left out, wholly or in part. Name
  some classes in `classIris`, or raise `FabricSource(..., questions=...)`, and `timeoutMs` with it
  if the fabric is slow: a request that runs out of time shows nothing.
- One question about a relationship gives at most 10,000 rows, and an expansion or the answer to a
  query is drawn from at most 40,000. What is past that is left out and the reason is "row limit". A
  higher `limit` does not bring it. Load fewer nodes, expand one, or ask a narrower query.
- A source that fails is named in `meta.failedSources`, and the others are drawn. What the fabric
  refuses is listed in `report.unavailable`.
- What each source ran is in the view's `citations`, as the fabric gives it, so with table and
  collection names. The `provenance.cites` of a node or edge are the places there of its own.
- Where the catalog gives no datatype, the fabric cannot sort. Which instances a limit then keeps
  is up to the source.

## Over HTTP

`create_app(backend_for=...)` serves a backend. `backend_for` is a FastAPI dependency that returns
the backend for a request, so it is where a host checks who is asking.

| Endpoint | Answer |
|---|---|
| `GET /health` | The version, and in `budgets` the limits on size and time that the service keeps, with the two sizes that the canvas is built for |
| `GET /api/v1/spec/schema` | The JSON Schema of a `DisplaySpec` |
| `POST /api/v1/spec/validate` | `ValidationResult`, from `{"spec", "ontology"}`; the ontology is optional |
| `GET /api/v1/sources` | The sources that the backend lists |
| `GET /api/v1/sources/{sourceId}/ontology` | `OntologyModel` |
| `POST /api/v1/sources/{sourceId}/load` | `GraphView`, from a `LoadRequest` |
| `POST /api/v1/sources/{sourceId}/expand` | `GraphView`, from an `ExpandRequest` |
| `POST /api/v1/sources/{sourceId}/query` | `GraphView`, from a `QueryRequest`: `language`, `limit`, and a `query`, or the `template` of a saved one with its `inputs` and `nodes` |
| `POST /api/v1/sources/{sourceId}/translate` | The query that a `question` in words comes to. It is not run, and `unmatched` has the words that it does not use |
| `POST /api/v1/templates/write` | A saved query as a template in Turtle, from its `iri`, `label`, `description`, `sparql`, `inputs`, `examples` and `offeredOn` |
| `POST /api/v1/templates/read` | What each of up to 100 `templates` holds |

The first three are there without a `backend_for` too. Set `ROOT_PATH` when the service is behind a
proxy that serves it under a path.

`/query` takes any query that a caller writes. The two adapters here send it to services that read
SPARQL queries and no updates. With a backend of your own, give it a login that can only read. A
query that is wrong is `BAD_QUERY`, with what to change. `/translate` needs a backend that has
`translate_question`, as the fabric's has. Each source says how it is asked in `queryLanguages` and
`takesQuestions`.

A saved query is one template of
[ontology-query-templates](https://github.com/arango-solutions-org/ontology-query-templates). That
library checks it, and writes the values of its inputs into it. The service keeps none: the caller
has the Turtle and sends it back to run it. If the library refuses a query, `problem` says why. One
without inputs then still runs, as it is written. One with inputs does not (`BAD_INPUT`). To change
a saved query, send its `turtle` to `/write` too: what else that holds, such as `tq:returns`, is kept.

An input with a `classIri` takes an instance: its IRI in `inputs`, or in `nodes` the `locator` of a node
of the graph. The node is then found by its keys, and the query also selects the keys of what it is
about, so that its answer can be drawn around the node. An empty `nodes` adds the keys too, for an action
that starts from nothing. How is for the backend to say: one that implements `NodeBackend` takes nodes. A reading gives an input `noNode` if the query uses it where no
node can go, such as in a branch of a `UNION`. A query that is
`offeredOn` some classes is an action on their instances, and on relationships one on their edges. In the
Turtle that is `tq:template` on each. An input for a class that is called `$sourceNode` or `$targetNode` takes
that end of an edge, and a reading says so in `end`. An input for a value can have a `property`, which is its
`sh:path` and ends in the name of the input. What is selected can then fill it.

ArangoDB's service reads at most 10,000 rows for a graph. For a query with a LIMIT, the rows that
this leaves out are asked for again by one of their values.

Numbers beyond 2^53 come as text: all integers, and any key. A key can be sent back as it came.
`graphService` in `@cgv/core` calls these.

An error is `{"code", "message"}`. The message is for the reader.

- `INVALID_REQUEST` is a request that does not fit the endpoint, and its message names the field. A
  field that the endpoint does not know is refused too, so a misspelled filter does not answer with
  everything. What is inside a `locator` or an `ontology` may say more than is read here.
- `TOO_LARGE` is a body over 15 MB, `max_payload_bytes` in `/health`. This limit holds for routes
  that a host adds to the app as well.
- An `HTTPException` that `backend_for` raises keeps its status and headers. Its `detail` is the
  message, or `{"code", "message"}` to give a code of your own.
- `FAILED` is a fault of the service itself. The log says more.

There is one exception: a ready server, as below, that is called by a host name it does not answer
to says so in plain text.

For one database on your own machine there is a ready server. It has no sign-in, so it answers
only requests that name this machine; its variables are listed in
[server.py](src/cgv_backend/adapters/arangodb/server.py).

```sh
export ARANGO_URL=http://localhost:8529 ARANGO_DB=bank ARANGO_USER=root ARANGO_PASSWORD=...
export CGV_SPARQL_URL=http://127.0.0.1:8000 CGV_ONTOLOGY=bank.ttl
uv run --extra arangodb uvicorn cgv_backend.adapters.arangodb.server:from_environment --factory --port 8001
# From the repository's root, the page over it:
CGV_API_URL=http://127.0.0.1:8001 npm run harness --workspace @cgv/react
```

The same for a data fabric, with its variables in
[server.py](src/cgv_backend/adapters/fabric/server.py):

```sh
CGV_FABRIC_URL=http://localhost:8000 uv run --extra fabric uvicorn cgv_backend.adapters.fabric.server:from_environment --factory --port 8001
```

## The demo

```sh
uv run --extra dev python demo/run.py
```

This needs Docker, `cargo`, and `npm ci` done at the repository's root. It starts a throwaway ArangoDB with
a made-up bank, the services, and the page at http://localhost:5190/arena.html. The page
opens on the classes; showing the instances of one puts them in its place. Ask opens a box for a
query in SPARQL, and its answer takes the place of the graph. Queries can be saved there. `CGV_DEMO_PORT` gives the page another
port. Ctrl+C stops everything and removes the database.

## Setting up

```sh
uv sync --extra dev
```

This builds the extension from source, so it needs `cargo`; the compiler version comes from
[rust-toolchain.toml](../../rust-toolchain.toml). After a change to the Rust sources,
`uv sync` rebuilds it.

## Checking

```sh
uv run ruff check src tests demo
uv run mypy src
uv run pytest
```

The tests include the [shared cases](../../crates/cgv-core/tests/vectors) sent through the
backend's own functions.

`tests/test_arangodb_live.py` needs an ArangoDB on this machine that holds nothing you want to
keep. Without `CGV_TEST_ARANGO_URL` it is skipped. CI runs it.

```sh
docker run -d --rm --name cgv-arango -p 127.0.0.1:8530:8529 -e ARANGO_ROOT_PASSWORD=throwaway arangodb:3.12
CGV_TEST_ARANGO_URL=http://127.0.0.1:8530 CGV_TEST_ARANGO_PASSWORD=throwaway uv run pytest
```

`tests/test_fabric.py` runs against a stand-in. `tests/test_fabric_live.py` only reads, and is
skipped without `CGV_TEST_FABRIC_URL` (and `CGV_TEST_FABRIC_TOKEN`, if the fabric needs one).

## Values cross as JSON

Inputs to the core must be JSON values. A `NaN` or an infinity arrives as `null`, as it does
from a browser; anything else that is not JSON raises `TypeError`.
