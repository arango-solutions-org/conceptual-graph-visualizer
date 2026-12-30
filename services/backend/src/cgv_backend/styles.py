"""Reads how an ontology says that its classes and relationships look (`CGV-FR-15`).

The terms are the names that a display spec has for the same things, in the namespace `CGV`. This
only turns them into JSON. Which names there are and what they can be is for the core to say, so a
name that is not known, or a rule without an IRI, is passed on for the core to report."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Iterable
from decimal import Decimal
from typing import Any

from rdflib import RDF, RDFS, BNode, Graph, Literal, URIRef
from rdflib.term import Node

CGV = "https://arango.ai/ns/conceptual-graph-visualizer#"
_RULE = URIRef(CGV + "rule")
# A spec is no deeper than a rule, its condition, the handling of missing values, and a list. An
# ontology can go round in circles.
_DEPTH = 5
# The most that one class or rule can say. Nodes that refer to each other can be read in more ways
# than there is time for, also in a small ontology.
_MOST = 10_000


class _TooMuchError(Exception):
    pass


def label_of(graph: Graph, iri: URIRef) -> str:
    labels = sorted(str(label) for label in graph.objects(iri, RDFS.label) if str(label))
    return labels[0] if labels else re.split(r"[#/:]", str(iri).rstrip("#/:"))[-1]


def _is_finite(value: float) -> bool:
    try:
        return math.isfinite(value)
    except OverflowError:  # an integer
        return False


class _Reader:
    """Reads what one class, relationship or rule says."""

    def __init__(self, graph: Graph) -> None:
        self.graph = graph
        self.left = _MOST

    def value(self, node: Node, depth: int) -> Any:
        self.left -= 1
        if self.left < 0:
            raise _TooMuchError
        if isinstance(node, Literal):
            value = node.toPython()
            if isinstance(value, Decimal):
                value = float(value)
            # A number that no double can hold is not JSON for everyone who reads it.
            return value if isinstance(value, (int, float)) and _is_finite(value) else str(node)
        if depth == 0:
            return None
        if node == RDF.nil or (node, RDF.first, None) in self.graph:
            try:
                return [self.value(item, depth - 1) for item in self.graph.items(node)]
            except ValueError:  # a list that contains itself
                return None
        return self.settings(node, depth - 1) if isinstance(node, BNode) else str(node)

    def settings(self, node: Node, depth: int = _DEPTH) -> dict[str, Any]:
        """What `node` says in the terms of a display spec. Several values of a name are a list."""
        said: dict[str, list[Any]] = {}
        for predicate, value in self.graph.predicate_objects(node):
            if str(predicate).startswith(CGV) and predicate != _RULE:
                name = str(predicate).removeprefix(CGV)
                said.setdefault(name, []).append(self.value(value, depth))
        return {name: _one_or_all(values) for name, values in sorted(said.items())}


def _settings(graph: Graph, node: Node) -> dict[str, Any]:
    try:
        return _Reader(graph).settings(node)
    except _TooMuchError:
        return {"tooMuch": f"It says more than {_MOST} things."}


def _one_or_all(values: list[Any]) -> Any:
    # A graph has no order, and the same ontology is to look the same each time.
    return values[0] if len(values) == 1 else sorted(values, key=json.dumps)


def _rule(graph: Graph, node: Node, relationships: set[str]) -> dict[str, Any]:
    on = sorted({str(s) for s in graph.subjects(_RULE, node)})
    given: dict[str, Any] = {
        "scope": "edge" if on and relationships.issuperset(on) else "node",
        # One that is on no class, or on several, has no place in a spec.
        "class": on[0] if len(on) == 1 else on,
    }
    if isinstance(node, URIRef):
        given |= {"id": str(node), "label": label_of(graph, node)}
    elif labels := sorted(str(label) for label in graph.objects(node, RDFS.label)):
        # It cannot be used without an IRI, and this says which one that is.
        given["label"] = labels[0]
    # What the ontology itself decides cannot also be said in these terms.
    settings = _settings(graph, node).items()
    return {(f"cgv:{name}" if name in _GIVEN else name): value for name, value in settings} | given


_GIVEN = {"id", "label", "scope", "class"}


def read_styles(graph: Graph, relationships: Iterable[str]) -> dict[str, Any] | None:
    """The `styles` of an `OntologyModel`: those of its classes and `relationships`, and the rules
    that are attached to them. None if it has none."""
    known = set(relationships)
    rules = set(graph.objects(None, _RULE)) | set(graph.subjects(RDF.type, URIRef(CGV + "Rule")))
    subjects = {
        s
        for s, p in graph.subject_predicates()
        if isinstance(s, URIRef) and str(p).startswith(CGV) and s not in rules
    }
    found: dict[str, Any] = {"classes": {}, "relationships": {}}
    for subject in sorted(subjects):
        if settings := _settings(graph, subject):
            found["relationships" if str(subject) in known else "classes"][str(subject)] = settings
    found["rules"] = sorted(
        (_rule(graph, node, known) for node in rules),
        key=lambda rule: json.dumps(rule, sort_keys=True),
    )
    return {name: part for name, part in found.items() if part} or None
