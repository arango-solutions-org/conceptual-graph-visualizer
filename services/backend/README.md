# cgv-backend

The source-neutral FastAPI backend. Its spec validator ([validator.py](src/cgv_backend/validator.py))
and conceptual identity rules ([identity.py](src/cgv_backend/identity.py)) are typed calls into
the [Rust contract core](../../crates/README.md), through the Python extension `cgv_core_rs`
built from [crates/cgv-py](../../crates/cgv-py). The browser package `@cgv/core` calls the
same core, so both give the same verdicts and mint the same ids.

[projector.py](src/cgv_backend/projector.py) turns a SPARQL result into a graph, also in the core.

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
- No HTTP endpoint of this package serves a backend yet.

## Setting up

```sh
uv sync --extra dev
```

This builds the extension from source, so it needs `cargo`; the compiler version comes from
[rust-toolchain.toml](../../rust-toolchain.toml). After a change to the Rust sources,
`uv sync` rebuilds it.

## Checking

```sh
uv run ruff check src tests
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
