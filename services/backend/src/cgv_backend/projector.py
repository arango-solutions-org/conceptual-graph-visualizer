"""From the answer to a SPARQL SELECT to the graph behind its rows.

The rules live in the Rust contract core, so the browser and the backend draw the same graph
from the same rows. This is the typed call.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from pydantic import BaseModel, Field

from cgv_backend._core import call
from cgv_backend.protocol import GraphView, OntologyModel


class UnidentifiedEntities(BaseModel):
    """Entities with an ephemeral id, and the declared keys that the rows lack."""

    class_iri: str | None = Field(alias="class")
    keys: list[str]
    count: int

    model_config = {"populate_by_name": True}


class AmbiguousProperty(BaseModel):
    """A property nothing explains, with values left out because they may be store ids."""

    property: str
    count: int


class ProjectionReport(BaseModel):
    rows: int
    unidentified: list[UnidentifiedEntities]
    ambiguous: list[AmbiguousProperty]
    unread_entities: int = Field(alias="unreadEntities")
    unread_classes: int = Field(alias="unreadClasses")
    physical_keys: list[str] = Field(alias="physicalKeys")
    # From a backend: the classes and relationships that the source could not be asked about.
    unavailable: list[str] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class SparqlProjection(GraphView):
    report: ProjectionReport


def project_sparql_result(
    ontology: OntologyModel,
    result: Mapping[str, Any],
    *,
    rows: Sequence[Mapping[str, Any]] | None = None,
    tenant_id: str | None = None,
    source_id: str | None = None,
) -> SparqlProjection:
    """Projects the answer of `arango-sparql-py` to a run with `graph: true`.

    `rows` are those of the table beside the graph, to keep only what is behind them. Rows that
    are not a graph, or a graph that is too large, come back as a refusal in `meta`.
    """
    out = call(
        "projectSparqlResult",
        {
            "ontology": ontology.model_dump(by_alias=True, exclude_none=True),
            "result": dict(result),
            "rows": None if rows is None else [dict(row) for row in rows],
            "tenantId": tenant_id,
            "sourceId": source_id,
        },
    )
    return SparqlProjection.model_validate(out)
