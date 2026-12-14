"""DisplaySpec v1.0 contract validator.

The rules live in the Rust contract core, so the browser, the backend and the command-line
tool give the same verdict and the same diagnostics. The JSON Schema
(`packages/core/schema/spec-1.0.schema.json`) is compiled into the core. These are the typed calls.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Any

from cgv_backend._core import call
from cgv_backend.protocol import OntologyModel, ValidationResult


@lru_cache(maxsize=1)
def load_spec_schema() -> dict[str, Any]:
    """The JSON Schema the core validates against."""
    schema: dict[str, Any] = call("specSchema", {})
    return schema


def validate_spec(
    raw_spec: Any,
    ontology: OntologyModel | None = None,
) -> ValidationResult:
    """Validates a conceptual DisplaySpec v1.0 against the JSON Schema and semantic checks.

    Diagnostics are sorted by path, then code, then message.
    """
    payload: dict[str, Any] = {"spec": raw_spec}
    if ontology is not None:
        payload["ontology"] = ontology.model_dump(by_alias=True, exclude_none=True)
    return ValidationResult.model_validate(call("validateSpec", payload))
