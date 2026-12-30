"""From the answer to a SPARQL SELECT, or a data fabric's answer, to the graph behind its rows.

The rules live in the Rust contract core, so the browser and the backend draw the same graph
from the same rows. These are the typed calls.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping, Sequence
from typing import Any

from pydantic import BaseModel, Field

from cgv_backend._core import call
from cgv_backend.protocol import GraphNode, GraphView, OntologyModel, RefusalInfo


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
    # From a backend: the classes, relationships and properties that it did not ask for, or not in
    # full, since it may ask only so often.
    unasked: list[str] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class SparqlProjection(GraphView):
    report: ProjectionReport
    # From a backend: what ran. The `provenance.cites` of a node or edge are the places here of its own.
    citations: list[dict[str, Any]] = Field(default_factory=list)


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
    # Of several answers, why one is not drawn.
    unreadable: str | None = None
    empty_reason: str | None = Field(default=None, alias="emptyReason")
    # Of a question in words, those that its query does not use.
    unmatched: list[str] = Field(default_factory=list)


class FabricProjection(GraphView):
    # One per source and query. The `provenance.cites` of a node or edge are the places here of its
    # own: what its source ran for the answers that it is in.
    citations: list[dict[str, Any]]
    report: FabricReport


def project_cdf_envelope(
    ontology: OntologyModel,
    envelope: Mapping[str, Any] | Sequence[Mapping[str, Any]],
    *,
    catalog: Mapping[str, Any] | None = None,
    tenant_id: str | None = None,
) -> FabricProjection:
    """Projects a data fabric's answer, with the links that its `catalog` declares. Several answers
    are projected as one graph.

    Edges that only a comparison of values makes are `synthetic`. An answer that was refused, or
    whose rows are not a graph, comes back as a refusal in `meta`.
    """
    several = [envelope] if isinstance(envelope, Mapping) else envelope
    out = call(
        "projectCdfEnvelope",
        {
            "ontology": ontology.model_dump(by_alias=True, exclude_none=True),
            "envelopes": [dict(one) for one in several],
            "catalog": None if catalog is None else dict(catalog),
            "tenantId": tenant_id,
        },
    )
    return FabricProjection.model_validate(out)


def only_these(nodes: Iterable[GraphNode], ids: Collection[str]) -> list[GraphNode]:
    """Some of the nodes of a view. What their queries gave them does not name one that is gone."""
    kept = [node for node in nodes if node.id in ids]
    there = {node.id for node in kept}
    for node in kept:
        for gave in (node.provenance and node.provenance.gave) or []:
            if "relationships" in gave:
                gave["relationships"] = [
                    each
                    if each.get("node") in there
                    else {name: value for name, value in each.items() if name != "node"}
                    for each in gave["relationships"]
                ]
    return kept


class WidenedQuery(BaseModel):
    """A question that also selects what its graph needs, or why its answer cannot be drawn."""

    sparql: str
    added: list[str]
    refusal: RefusalInfo | None = None


def widen_fabric_query(
    ontology: OntologyModel,
    sparql: str,
    *,
    catalog: Mapping[str, Any] | None = None,
    nodes: Collection[str] | None = None,
) -> WidenedQuery:
    """Adds the keys of the entities that a question is about to what it selects. One whose rows are
    groups or counts stays as it is. With `nodes`, the variables of the nodes that it starts from,
    its rows stay the same, also those of an entity without a key."""
    out = call(
        "widenFabricQuery",
        {
            "ontology": ontology.model_dump(by_alias=True, exclude_none=True),
            "catalog": None if catalog is None else dict(catalog),
            "sparql": sparql,
            "nodes": None if nodes is None else list(nodes),
        },
    )
    return WidenedQuery.model_validate(out)


class FabricRelation(BaseModel):
    """Two classes whose instances are related where two properties have the same value."""

    model_config = {"populate_by_name": True, "frozen": True}

    property: str
    from_class: str = Field(alias="from")
    from_property: str = Field(alias="fromProperty")
    to_class: str = Field(alias="to")
    to_property: str = Field(alias="toProperty")


def fabric_relations(
    ontology: OntologyModel, catalog: Mapping[str, Any] | None
) -> list[FabricRelation]:
    """The relationships that a catalog declares, by a link or by a join key."""
    out = call(
        "fabricRelations",
        {
            "ontology": ontology.model_dump(by_alias=True, exclude_none=True),
            "catalog": None if catalog is None else dict(catalog),
        },
    )
    return [FabricRelation.model_validate(one) for one in out]
