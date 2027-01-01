"""The SPARQL that the backend asks, and the rows and patterns to project from the answers.

A `graph` run of the service drops LIMIT, so it cannot be bounded. These queries are plain ones:
each selects all its variables, and says itself what its rows mean, as the service's graph shape
would. What the rows mean as a graph is then the core's to say.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from cgv_backend.adapters.sparql import fits, iri, large_number, literal

RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type"
Keys = Mapping[str, Any]
# The one class at a relationship's start and at its end. None where there is not just one.
Ends = tuple[str | None, str | None]


def _compared(value: Any, datatype: str | None) -> str:
    """What a value is compared with: itself, or its text if it is not of the declared kind."""
    if fits(value, datatype) or isinstance(value, str):
        return literal(value, datatype if fits(value, datatype) else None)
    return literal(literal(value))


def _same(name: str, value: Any, datatype: str | None) -> str:
    held = f"?{name}" if fits(value, datatype) else f"STR(?{name})"
    test = f"{held} = {_compared(value, datatype)}"
    number = large_number(value, datatype)
    return test if number is None else f"({test} || ?{name} = {literal(number)})"


def one_node(class_iri: str, keys: Keys, ranges: Mapping[str, str]) -> str:
    """What only the entity with these keys fits, as `?node`."""
    lines = [f"?node a {iri(class_iri)} ."]
    for i, (key, value) in enumerate(sorted(keys.items())):
        lines.append(f"?node {iri(key)} ?part{i} .")
        lines.append(f"FILTER({_same(f'part{i}', value, ranges.get(key))})")
    return " ".join(lines)


class Query:
    """One SELECT in the making. `mark` keeps its variables apart from those of other queries."""

    def __init__(self, mark: str) -> None:
        self._mark = mark
        self.names: list[str] = []
        self._where: list[str] = []
        self._order: list[str] = []
        # Each limit to named instances: the key properties, the first key's variable, how many.
        self._found_by: list[tuple[list[str], str, int]] = []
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
        wanted = list(wanted)
        count = len({tuple(repr(keys[key]) for key, _ in names) for keys in wanted})
        self._found_by.append(([key for key, _ in names], names[0][1], count))
        if len(names) == 1:
            key, name = names[0]
            values = [keys[key] for keys in wanted]
            tests = []
            for test, group in (
                (f"?{name}", [v for v in values if fits(v, ranges.get(key))]),
                (f"STR(?{name})", [v for v in values if not fits(v, ranges.get(key))]),
                (
                    f"?{name}",
                    [n for v in values if (n := large_number(v, ranges.get(key))) is not None],
                ),
            ):
                if group:
                    some = (_compared(v, ranges.get(key)) for v in group)
                    tests.append(f"{test} IN ({', '.join(some)})")
        else:
            tests = [
                "(" + " && ".join(_same(name, keys[k], ranges.get(k)) for k, name in names) + ")"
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

    def shown(self, limit: int, labels: Mapping[str, str], ends: Mapping[str, Ends]) -> str:
        """The query for a reader: what it is about, and variables that say what they stand for. It
        asks for the same as `text`. `labels` are what the ontology calls classes and properties,
        and `ends` the one class that it has at each end of a relationship."""
        classes: dict[str, str] = {}
        named: dict[str, str] = {}
        owners: dict[str, str] = {}
        links = []
        for pattern in self.patterns:
            subject, said = pattern["subject"]["var"], pattern["predicate"]["iri"]
            if pattern["kind"] == "type":
                classes.setdefault(subject, pattern["object"]["iri"])
            elif pattern["kind"] == "relationship":
                links.append((subject, said, pattern["object"]["var"]))
            else:
                named[pattern["object"]["var"]] = said
                owners[pattern["object"]["var"]] = subject
        # An end that the query gives no class is of the one that the ontology has there. With
        # none or several, what is there is not known before the answer.
        for source, said, to in links:
            for end, implied in zip((source, to), ends.get(said, (None, None)), strict=True):
                if implied is not None:
                    classes.setdefault(end, implied)

        def listed(those: Iterable[str]) -> str:
            return ", ".join(dict.fromkeys(labels.get(iri) or _local(iri) for iri in those))

        lines = [
            f"Follows {listed([said])}"
            + (f" from {listed([classes[source]])}" if source in classes else "")
            + (f" to {listed([classes[to]])}" if to in classes else "")
            for source, said, to in links
        ]
        # The values in a filter are the instances that the query is for, not its answer.
        for keys, name, count in self._found_by:
            of = classes.get(owners.get(name, ""))
            some = f"{count} {'instance' if count == 1 else 'instances'}"
            some += f" of {listed([of])}" if of else ""
            lines.append(
                f"Only for {some}, named by {listed(keys)}"
                if links
                else f"Looks up {some} by {listed(keys)}"
            )
        if not links and not self._found_by:
            lines.append(f"Lists instances of {listed(classes.values())}")
        if named:
            lines.append(f"Reads {listed(named.values())}")

        new: dict[str, str] = {}
        for name in self.names:
            word = _variable(classes.get(name) or named.get(name) or "node")
            taken = new.values()
            new[name] = next(
                each
                for each in (word, *(f"{word}{n}" for n in range(2, len(self.names) + 2)))
                if each not in taken
            )

        def said_so(part: re.Match[str]) -> str:
            # A text in the query is left as it is.
            return f"?{new.get(part[1], part[1])}" if part[1] else _BREAKS.get(part[0], part[0])

        text = _PARTS.sub(said_so, self.text(limit))
        about = "".join(f"# {' '.join(line.split())}.\n" for line in dict.fromkeys(lines))
        return about + text


# Where a query goes on in a new line for a reader.
_BREAKS = {" WHERE {": "\nWHERE {", "} ORDER BY": "}\nORDER BY"}
# A text or an IRI, a variable with its name, or one of those places.
_PARTS = re.compile(r'"(?:[^"\\]|\\.)*"|<[^<>\s]*>|\?(\w+)| WHERE \{|\} ORDER BY')


def _local(said: str) -> str:
    return re.split(r"[#/:]", said)[-1] or said


def _variable(said: str) -> str:
    """A name for what an IRI names: `partyId` for a property, `customerAccount` for a class."""
    word = re.sub(r"\W+", "_", _local(said), flags=re.ASCII).strip("_")
    if not word or word[0].isdigit():
        return "value"
    start = re.match(r"[A-Z]+(?![a-z])|[A-Z]", word)
    return start[0].lower() + word[start.end() :] if start else word


def union(texts: Sequence[str], names: Iterable[str]) -> str:
    """Several SELECTs as one, each with its own order and limit."""
    branches = "\nUNION ".join(f"{{ {text} }}" for text in texts)
    return f"SELECT {' '.join(f'?{name}' for name in names)} WHERE {{\n{branches}\n}}"


# The most rows that `only_rows` names one by one.
NAMED_ROWS = 500


def only_rows(
    query: str,
    rows: Sequence[Mapping[str, Any]],
    patterns: Iterable[Mapping[str, Any]],
    ranges: Mapping[str, str],
) -> str | None:
    """A query that someone wrote, kept to a value that its rows have, so that it can be asked
    without its LIMIT. It can still find other rows with these values. None, if no value will do."""
    head, close, tail = query.rpartition("}")
    if not close or "#" in tail or not 0 < len(rows) <= NAMED_ROWS:
        return None
    values: dict[str, str] = {}
    entities = set()
    for pattern in patterns:
        entities.add(pattern["subject"].get("var"))
        name = pattern["object"].get("var")
        if name is not None and pattern.get("kind") == "property":
            values[name] = pattern["predicate"].get("iri", "")
        else:
            entities.add(name)
    best: set[str] = set()
    test = None
    for name, property_iri in values.items():
        found = [row.get(name) for row in rows]
        datatype = ranges.get(property_iri)
        if name in entities or not all(
            isinstance(value, (str, int, float)) and fits(value, datatype) for value in found
        ):
            continue
        texts = {literal(value, datatype) for value in found}
        if len(texts) > len(best):
            best, test = texts, f"?{name} IN ({', '.join(sorted(texts))})"
    return f"{head} FILTER({test}) }}{tail}" if test else None
