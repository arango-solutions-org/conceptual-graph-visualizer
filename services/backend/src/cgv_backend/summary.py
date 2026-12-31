"""An ontology on its own: the keys of its classes, and one node per class.

The rules live in the Rust contract core. These are the typed calls.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping

from pydantic import BaseModel, Field

from cgv_backend._core import call
from cgv_backend.protocol import GraphView, OntologyModel


class IdentityKeys(BaseModel):
    """How instances of a class are identified."""

    root_class: str = Field(alias="rootClass")
    keys: list[str]
    physical: bool

    model_config = {"populate_by_name": True}


class SummaryReport(BaseModel):
    unplaced: list[str]


class ClassSummary(GraphView):
    """A node per class and an edge per relationship. `report.unplaced` lists the relationships
    that do not say which classes they connect."""

    report: SummaryReport


# A relationship between two classes: its property, and the classes that it goes from and to.
Link = tuple[str, str, str]


def _ontology(ontology: OntologyModel) -> dict[str, object]:
    return ontology.model_dump(by_alias=True, exclude_none=True)


def identity_keys(ontology: OntologyModel, class_iri: str) -> IdentityKeys:
    out = call("identityKeys", {"ontology": _ontology(ontology), "classIri": class_iri})
    return IdentityKeys.model_validate(out)


def class_summary(
    ontology: OntologyModel,
    class_iris: Collection[str] | None = None,
    link_counts: Mapping[Link, int] | None = None,
) -> ClassSummary:
    only = None if class_iris is None else sorted(class_iris)
    counts = [
        {"property": property_iri, "source": source, "target": target, "count": count}
        for (property_iri, source, target), count in (link_counts or {}).items()
    ]
    asked = {"ontology": _ontology(ontology), "classIris": only, "linkCounts": counts}
    out = call("classSummary", asked)
    return ClassSummary.model_validate(out)
