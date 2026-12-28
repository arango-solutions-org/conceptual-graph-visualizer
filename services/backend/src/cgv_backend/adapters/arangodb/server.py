"""The API over one ArangoDB database, set up from the environment, for use on one's own machine:

    uvicorn cgv_backend.adapters.arangodb.server:from_environment --factory

Everyone who can reach it reads the database as the user below, so it answers only requests that
name this machine. To serve others, make an app with `create_app(backend_for=...)` that checks who
is asking.

    ARANGO_URL, ARANGO_DB, ARANGO_USER, ARANGO_PASSWORD   the database
    CGV_SPARQL_URL       the arango-sparql-py service. Default http://127.0.0.1:8000
    CGV_ONTOLOGY         a Turtle file with the ontology and its mapping. Without it the service
                         finds one itself, without keys, so its nodes cannot be expanded
    CGV_SPARQL_REQUESTS  the most requests that one call may make of that service. Default 50. The
                         service has its own limit, 100 a minute by default, so raise that too
    CGV_CITE_AQL         1 to show the AQL behind each node and edge too, and not only the SPARQL. It
                         tells what the collections and stored fields are called
    CGV_SOURCE_LABEL     what to call the source. Default the database's name
    CGV_ALLOWED_HOSTS    host names to answer to, with commas. Default localhost,127.0.0.1
"""

from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI
from starlette.middleware.trustedhost import TrustedHostMiddleware

from cgv_backend.adapters.arangodb.backend import REQUESTS, ArangoSource, ArangoSparqlBackend
from cgv_backend.adapters.arangodb.service import SparqlService
from cgv_backend.adapters.arangodb.session import connect
from cgv_backend.adapters.arangodb.turtle import declared_ref
from cgv_backend.app import create_app
from cgv_backend.protocol import OntologyRef, SourceRef


def from_environment() -> FastAPI:
    given = os.environ.get
    missing = [name for name in ("ARANGO_URL", "ARANGO_DB") if not given(name)]
    if missing:
        raise SystemExit(f"Set {' and '.join(missing)}.")
    requests = (given("CGV_SPARQL_REQUESTS") or str(REQUESTS)).strip()
    if not requests.isdecimal() or int(requests) < 1:
        raise SystemExit("CGV_SPARQL_REQUESTS is a number of requests, from 1.")
    cite_aql = (given("CGV_CITE_AQL") or "0").strip()
    if cite_aql not in ("0", "1"):
        raise SystemExit("CGV_CITE_AQL is 1 or 0.")
    database = os.environ["ARANGO_DB"]
    file = given("CGV_ONTOLOGY")
    client = connect(
        given("CGV_SPARQL_URL") or "http://127.0.0.1:8000",
        url=os.environ["ARANGO_URL"],
        database=database,
        user=given("ARANGO_USER") or "root",
        password=given("ARANGO_PASSWORD") or "",
    )
    turtle = Path(file).read_text(encoding="utf-8") if file else None
    named = OntologyRef(
        system="external" if file else "asa", ontology_id=database, version="working"
    )
    ref = SourceRef(
        backendKind="arangodb",
        sourceId=database,
        displayName=given("CGV_SOURCE_LABEL") or database,
        ontologyRef=declared_ref(turtle, named) if turtle else named,
    )
    service = SparqlService(client, turtle=turtle)
    source = ArangoSource(ref, service, requests=int(requests), cite_aql=cite_aql == "1")
    backend = ArangoSparqlBackend([source])
    app = create_app(backend_for=lambda: backend)
    hosts = (given("CGV_ALLOWED_HOSTS") or "localhost,127.0.0.1").split(",")
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=[h.strip() for h in hosts])
    return app
