"""What a fabric's catalog says there is, as an ontology and as what can be asked."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any

from cgv_backend.errors import BackendError
from cgv_backend.projector import FabricRelation, fabric_relations
from cgv_backend.protocol import (
    ClassDef,
    OntologyModel,
    OntologyRef,
    PropertyDef,
    SubClassEdge,
)
from cgv_backend.summary import identity_keys


@dataclass
class _Held:
    """A property, by the classes that have it and the datatypes it has there."""

    label: str
    domain: list[str] = field(default_factory=list)
    range: set[str | None] = field(default_factory=set)


def read_catalog(catalog: Mapping[str, Any], ref: OntologyRef) -> OntologyModel:
    """The ontology of a catalog. A class has a key if the catalog declares one to be unique, and
    no label property, since the catalog names none."""
    try:
        base = str(catalog["conceptBase"])
        classes: dict[str, ClassDef] = {}
        held: dict[str, _Held] = {}
        edges: dict[tuple[str, str], SubClassEdge] = {}
        for source in catalog["sources"]:
            unique = source.get("uniqueConstraints") or {}
            for concept in source["concepts"]:
                keys = min(unique.get(concept["name"]) or [[]], key=lambda k: (len(k), k))
                mapping = concept.get("mapping") or {}
                classes[concept["iri"]] = ClassDef(
                    iri=concept["iri"],
                    label=concept["name"],
                    keyFields=[base + key for key in keys] or None,
                )
                for prop in mapping.get("properties") or []:
                    found = held.setdefault(prop["iri"], _Held(prop["name"]))
                    found.domain.append(concept["iri"])
                    found.range.add(prop.get("datatype"))
        for parent in catalog.get("parents") or []:
            classes[parent["iri"]] = ClassDef(
                iri=parent["iri"], label=parent["name"], abstract=True
            )
            for one in parent["contributors"]:
                below = base + one["concept"]
                edges[below, parent["iri"]] = SubClassEdge(subClass=below, superClass=parent["iri"])
        properties = {
            iri: PropertyDef(
                iri=iri,
                label=found.label,
                kind="datatype",
                domain=found.domain,
                # Of several there is not one to go by.
                range=[only for only in found.range if only and len(found.range) == 1],
            )
            for iri, found in held.items()
        }
        for link in catalog.get("links") or []:
            already = properties.get(link["iri"])
            ends = ([base + link["from"]], [base + link["to"]])
            if already is not None and already.kind == "object":
                ends = (
                    sorted({*already.domain, *ends[0]}),
                    sorted({*already.range, *ends[1]}),
                )
            properties[link["iri"]] = PropertyDef(
                iri=link["iri"],
                label=link["relationship"],
                kind="object",
                domain=ends[0],
                range=ends[1],
            )
        return OntologyModel(
            ref=ref,
            classes=list(classes.values()),
            subClassEdges=[e for e in edges.values() if e.sub_class in classes],
            properties=list(properties.values()),
        )
    except (KeyError, TypeError, AttributeError) as error:
        raise BackendError(
            "SOURCE_UNREADABLE", "The source's catalog could not be read.", detail=repr(error)
        ) from error


class Schema:
    """What the questions need to know of a fabric."""

    def __init__(self, catalog: Mapping[str, Any], ontology: OntologyModel) -> None:
        self.catalog = catalog
        self.ontology = ontology
        self.classes: dict[str, ClassDef] = {c.iri: c for c in ontology.classes}
        self.sources = {source["sourceId"] for source in catalog["sources"]}
        # The classes that a source has, and which.
        self.held: dict[str, str] = {}
        self._types: dict[tuple[str, str], str] = {}
        for source in catalog["sources"]:
            for concept in source["concepts"]:
                self.held[concept["iri"]] = source["sourceId"]
                for prop in (concept.get("mapping") or {}).get("properties") or []:
                    if prop.get("datatype"):
                        self._types[concept["iri"], prop["iri"]] = prop["datatype"]
        self._parents: dict[str, set[str]] = {}
        for edge in ontology.sub_class_edges:
            self._parents.setdefault(edge.sub_class, set()).add(edge.super_class)
        self.relations: list[FabricRelation] = fabric_relations(ontology, catalog)
        self._keys: dict[str, list[str]] = {}

    @property
    def version(self) -> Any:
        return self.catalog.get("contentHash")

    def above(self, class_iri: str) -> set[str]:
        """The class and everything that it is a kind of."""
        seen: set[str] = set()
        todo = [class_iri]
        while todo:
            current = todo.pop()
            if current not in seen:
                seen.add(current)
                todo.extend(self._parents.get(current, ()))
        return seen

    def askable(self, wanted: Iterable[str]) -> list[str]:
        """The classes that a source has, among these and their subclasses."""
        within = set(wanted)
        return sorted(c for c in self.held if c in self.classes and within & self.above(c))

    def keys(self, class_iri: str) -> list[str]:
        if class_iri not in self._keys:
            self._keys[class_iri] = identity_keys(self.ontology, class_iri).keys
        return self._keys[class_iri]

    def attributes(self, class_iri: str) -> list[str]:
        above = self.above(class_iri)
        return sorted(
            p.iri
            for p in self.ontology.properties
            if p.kind == "datatype" and above.intersection(p.domain)
        )

    def datatype(self, class_iri: str, property_iri: str) -> str | None:
        """The datatype that the source is known to have. Without one the fabric does not sort."""
        return self._types.get((class_iri, property_iri))

    def between(self, near: str, far: Iterable[str] | None = None) -> list[Relationship]:
        """The relationships from a class that a source has to others."""
        others = self.held.keys() & self.classes.keys() if far is None else set(far)
        found = []
        for relation in self.relations:
            if relation.from_class in self.above(near):
                found += [
                    Relationship(relation.property, near, other, relation)
                    for other in others
                    if relation.to_class in self.above(other)
                ]
        declared = {relation.property for relation in self.relations}
        for prop in self.ontology.properties:
            # What one source stores. The fabric has no other way from one source to another than
            # the ones above.
            if prop.kind != "object" or prop.iri in declared or prop.unsupported_in_mvp:
                continue
            if self.above(near).intersection(prop.domain):
                found += [
                    Relationship(prop.iri, near, other, None)
                    for other in others
                    if self.held[other] == self.held[near]
                    and self.above(other).intersection(prop.range)
                ]
        # One that a class and its parent both declare is one.
        once = {(one.property, one.source, one.target): one for one in found}
        return [once[key] for key in sorted(once)]

    def check_class(self, class_iri: str) -> None:
        if class_iri not in self.classes:
            raise BackendError("UNKNOWN_CLASS", f"The ontology has no class {class_iri}.")


@dataclass(frozen=True)
class Relationship:
    """A relationship between two classes. With `by` it holds where two values are equal, and
    otherwise a source stores it."""

    property: str
    source: str
    target: str
    by: FabricRelation | None
