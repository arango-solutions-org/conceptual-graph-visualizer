"""The API over one data fabric, set up from the environment, for use on one's own machine:

    uvicorn cgv_backend.adapters.fabric.server:from_environment --factory

Everyone who can reach it asks the fabric as the caller below, so it answers only requests that
name this machine. To serve others, make an app with `create_app(backend_for=...)` that checks who
is asking.

    CGV_FABRIC_URL       the fabric's service
    CGV_FABRIC_TOKEN     the bearer token to ask it with, if it needs one. Space or a line break
                         around it, as at the end of a file, is dropped
    CGV_ONTOLOGY         a JSON file with an `OntologyModel`. Without it the ontology is read from
                         the fabric's catalog, where nothing says what an entity is called
    CGV_FABRIC_QUESTIONS the most that one request may ask the fabric. Default 50. A graph with more
                         classes and relationships than that needs more
    CGV_SOURCE_LABEL     what to call the source. Default "Data fabric"
    CGV_ALLOWED_HOSTS    host names to answer to, with commas. Default localhost,127.0.0.1
"""

from __future__ import annotations

import os
from pathlib import Path

import httpx
from fastapi import FastAPI
from starlette.middleware.trustedhost import TrustedHostMiddleware

from cgv_backend.adapters.fabric.backend import QUESTIONS, CdfFederationAdapter, FabricSource
from cgv_backend.adapters.fabric.service import FabricService
from cgv_backend.app import create_app
from cgv_backend.protocol import OntologyModel, OntologyRef, SourceRef


def from_environment() -> FastAPI:
    given = os.environ.get
    url = given("CGV_FABRIC_URL")
    if not url:
        raise SystemExit("Set CGV_FABRIC_URL.")
    questions = (given("CGV_FABRIC_QUESTIONS") or str(QUESTIONS)).strip()
    if not questions.isdecimal() or int(questions) < 1:
        raise SystemExit("CGV_FABRIC_QUESTIONS is a number of questions, from 1.")
    token = (given("CGV_FABRIC_TOKEN") or "").strip()
    client = httpx.Client(
        base_url=url, headers={"Authorization": f"Bearer {token}"} if token else None
    )
    file = given("CGV_ONTOLOGY")
    ontology = (
        OntologyModel.model_validate_json(Path(file).read_text(encoding="utf-8")) if file else None
    )
    ref = SourceRef(
        backendKind="cdf",
        sourceId="fabric",
        displayName=given("CGV_SOURCE_LABEL") or "Data fabric",
        ontologyRef=ontology.ref
        if ontology
        else OntologyRef(system="cdf", ontology_id="catalog", version="working"),
    )
    source = FabricSource(ref, FabricService(client), ontology, int(questions))
    backend = CdfFederationAdapter([source])
    app = create_app(backend_for=lambda: backend)
    hosts = (given("CGV_ALLOWED_HOSTS") or "localhost,127.0.0.1").split(",")
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=[h.strip() for h in hosts])
    return app
