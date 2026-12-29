"""The SPARQL that the backend asks a fabric.

A fabric takes plain patterns, an OPTIONAL within one source, and comparisons with a value: no
UNION, no VALUES, no IN. So each question is about one class, or one relationship between two.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Mapping
from typing import Any

from cgv_backend.adapters.fabric.catalog import Relationship, Schema
from cgv_backend.adapters.sparql import NUMBERS, XSD, iri, literal

_NUMBER = re.compile(r"[-+]?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?")


def _value(value: Any, datatype: str | None) -> str:
    if isinstance(value, str) and datatype in NUMBERS and _NUMBER.fullmatch(value):
        # A large number comes as text, since a browser would change it.
        return value
    return literal(value, datatype)


def one_node(schema: Schema, class_iri: str, keys: Mapping[str, Any]) -> str:
    """What only the entity with these keys fits, as `?node`."""
    lines = [f"?node a {iri(class_iri)} ."]
    for i, (key, value) in enumerate(sorted(keys.items())):
        lines.append(f"?node {iri(key)} ?part{i} .")
        lines.append(f"FILTER(?part{i} = {_value(value, schema.datatype(class_iri, key))})")
    return " ".join(lines)


class Question:
    """One SELECT in the making."""

    def __init__(self, schema: Schema, about: str) -> None:
        self._schema = schema
        # The class or relationship it is about.
        self.about = about
        self._columns: list[str] = []
        self._where: list[str] = []
        self._optional: list[str] = []
        self._filters: list[str] = []
        self._order: str | None = None
        self._values: dict[tuple[str, str], str] = {}
        self._classes: dict[str, str] = {}

    def entity(self, name: str, class_iri: str) -> None:
        """An instance of a class, with what identifies it."""
        self._classes[name] = class_iri
        self._where.append(f"?{name} a {iri(class_iri)} .")
        keys = self._schema.keys(class_iri)
        for key in keys:
            self.value(name, key)
        if not keys:
            self._columns.append(name)

    def value(self, entity: str, property_iri: str, *, optional: bool = False) -> str:
        """The variable of a property. Asked twice, it is the same."""
        name = self._values.get((entity, property_iri))
        if name is None:
            name = f"{entity}{len(self._values)}"
            self._values[entity, property_iri] = name
            self._columns.append(name)
            triple = f"?{entity} {iri(property_iri)} ?{name} ."
            if optional:
                self._optional.append(f"OPTIONAL {{ {triple} }}")
            else:
                self._where.append(triple)
        return name

    def column(self, entity: str, property_iri: str) -> str | None:
        """The variable of a property, if it is asked for."""
        return self._values.get((entity, property_iri))

    def attributes(self, entity: str) -> None:
        for attribute in self._schema.attributes(self._classes[entity]):
            self.value(entity, attribute, optional=True)

    def related(self, source: str, target: str, how: Relationship) -> None:
        """Two entities by a relationship. One by value is asked for as the comparison it is."""
        if how.by is None:
            self._where.append(f"?{source} {iri(how.property)} ?{target} .")
            return
        # One variable for both, in place of those that they may already have.
        shared = self.value(source, how.by.from_property)
        there = self._values.get((target, how.by.to_property))
        if there is None:
            self._where.append(f"?{target} {iri(how.by.to_property)} ?{shared} .")
        else:
            self._where = [line.replace(f" ?{there} .", f" ?{shared} .") for line in self._where]
            self._columns.remove(there)
        self._values[target, how.by.to_property] = shared

    def compare(self, entity: str, property_iri: str, sign: str, value: Any) -> None:
        name = self.value(entity, property_iri)
        datatype = self._schema.datatype(self._classes[entity], property_iri)
        self._filters.append(f"?{name} {sign} {_value(value, datatype)}")

    def ordered(self, entity: str, property_iri: str) -> str:
        # Optional, so that an instance without a value is still listed.
        self._order = self.value(entity, property_iri, optional=True)
        return self._order

    def text(self, limit: int) -> str:
        filters = [f"FILTER({' && '.join(self._filters)})"] if self._filters else []
        where = "\n  ".join([*self._where, *self._optional, *filters])
        order = f" ORDER BY ?{self._order}" if self._order else ""
        columns = " ".join(f"?{name}" for name in self._columns)
        return f"SELECT {columns} WHERE {{\n  {where}\n}}{order} LIMIT {limit}"


def count(class_iri: str) -> str:
    return f"SELECT (COUNT(?a) AS ?n) WHERE {{ ?a a {iri(class_iri)} }}"


# What a fabric can put in order.
_SORTED = {XSD + name for name in ("string", "integer", "date")}


def sort_key(schema: Schema, class_iri: str, among: Collection[str]) -> str | None:
    """What to list a class by, so that the first of it are the same each time: its key. Without
    one, what relates it to the other classes, so that what is listed is related."""
    keys = schema.keys(class_iri)
    wanted = keys if len(keys) == 1 else []
    if not keys:
        wanted = [r.by.from_property for r in schema.between(class_iri, among) if r.by is not None]
    return next((key for key in wanted if schema.datatype(class_iri, key) in _SORTED), None)
