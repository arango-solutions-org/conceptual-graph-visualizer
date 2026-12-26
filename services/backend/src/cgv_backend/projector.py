"""From the answer to a SPARQL SELECT, or a data fabric's answer, to the graph behind its rows.

The rules live in the Rust contract core, so the browser and the backend draw the same graph
from the same rows. These are the typed calls.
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


class UnboundEntity(BaseModel):
    """An entity that rows are about and do not identify, the declared keys still to select for it,
    and how many such rows there are."""

    variable: str
    class_iri: str | None = Field(alias="class")
    keys: list[str]
    rows: int

    model_config = {"populate_by_name": True}


class FabricReport(ProjectionReport):
    unbound: list[UnboundEntity]
    # Properties with the same value on entities that the catalog does not relate.
    undeclared_joins: list[list[str]] = Field(alias="undeclaredJoins")
    # Properties whose values a policy hides.
    masked: list[str]
    # Properties in the query that are not a plain relationship or value.
    skipped: list[str]
    empty_reason: str | None = Field(default=None, alias="emptyReason")


class FabricProjection(GraphView):
    # One per source and query. A node's `provenance` names the source whose citations are its own.
    citations: list[dict[str, Any]]
    report: FabricReport


def project_cdf_envelope(
    ontology: OntologyModel,
    envelope: Mapping[str, Any],
    *,
    catalog: Mapping[str, Any] | None = None,
    tenant_id: str | None = None,
) -> FabricProjection:
    """Projects a data fabric's answer, with the links that its `catalog` declares.

    Edges that only a comparison of values makes are `synthetic`. An answer that was refused, or
    whose rows are not a graph, comes back as a refusal in `meta`.
    """
    out = call(
        "projectCdfEnvelope",
        {
            "ontology": ontology.model_dump(by_alias=True, exclude_none=True),
            "envelope": dict(envelope),
            "catalog": None if catalog is None else dict(catalog),
            "tenantId": tenant_id,
        },
    )
    return FabricProjection.model_validate(out)
