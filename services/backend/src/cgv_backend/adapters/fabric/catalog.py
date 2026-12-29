"""What a fabric's catalog says there is, as an ontology and as what can be asked."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any

from cgv_backend.adapters.sparql import SEVERAL_CLASSES
from cgv_backend.errors import BackendError
from cgv_backend.projector import FabricRelation, fabric_relations
from cgv_backend.protocol import (
    ClassDef,
    EntityLocator,
    OntologyModel,
    OntologyRef,
    PropertyDef,
    SubClassEdge,
)
from cgv_backend.summary import IdentityKeys, identity_keys


@dataclass
class _Held:
    """A property, by the classes that have it and the datatypes it has there."""

    label: str
    domain: list[str] = field(default_factory=list)
    range: set[str | None] = field(default_factory=set)


def read_catalog(catalog: Mapping[str, Any], ref: OntologyRef) -> OntologyModel:
    """The ontology of a catalog. A class has a key if the catalog declares one to be unique, and
    no label property, since the catalog names none.

    It has no subclass edges, since ids are minted under the topmost class. That two sources have the
    same kind of thing does not say that they number them alike.
    """
    try:
        base = str(catalog["conceptBase"])
        links = catalog.get("links") or []
        classes: dict[str, ClassDef] = {}
        held: dict[str, _Held] = {}
        for source in catalog["sources"]:
            unique = source.get("uniqueConstraints") or {}
            for concept in source["concepts"]:
                # Of several, the one that others refer to: relationships are found by it.
                joined = set(source.get("joinKeys") or [])
                joined |= {link["toProperty"] for link in links if link["to"] == concept["name"]}
                keys = min(
                    unique.get(concept["name"]) or [[]],
                    key=lambda k: (not joined.issuperset(k), len(k), k),
                )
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
        for link in links:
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
            subClassEdges=[],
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
        self._types: dict[tuple[str, str], str | None] = {}
        for source in catalog["sources"]:
            for concept in source["concepts"]:
                self.held[concept["iri"]] = source["sourceId"]
                for prop in (concept.get("mapping") or {}).get("properties") or []:
                    self._types[concept["iri"], prop["iri"]] = prop.get("datatype")
        # What the ontology says, and which classes the catalog puts under one parent.
        known = {(edge.sub_class, edge.super_class) for edge in ontology.sub_class_edges}
        self.edges = list(ontology.sub_class_edges)
        for parent in catalog.get("parents") or []:
            for one in parent["contributors"]:
                pair = (str(catalog["conceptBase"]) + one["concept"], parent["iri"])
                if pair not in known and self.classes.keys() >= set(pair):
                    self.edges.append(SubClassEdge(subClass=pair[0], superClass=pair[1]))
        self._parents: dict[str, set[str]] = {}
        for edge in self.edges:
            self._parents.setdefault(edge.sub_class, set()).add(edge.super_class)
        self.relations: list[FabricRelation] = fabric_relations(ontology, catalog)
        self._rules: dict[str, IdentityKeys] = {}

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

    def rule(self, class_iri: str) -> IdentityKeys:
        if class_iri not in self._rules:
            self._rules[class_iri] = identity_keys(self.ontology, class_iri)
        return self._rules[class_iri]

    def keys(self, class_iri: str) -> list[str]:
        return self.rule(class_iri).keys

    def alike(self, class_iri: str) -> list[str]:
        """The classes that a source has whose instances can be the same entity as one of this."""
        rule = self.rule(class_iri)
        held = sorted(self.held.keys() & self.classes.keys())
        return [c for c in held if self.rule(c) == rule]

    def named(self, locator: EntityLocator, wanted: str) -> str:
        """The one class to ask for to find an entity that is to be of the wanted one."""
        near = {c for c in self.alike(locator.class_iri) if wanted in self.above(c)}
        near = near or {c for c in self.alike(locator.class_iri) if c in self.above(wanted)}
        if not near:
            raise BackendError("BAD_LOCATOR", f"A locator does not name one {wanted} here.")
        there = {c for c in near if self.held[c] == locator.source_id}
        for found in ({wanted} & near, {locator.class_iri} & near, there, near):
            if len(found) == 1:
                return found.pop()
        raise BackendError("BAD_LOCATOR", SEVERAL_CLASSES)

    def attributes(self, class_iri: str) -> list[str]:
        """What the catalog lists for the class. The fabric refuses a question about any other."""
        return sorted(
            p.iri
            for p in self.ontology.properties
            if p.kind == "datatype" and (class_iri, p.iri) in self._types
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
        # Two over other values are two.
        once = {
            (
                one.property,
                one.source,
                one.target,
                one.by.from_property if one.by else "",
                one.by.to_property if one.by else "",
            ): one
            for one in found
        }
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
