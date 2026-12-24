"""The SPARQL that the backend asks, and the rows and patterns to project from the answers.

A `graph` run of the service drops LIMIT, so it cannot be bounded. These queries are plain ones:
each selects all its variables, and says itself what its rows mean, as the service's graph shape
would. What the rows mean as a graph is then the core's to say.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from cgv_backend.errors import BackendError

RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type"
XSD = "http://www.w3.org/2001/XMLSchema#"
_NUMBERS = {
    XSD + name
    for name in (
        "integer", "int", "long", "short", "byte", "decimal", "double", "float",
        "nonNegativeInteger", "positiveInteger", "nonPositiveInteger", "negativeInteger",
        "unsignedLong", "unsignedInt", "unsignedShort", "unsignedByte",
    )
}  # fmt: skip
_PLAIN = {XSD + "string", *_NUMBERS}

Keys = Mapping[str, Any]


def iri(text: str) -> str:
    if re.search(r'[\x00-\x20<>"{}|^`\\]', text) or ":" not in text:
        raise BackendError("BAD_IRI", "The ontology or the request holds an IRI that is not valid.")
    return f"<{text}>"


def literal(value: Any, datatype: str | None = None) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return json.dumps(value, allow_nan=False)
    if not isinstance(value, str):
        raise BackendError("BAD_KEY", "A key is not a text, a number or a boolean.")
    # JSON's escapes are SPARQL's too. But SPARQL reads \uXXXX before all else, so that a backslash
    # that is followed by such a text must itself be written that way.
    text = json.dumps(value, ensure_ascii=False).replace("\\\\", "\\u005C" * 2)
    typed = datatype is not None and datatype.startswith(XSD) and datatype not in _PLAIN
    return f"{text}^^{iri(datatype)}" if typed and datatype else text


def fits(value: Any, datatype: str | None) -> bool:
    """Whether a value is of the kind that its property declares. The service finds no other when
    it compares them."""
    if datatype is None or not datatype.startswith(XSD):
        return True
    if isinstance(value, bool):
        return datatype == XSD + "boolean"
    if isinstance(value, (int, float)):
        return datatype in _NUMBERS
    return datatype not in _NUMBERS and datatype != XSD + "boolean"


def _number(value: Any, datatype: str | None) -> int | float | None:
    """The number that a key given as text may stand for. Large ones come as text, since a browser
    would change them."""
    if not isinstance(value, str) or not re.fullmatch(r"-?[0-9][0-9.e+]{15,}|-?[0-9.]+e\+[0-9]+", value):
        return None
    try:
        number = json.loads(value)
    except ValueError:
        return None
    large = abs(number) >= 2**53 and json.dumps(number) == value
    return number if large and fits(number, datatype) else None


def _compared(value: Any, datatype: str | None) -> str:
    """What a value is compared with: itself, or its text if it is not of the declared kind."""
    if fits(value, datatype) or isinstance(value, str):
        return literal(value, datatype if fits(value, datatype) else None)
    return literal(literal(value))


class Query:
    """One SELECT in the making. `mark` keeps its variables apart from those of other queries."""

    def __init__(self, mark: str) -> None:
        self._mark = mark
        self.names: list[str] = []
        self._where: list[str] = []
        self._order: list[str] = []
        self.patterns: list[dict[str, Any]] = []

    def entity(self) -> str:
        return self._name("e")

    def binds(self, row: Mapping[str, Any]) -> bool:
        """Whether a row of several queries is of this one. Its first entity is never optional."""
        return row.get(self.names[0]) is not None

    def _name(self, kind: str) -> str:
        name = f"{self._mark}{kind}{len(self.names)}"
        self.names.append(name)
        return name

    def _says(self, subject: str, predicate: str, obj: dict[str, str], kind: str) -> None:
        needs = [subject, *([obj["var"]] if "var" in obj else [])]
        self.patterns.append(
            {
                "subject": {"var": subject},
                "predicate": {"iri": predicate},
                "object": obj,
                "kind": kind,
                # A row of another query binds neither.
                "when": [[name] for name in needs],
            }
        )

    def typed(self, entity: str, class_iri: str) -> None:
        self._where.append(f"?{entity} a {iri(class_iri)} .")
        self._says(entity, RDF_TYPE, {"iri": class_iri}, "type")

    def value(self, entity: str, property_iri: str, *, optional: bool = False) -> str:
        name = self._name("v")
        triple = f"?{entity} {iri(property_iri)} ?{name} ."
        self._where.append(f"OPTIONAL {{ {triple} }}" if optional else triple)
        self._says(entity, property_iri, {"var": name}, "property")
        return name

    def linked(self, source: str, property_iri: str, target: str) -> None:
        self._where.append(f"?{source} {iri(property_iri)} ?{target} .")
        self._says(source, property_iri, {"var": target}, "relationship")

    def one_of(
        self, names: Sequence[tuple[str, str]], wanted: Iterable[Keys], ranges: Mapping[str, str]
    ) -> None:
        """Keeps the rows whose key, given as (property, variable) pairs, is one of `wanted`."""
        if len(names) == 1:
            key, name = names[0]
            values = [keys[key] for keys in wanted]
            tests = []
            for test, group in (
                (f"?{name}", [v for v in values if fits(v, ranges.get(key))]),
                (f"STR(?{name})", [v for v in values if not fits(v, ranges.get(key))]),
                (f"?{name}", [n for v in values if (n := _number(v, ranges.get(key))) is not None]),
            ):
                if group:
                    some = (_compared(v, ranges.get(key)) for v in group)
                    tests.append(f"{test} IN ({', '.join(some)})")
        else:

            def same(name: str, value: Any, datatype: str | None) -> str:
                held = f"?{name}" if fits(value, datatype) else f"STR(?{name})"
                test = f"{held} = {_compared(value, datatype)}"
                number = _number(value, datatype)
                return test if number is None else f"({test} || ?{name} = {literal(number)})"

            tests = [
                "(" + " && ".join(same(name, keys[k], ranges.get(k)) for k, name in names) + ")"
                for keys in wanted
            ]
        self._where.append(f"FILTER({' || '.join(tests)})")

    def up_to(
        self, names: Sequence[tuple[str, str]], last: Keys, ranges: Mapping[str, str]
    ) -> None:
        """Keeps the rows that come no later than `last` in the order of their keys, as `names`
        gives them. One with no key comes first. Unlike naming each key, this costs nothing."""
        test = ""
        for key, name in reversed(names):
            value = last.get(key)
            if value is None:
                test = f"!BOUND(?{name})" + (f" && ({test})" if test else "")
                continue
            text = literal(value, ranges.get(key))
            within = f"?{name} < {text} || (?{name} = {text} && ({test}))"
            test = f"!BOUND(?{name}) || " + (within if test else f"?{name} <= {text}")
        self._where.append(f"FILTER({test})")

    def ordered(self, names: Iterable[str]) -> None:
        self._order.extend(names)

    def text(self, limit: int) -> str:
        names = " ".join(f"?{name}" for name in self.names)
        order = " ".join(f"?{name}" for name in (self._order or self.names[:1]))
        where = "\n  ".join(self._where)
        return f"SELECT {names} WHERE {{\n  {where}\n}} ORDER BY {order} LIMIT {limit}"


def union(texts: Sequence[str], names: Iterable[str]) -> str:
    """Several SELECTs as one, each with its own order and limit."""
    branches = "\nUNION ".join(f"{{ {text} }}" for text in texts)
    return f"SELECT {' '.join(f'?{name}' for name in names)} WHERE {{\n{branches}\n}}"
