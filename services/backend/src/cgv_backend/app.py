"""FastAPI application for the Conceptual Graph Visualizer backend.

Supports `ROOT_PATH` for mounting behind a reverse proxy, and exposes:
- `GET /health`
- `GET /api/v1/spec/schema`
- `POST /api/v1/spec/validate`
"""

from __future__ import annotations

import os
from typing import Any

from fastapi import FastAPI
from pydantic import BaseModel

from cgv_backend.protocol import PERFORMANCE_BUDGETS, OntologyModel, ValidationResult
from cgv_backend.validator import load_spec_schema, validate_spec


class ValidateSpecRequest(BaseModel):
    spec: Any
    ontology: OntologyModel | None = None


def create_app() -> FastAPI:
    root_path = os.environ.get("ROOT_PATH", "")
    app = FastAPI(
        title="Conceptual Graph Visualizer API",
        version="0.1.0",
        root_path=root_path,
    )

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
        return validate_spec(body.spec, body.ontology)

    return app


app = create_app()
