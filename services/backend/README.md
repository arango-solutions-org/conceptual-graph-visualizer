# cgv-backend

The source-neutral FastAPI backend. Its spec validator ([validator.py](src/cgv_backend/validator.py))
and conceptual identity rules ([identity.py](src/cgv_backend/identity.py)) are typed calls into
the [Rust contract core](../../crates/README.md), through the Python extension `cgv_core_rs`
built from [crates/cgv-py](../../crates/cgv-py). The browser package `@cgv/core` calls the
same core, so both give the same verdicts and mint the same ids.

[projector.py](src/cgv_backend/projector.py) turns a SPARQL result, or the answer of a data fabric, into a graph, also in the core.

## A graph from ArangoDB

`ArangoSparqlBackend` asks a running
[arango-sparql-py](https://github.com/arango-solutions-org/arango-sparql-py) service in SPARQL.
Install the `arangodb` extra.

```python
import httpx
from cgv_backend.adapters.arangodb import ArangoSource, ArangoSparqlBackend, SparqlService
from cgv_backend.protocol import LoadRequest, OntologyRef, SourceRef

client = httpx.Client(base_url="http://localhost:8000")
login = {"url": "http://localhost:8529", "database": "bank", "username": "root", "password": password}
client.headers["X-Arango-Session"] = client.post("/connect", json=login).json()["token"]

bank = SourceRef(
    backendKind="arangodb",
    sourceId="bank",
    displayName="Bank",
    ontologyRef=OntologyRef(system="external", ontology_id="bank", version="1"),
)
backend = ArangoSparqlBackend([ArangoSource(bank, SparqlService(client, turtle=turtle))])
view = backend.load_subgraph(bank, LoadRequest(limit=200))
```

- `turtle` is the ontology with its physical mapping. Without it, the service has to find one
  itself, which needs its schema analyzer. That one has no `owl:hasKey`, so its nodes are
  ephemeral and cannot be expanded.
- `expand_nodes` finds a node by its `locator`, so pass each seed's locator in `seeds`.
- A view that stops at its limit says so in `meta.truncated`, without a total.
- Failures are `BackendError`s. Show `message` to a reader; `detail` can name collections.
- The time limit covers the whole request. One request makes at most 50 of the 100 calls a minute
  that the service allows by default; what is left out then counts as truncated.
- What the source cannot be asked about, such as a class without a collection or a relationship
  that is not stored as edges, is listed in `report.unavailable`, and `meta.partial` is true.
- The tenant is `SourceRef.tenantId`. It goes into the ids and to the service.
- A datatype property below `rdfs:label` (`rdfs:subPropertyOf`) is what a node is called.
  One without a domain is for every class. Without any, a node is called by its key.

## Over HTTP

`create_app(backend_for=...)` serves a backend. `backend_for` is a FastAPI dependency that returns
the backend for a request, so it is where a host checks who is asking.

| Endpoint | Answer |
|---|---|
| `GET /api/v1/sources` | The sources that the backend lists |
| `GET /api/v1/sources/{sourceId}/ontology` | `OntologyModel` |
| `POST /api/v1/sources/{sourceId}/load` | `GraphView`, from a `LoadRequest` |
| `POST /api/v1/sources/{sourceId}/expand` | `GraphView`, from an `ExpandRequest` |

Numbers beyond 2^53 come as text: all integers, and any key. A key can be sent back as it came.
An error is `{"code", "message"}`. `graphService` in `@cgv/core` calls these.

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

## The demo

```sh
uv run --extra dev python demo/run.py
```

This needs Docker, `cargo`, and `npm ci` done at the repository's root. It starts a throwaway ArangoDB with
a made-up bank, the services, and the page at http://localhost:5190/arena.html. The page
opens on the classes; showing the instances of one puts them in its place. Ctrl+C stops everything
and removes the database.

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

## Values cross as JSON

Inputs to the core must be JSON values. A `NaN` or an infinity arrives as `null`, as it does
from a browser; anything else that is not JSON raises `TypeError`.
