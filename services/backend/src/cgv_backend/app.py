"""FastAPI application for the Conceptual Graph Visualizer backend.

Supports `ROOT_PATH` for mounting behind a reverse proxy, and exposes:
- `GET /health`
- `GET /api/v1/spec/schema`
- `POST /api/v1/spec/validate`

With a backend also, see `graph_api`:
- `GET /api/v1/sources`
- `GET /api/v1/sources/{sourceId}/ontology`
- `POST /api/v1/sources/{sourceId}/load`
- `POST /api/v1/sources/{sourceId}/expand`
- `POST /api/v1/sources/{sourceId}/query`
- `POST /api/v1/sources/{sourceId}/translate`
- `POST /api/v1/templates/read`
- `POST /api/v1/templates/write`
"""

from __future__ import annotations

import os
from collections.abc import Callable
from typing import Any

from fastapi import FastAPI
from pydantic import BaseModel

from cgv_backend.errors import BackendError
from cgv_backend.graph_api import add_graph_api
from cgv_backend.protocol import (
    PERFORMANCE_BUDGETS,
    ConceptualBackend,
    OntologyModel,
    RefusalInfo,
    ValidationResult,
)
from cgv_backend.refusals import INVALID, add_refusals
from cgv_backend.validator import load_spec_schema, validate_spec


class ValidateSpecRequest(BaseModel):
    spec: Any
    ontology: OntologyModel | None = None

    model_config = {"extra": "forbid"}


def create_app(backend_for: Callable[..., ConceptualBackend] | None = None) -> FastAPI:
    """`backend_for` is a FastAPI dependency that returns the backend for a request."""
    root_path = os.environ.get("ROOT_PATH", "")
    app = FastAPI(
        title="Conceptual Graph Visualizer API",
        version="0.1.0",
        root_path=root_path,
        responses={"default": {"model": RefusalInfo, "description": "What went wrong"}},
    )
    add_refusals(app)

    @app.get("/health")
    def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "service": "cgv-backend",
            "version": "0.1.0",
            "budgets": PERFORMANCE_BUDGETS,
        }

    @app.get("/api/v1/spec/schema")
    def get_spec_schema() -> dict[str, Any]:
        return load_spec_schema()

    @app.post("/api/v1/spec/validate", response_model=ValidationResult)
    def post_validate_spec(body: ValidateSpecRequest) -> ValidationResult:
        try:
            return validate_spec(body.spec, body.ontology)
        except ValueError as error:
            raise BackendError(
                INVALID,
                "The spec or the ontology cannot be read. It is nested too deep, a number in it is "
                "too large, or a text in it is not Unicode.",
                detail=str(error),
            ) from error

    if backend_for is not None:
        add_graph_api(app, backend_for)

    return app


app = create_app()
