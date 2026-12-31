"""The graph endpoints: the sources of a `ConceptualBackend`, their ontology, loading, expanding and
queries, also saved ones.

They only read: a query that would write is for the source to refuse, and the adapters here ask
services that do. What a caller may see is the host's to decide: it gives a dependency that returns
the backend for a request, and a caller reaches only the sources that this backend lists.
"""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from functools import partial
from typing import Any

from fastapi import APIRouter, Depends, FastAPI
from fastapi.responses import JSONResponse

from cgv_backend.errors import BackendError
from cgv_backend.protocol import (
    ConceptualBackend,
    ExpandRequest,
    GraphView,
    LoadRequest,
    NodeBackend,
    QueryRequest,
    QuestionBackend,
    ReadTemplatesRequest,
    SavedTemplate,
    SourceRef,
    TemplateReading,
    TranslatedQuestion,
    TranslateRequest,
)
from cgv_backend.templates import (
    fill_from_nodes,
    fill_template,
    read_templates,
    shown_query,
    write_template,
)

MAX_SAFE_INTEGER = 2**53 - 1


def _source(backend: ConceptualBackend, source_id: str) -> SourceRef:
    found = [ref for ref in backend.list_sources() if ref.source_id == source_id]
    if len(found) != 1:
        # Several differ in their tenant, which a caller must not be the one to choose.
        raise BackendError("UNKNOWN_SOURCE", f"There is no source {source_id}.")
    return found[0]


def _exact(value: Any) -> Any:
    """Integers that a browser would round go as text."""
    if isinstance(value, dict):
        return {key: _exact(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_exact(item) for item in value]
    if isinstance(value, int) and abs(value) > MAX_SAFE_INTEGER:
        return str(value)
    return value


def _key(value: Any) -> Any:
    """A large float goes as text too, since a browser sends 1e16 back as an integer. The core
    mints the same id from a number and from this text."""
    large = isinstance(value, float) and abs(value) > MAX_SAFE_INTEGER
    return json.dumps(value) if large else value


def _given(value: Any) -> Any:
    """Without the fields that are null. In a node's own data a null says something, and stays."""
    if isinstance(value, dict):
        return {
            name: item if name in ("attributes", "keys") else _given(item)
            for name, item in value.items()
            if item is not None
        }
    return [_given(item) for item in value] if isinstance(value, list) else value


def _shown(view: GraphView) -> JSONResponse:
    # Some backends say more than a GraphView holds, such as a report. That goes as it is.
    out = view.model_dump(mode="json", by_alias=True, exclude_unset=True)
    out["nodes"] = _given(out.get("nodes", []))
    out["edges"] = _given(out.get("edges", []))
    for node in out["nodes"]:
        if "locator" in node:
            keys = node["locator"]["keys"]
            node["locator"]["keys"] = {name: _key(value) for name, value in keys.items()}
    meta = out.pop("meta", None)
    if view.meta is not None:
        out["meta"] = {"abstractionLevel": view.meta.abstraction_level, **_given(meta)}
    return JSONResponse(_exact(out))


def add_graph_api(app: FastAPI, backend_for: Callable[..., ConceptualBackend]) -> None:
    """Serves what `backend_for` returns. It is a FastAPI dependency, so it can read the request."""
    router = APIRouter(prefix="/api/v1/sources")
    given = Depends(backend_for)

    # An id can hold a slash. It arrives decoded, so the path up to the last part is the id.
    # Plain functions, since a backend may wait: FastAPI runs them on threads of their own.
    @router.get("")
    def list_sources(backend: ConceptualBackend = given) -> list[dict[str, Any]]:
        asked = {
            "queryLanguages": backend.supported_query_languages(),
            "takesQuestions": isinstance(backend, QuestionBackend),
        }
        return [
            ref.model_dump(by_alias=True, exclude_none=True) | asked
            for ref in backend.list_sources()
        ]

    @router.get("/{source_id:path}/ontology")
    def get_ontology(source_id: str, backend: ConceptualBackend = given) -> dict[str, Any]:
        ontology = backend.get_ontology(_source(backend, source_id))
        out = ontology.model_dump(by_alias=True, exclude_none=True)
        # A rule compares with the values of a view, which are sent in this way.
        return out | ({"styles": _exact(ontology.styles)} if ontology.styles else {})

    @router.post("/{source_id:path}/load", response_model=GraphView)
    def load(source_id: str, body: LoadRequest, backend: ConceptualBackend = given) -> JSONResponse:
        return _shown(backend.load_subgraph(_source(backend, source_id), body))

    @router.post("/{source_id:path}/expand", response_model=GraphView)
    def expand(
        source_id: str, body: ExpandRequest, backend: ConceptualBackend = given
    ) -> JSONResponse:
        return _shown(backend.expand_nodes(_source(backend, source_id), body))

    @router.post("/{source_id:path}/query", response_model=GraphView)
    def query(
        source_id: str, body: QueryRequest, backend: ConceptualBackend = given
    ) -> JSONResponse:
        source = _source(backend, source_id)
        if body.language not in backend.supported_query_languages():
            raise BackendError(
                "UNSUPPORTED_LANGUAGE", f"This source is not asked in {body.language}."
            )
        timeout_ms = body.timeout_ms
        if body.template is None:
            text = body.query or ""
        elif body.language != "sparql":
            raise BackendError("UNSUPPORTED_LANGUAGE", "A saved query is in SPARQL.")
        elif body.nodes is not None and isinstance(backend, NodeBackend):
            started = time.monotonic()
            find = partial(backend.node_pattern, source, timeout_ms=timeout_ms)
            text, nodes = fill_from_nodes(body.template, body.inputs, body.nodes, find)
            text = backend.with_keys(source, text, nodes)
            # Finding a node can mean to read the ontology first.
            timeout_ms = max(timeout_ms - int((time.monotonic() - started) * 1000), 1)
        elif not body.nodes:
            text = fill_template(body.template, body.inputs)
        else:
            raise BackendError("NO_NODES", "The queries of this source do not start from a node.")
        limits = {"limit": body.limit, "timeout_ms": timeout_ms}
        view = backend.execute_query(source, body.language, text, {}, **limits)
        if body.template is not None and (cited := getattr(view, "citations", None)):
            about = shown_query(body.template, text, list(body.nodes or {}))
            cited = [
                each | {"sparql": about} if each.get("sparql") == text else each for each in cited
            ]
            view = view.model_copy(update={"citations": cited})
        return _shown(view)

    @router.post("/{source_id:path}/translate")
    def translate(
        source_id: str, body: TranslateRequest, backend: ConceptualBackend = given
    ) -> TranslatedQuestion:
        source = _source(backend, source_id)
        if not isinstance(backend, QuestionBackend):
            raise BackendError("NO_QUESTIONS", "This source takes no questions in words.")
        return backend.translate_question(source, body.question, timeout_ms=body.timeout_ms)

    app.include_router(router)

    # For whoever reaches the sources, and no one else: `given` is where a host turns others away.
    saved = APIRouter(prefix="/api/v1/templates", dependencies=[given])

    @saved.post("/read", response_model_exclude_none=True)
    def read(body: ReadTemplatesRequest) -> list[TemplateReading]:
        return read_templates(body.templates)

    @saved.post("/write", response_model_exclude_none=True)
    def write(body: SavedTemplate) -> TemplateReading:
        return write_template(body)

    app.include_router(saved)
