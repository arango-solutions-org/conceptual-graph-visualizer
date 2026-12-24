"""The graph endpoints: the sources of a `ConceptualBackend`, their ontology, loading and expanding.

They only read. What a caller may see is the host's to decide: it gives a dependency that returns
the backend for a request, and a caller reaches only the sources that this backend lists.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse

from cgv_backend.errors import BackendError
from cgv_backend.protocol import (
    ConceptualBackend,
    ExpandRequest,
    GraphView,
    LoadRequest,
    SourceRef,
)

_log = logging.getLogger(__name__)

MAX_SAFE_INTEGER = 2**53 - 1

# The rest are requests that cannot be answered as they are: 400.
STATUS = {
    "UNKNOWN_SOURCE": 404,
    "NODE_NOT_FOUND": 404,
    "RATE_LIMITED": 429,
    "SCHEMA_PENDING": 503,
    "TIMEOUT": 504,
    # The caller did nothing wrong: what is behind this service did not do its part.
    "ANALYZER_NOT_INSTALLED": 502,
    "BAD_ONTOLOGY": 502,
    "NO_ONTOLOGY": 502,
    "SESSION_EXPIRED": 502,
    "SIGN_IN_REFUSED": 502,
    "SOURCE_FAILED": 502,
    "SOURCE_REFUSED": 502,
    "SOURCE_UNREACHABLE": 502,
    "SOURCE_UNREADABLE": 502,
}


async def _refused(request: Request, error: Exception) -> JSONResponse:
    assert isinstance(error, BackendError)
    if error.detail is not None:
        _log.warning("%s: %s: %s", request.url.path, error.code, error.detail)
    return JSONResponse(
        {"code": error.code, "message": error.message}, status_code=STATUS.get(error.code, 400)
    )


def _source(backend: ConceptualBackend, source_id: str) -> SourceRef:
    found = [ref for ref in backend.list_sources() if ref.source_id == source_id]
    if len(found) != 1:
        # Several differ in their tenant, which a caller must not be the one to choose.
        raise BackendError("UNKNOWN_SOURCE", f"There is no source {source_id}.")
    return found[0]


def _exact(value: Any) -> Any:
    """Integers that a browser would round go as text. An id minted from either is the same, and
    a backend finds a key given as text."""
    if isinstance(value, dict):
        return {key: _exact(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_exact(item) for item in value]
    if isinstance(value, int) and abs(value) > MAX_SAFE_INTEGER:
        return str(value)
    return value


def _shown(view: GraphView) -> JSONResponse:
    # Some backends say more than a GraphView holds, such as a report. A null attribute stays.
    out = view.model_dump(mode="json", by_alias=True, exclude_unset=True)
    out = {"nodes": [], "edges": [], **out}
    if view.meta is not None:
        out["meta"] = {"abstractionLevel": view.meta.abstraction_level, **out["meta"]}
    return JSONResponse(_exact(out))


def add_graph_api(app: FastAPI, backend_for: Callable[..., ConceptualBackend]) -> None:
    """Serves what `backend_for` returns. It is a FastAPI dependency, so it can read the request."""
    router = APIRouter(prefix="/api/v1/sources")
    given = Depends(backend_for)

    # Plain functions, since a backend may wait: FastAPI runs them on threads of their own.
    @router.get("")
    def list_sources(backend: ConceptualBackend = given) -> list[dict[str, Any]]:
        return [ref.model_dump(by_alias=True, exclude_none=True) for ref in backend.list_sources()]

    @router.get("/{source_id}/ontology")
    def get_ontology(source_id: str, backend: ConceptualBackend = given) -> dict[str, Any]:
        ontology = backend.get_ontology(_source(backend, source_id))
        return ontology.model_dump(by_alias=True, exclude_none=True)

    @router.post("/{source_id}/load", response_model=GraphView)
    def load(source_id: str, body: LoadRequest, backend: ConceptualBackend = given) -> JSONResponse:
        return _shown(backend.load_subgraph(_source(backend, source_id), body))

    @router.post("/{source_id}/expand", response_model=GraphView)
    def expand(
        source_id: str, body: ExpandRequest, backend: ConceptualBackend = given
    ) -> JSONResponse:
        return _shown(backend.expand_nodes(_source(backend, source_id), body))

    app.include_router(router)
    app.add_exception_handler(BackendError, _refused)
