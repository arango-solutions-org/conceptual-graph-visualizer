"""Reads an OWL ontology in Turtle as an `OntologyModel`.

Of the physical mapping it only takes whether a class has a place in the database.
"""

from __future__ import annotations

import re

from rdflib import OWL, RDF, RDFS, Graph, URIRef
from rdflib.collection import Collection
from rdflib.term import Node

from cgv_backend.errors import BackendError
from cgv_backend.protocol import ClassDef, OntologyModel, OntologyRef, PropertyDef, SubClassEdge


def _label(graph: Graph, iri: URIRef) -> str:
    labels = sorted(str(label) for label in graph.objects(iri, RDFS.label) if str(label))
    return labels[0] if labels else re.split(r"[#/:]", str(iri).rstrip("#/:"))[-1]


def _iris(graph: Graph, subject: Node, predicate: URIRef) -> list[str]:
    return sorted({str(o) for o in graph.objects(subject, predicate) if isinstance(o, URIRef)})


def _keys(graph: Graph, iri: URIRef) -> list[str] | None:
    """The class's key. Of several, always the same one."""
    keys = [
        [str(item) for item in Collection(graph, head)] for head in graph.objects(iri, OWL.hasKey)
    ]
    return min((key for key in keys if key), default=None)


def _without_a_place(graph: Graph, classes: list[URIRef]) -> set[URIRef]:
    """The classes that the mapping gives no place, such as a parent that the analyzer adds. The
    service would look for a collection of that name. None, if there is no mapping here."""
    mapped = {
        subject
        for subject, predicate, value in graph
        if str(predicate).endswith("#collectionName")
        or (str(predicate).endswith("#mappingStyle") and str(value) == "UNION")
    }
    return set(classes) - mapped if mapped else set()


def ontology_from_turtle(turtle: str, ref: OntologyRef) -> OntologyModel:
    graph = Graph()
    try:
        graph.parse(data=turtle, format="turtle")
    except Exception as error:  # rdflib raises several unrelated kinds
        raise BackendError(
            "BAD_ONTOLOGY", "The ontology is not valid Turtle.", detail=str(error)
        ) from error

    def of_type(*types: URIRef) -> list[URIRef]:
        found = {s for t in types for s in graph.subjects(RDF.type, t) if isinstance(s, URIRef)}
        return sorted(found)

    classes = of_type(OWL.Class, RDFS.Class)
    known = {str(iri) for iri in classes}
    placeless = _without_a_place(graph, classes)
    objects = of_type(OWL.ObjectProperty)
    properties = [(iri, "object") for iri in objects]
    properties += [(iri, "datatype") for iri in of_type(OWL.DatatypeProperty) if iri not in objects]
    return OntologyModel(
        ref=ref,
        classes=[
            ClassDef(
                iri=str(iri),
                label=_label(graph, iri),
                keyFields=_keys(graph, iri),
                abstract=True if iri in placeless else None,
            )
            for iri in classes
        ],
        subClassEdges=[
            SubClassEdge(subClass=str(iri), superClass=parent)
            for iri in classes
            for parent in _iris(graph, iri, RDFS.subClassOf)
            if parent in known and parent != str(iri)
        ],
        properties=[
            PropertyDef(
                iri=str(iri),
                label=_label(graph, iri),
                kind="object" if kind == "object" else "datatype",
                domain=_iris(graph, iri, RDFS.domain),
                range=_iris(graph, iri, RDFS.range),
                inverseOf=next(iter(_iris(graph, iri, OWL.inverseOf)), None),
            )
            for iri, kind in properties
        ],
    )
