"""A `ConceptualBackend` over ArangoDB, through the `arango-sparql-py` service.

Everything is asked in SPARQL, in the terms of the ontology, so how the database lays the same
things out does not change the answer. What rows mean as a graph, how a class is identified and
what a class summary shows are the Rust core's to say; here is what to ask, and where to stop.
"""

from __future__ import annotations

import re
import time
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from cgv_backend.adapters.arangodb.queries import Query, one_node, only_rows, union
from cgv_backend.adapters.arangodb.service import SparqlService
from cgv_backend.adapters.arangodb.turtle import Storage, read_turtle
from cgv_backend.adapters.sparql import SEVERAL_CLASSES, fits, iri, selects
from cgv_backend.errors import BackendError
from cgv_backend.identity import mint_conceptual_id
from cgv_backend.projector import (
    SparqlProjection,
    only_these,
    project_sparql_result,
    widen_fabric_query,
)
from cgv_backend.protocol import (
    PERFORMANCE_BUDGETS,
    ClassDef,
    ConceptualActionDef,
    EntityLocator,
    ExpandRequest,
    GraphEdge,
    GraphNode,
    GraphView,
    GraphViewMeta,
    LoadRequest,
    OntologyModel,
    PropertyDef,
    QueryLanguage,
    RefusalInfo,
    SourceRef,
    TruncationInfo,
)
from cgv_backend.summary import Link, class_summary, identity_keys

# Entities named in one query, and how long their keys may be together.
CHUNK = 200
CHUNK_TEXT = 20_000
# For each entity whose incoming relationships are asked for, the service searches its whole
# collection. From this many on it is quicker to go through what the relationships come from.
MANY = 20
# Rows taken from a query that already names its entities.
ROWS = 10_000
# The service counts requests, so several queries go as one, up to this many and this long. Twice
# the length takes the service more than twice the time to translate.
BATCH = 30
BATCH_TEXT = 10_000
# The most requests that one call may make, unless its source says otherwise. The service allows 100
# a minute by default. What is then left out counts as cut off.
REQUESTS = 50
# The most time that the links in a class summary are counted for. A summary without them is of use.
LINKS_MS = 5_000
# In about so many requests, each with its part of that time, so that one relationship with very many
# links does not take the others along.
LINK_REQUESTS = 6

# What cut an answer short, as `meta.truncated` gives it. If there are several, the first is given: a
# higher node limit does not bring what one of the others kept back.
REQUEST_LIMIT, ROW_LIMIT, NODE_LIMIT = REASONS = ("request limit", "row limit", "node limit")


Citation = dict[str, Any]
# What to count: the instances of some classes, or the links by a relationship. Those are the ones
# from a class, or all of them if it names none.
Counted = tuple[list[str], str | None]


@dataclass
class ArangoSource:
    """One database, and how to reach it.

    Without `ontology`, it is read from the Turtle that the service is asked in. Give one to add
    what Turtle does not hold, such as label properties and instance counts.

    `requests` is the most that one call may make of the service. Each holds several queries. The
    service refuses those over its own number a minute, and a call that it refuses shows nothing.

    Each node and edge cites the SPARQL that found it. With `cite_aql` also the AQL that the database
    ran, which tells the reader what its collections and stored fields are called.
    """

    ref: SourceRef
    service: SparqlService
    ontology: OntologyModel | None = None
    requests: int = REQUESTS
    cite_aql: bool = False

    def __post_init__(self) -> None:
        if self.requests < 1:
            raise ValueError("a call needs at least one request")
        # The tenant that the ids name is the one whose records are read.
        self.service = self.service.for_tenant(self.ref.tenant_id)

    def citation(self, sparql: str | None, answer: Mapping[str, Any] | None = None) -> Citation:
        """What a reader is told of a query, and of what the service ran for it."""
        out: Citation = {"sourceId": self.ref.source_id, "kind": "arangodb"}
        if sparql is not None:
            out["sparql"] = sparql
        aql = answer.get("aql") if answer is not None and self.cite_aql else None
        if isinstance(aql, str):
            out |= {"nativeQuery": aql, "nativeLanguage": "AQL"}
        return out


def _chunks(items: Sequence[EntityLocator]) -> Iterator[list[EntityLocator]]:
    chunk: list[EntityLocator] = []
    length = 0
    for item in items:
        size = len(str(item.keys))
        if chunk and (len(chunk) == CHUNK or length + size > CHUNK_TEXT):
            yield chunk
            chunk, length = [], 0
        chunk.append(item)
        length += size
    if chunk:
        yield chunk


class _Schema:
    """What the queries need to know of an ontology."""

    def __init__(self, ontology: OntologyModel, storage: Storage) -> None:
        self.ontology = ontology
        self.storage = storage
        self.classes: dict[str, ClassDef] = {c.iri: c for c in ontology.classes}
        self.properties: dict[str, PropertyDef] = {p.iri: p for p in ontology.properties}
        self._parents: dict[str, list[str]] = {}
        self._children: dict[str, list[str]] = {}
        for edge in ontology.sub_class_edges:
            self._parents.setdefault(edge.sub_class, []).append(edge.super_class)
            self._children.setdefault(edge.super_class, []).append(edge.sub_class)
        self._identity: dict[str, tuple[str, list[str]]] = {}

    @staticmethod
    def _reach(starts: Iterable[str], step: Mapping[str, list[str]]) -> set[str]:
        seen: set[str] = set()
        todo = list(starts)
        while todo:
            current = todo.pop()
            if current not in seen:
                seen.add(current)
                todo.extend(step.get(current, []))
        return seen

    def askable(self, classes: Iterable[str]) -> list[str]:
        """The classes and their subclasses that a query can name."""
        left_out = self.storage.only_a_parent | self.storage.unknown
        found = self._reach(classes, self._children) & self.classes.keys() - left_out
        return sorted(c for c in found if not self.classes[c].abstract)

    def below(self, classes: Iterable[str]) -> list[str]:
        """The classes to ask for to find every instance of these, each by its own class. One that
        only stands for its subclasses has nothing to add."""
        found = self.askable(classes)
        return [
            c for c in found if c not in self.storage.with_subclasses or len(self.askable([c])) == 1
        ]

    def counted(self, class_iri: str) -> list[str]:
        """The classes whose instances together are all of this one's. None if none can be asked."""
        whole = class_iri in self.storage.with_subclasses and class_iri in self.classes
        return [class_iri] if whole else self.below([class_iri])

    def can_follow(self, prop: PropertyDef) -> bool:
        return not prop.unsupported_in_mvp and prop.iri not in self.storage.not_edges

    def stored_inverse(self, prop: PropertyDef) -> PropertyDef | None:
        """A relationship that says the same the other way round, and that the source stores."""
        for other in self.properties.values():
            names = prop.inverse_of == other.iri or other.inverse_of == prop.iri
            if names and other.iri != prop.iri and self.can_follow(other):
                return other
        return None

    def related(self, one: str, other: str) -> bool:
        """Whether an instance of one of the classes can be one of the other by its hierarchy."""
        return other in self._reach([one], self._parents) or one in self._reach(
            [other], self._parents
        )

    def identity(self, class_iri: str) -> tuple[str, list[str]]:
        """The class that ids are minted under, and the keys."""
        if class_iri not in self._identity:
            rule = identity_keys(self.ontology, class_iri)
            self._identity[class_iri] = (rule.root_class, rule.keys)
        return self._identity[class_iri]

    def keys(self, class_iri: str) -> list[str]:
        return self.identity(class_iri)[1]

    def attributes(self, class_iri: str) -> list[str]:
        above = self._reach([class_iri], self._parents)
        return sorted(
            p.iri
            for p in self.ontology.properties
            if p.kind == "datatype" and above.intersection(self.said(p.domain))
        )

    def said(self, classes: list[str]) -> list[str]:
        """A domain or range. One that names no class of the ontology rules none out."""
        return [c for c in classes if c in self.classes] or list(self.classes)

    def connects(self, prop: PropertyDef) -> tuple[list[str], list[str]]:
        return self.said(prop.domain), self.said(prop.range)

    def one_at_each_end(self, prop: PropertyDef) -> tuple[str | None, str | None]:
        """The class at a relationship's start and at its end, where it names just one."""
        domain, range_ = (
            said[0] if len(said) == 1 and said[0] in self.classes else None
            for said in (prop.domain, prop.range)
        )
        return domain, range_

    def ends(self, classes: Iterable[str]) -> list[str]:
        """The classes to ask for to find every instance of these that can be identified."""
        found: set[str] = set()
        for class_iri in classes:
            whole = class_iri in self.storage.with_subclasses and self.keys(class_iri)
            found.update([class_iri] if whole else self.below([class_iri]))
        return sorted(found)

    def asked_as(self, locator: EntityLocator, node: GraphNode | None) -> list[str]:
        """The classes to ask for to find one entity: its own, if a query has already told."""
        own = node.primary_class if node is not None else None
        if own in self.below([own] if own else []) and set(self.keys(own)) == set(locator.keys):
            return [own]
        ends = self.ends([locator.class_iri])
        return [c for c in ends if set(self.keys(c)) == set(locator.keys)]

    def named(self, locator: EntityLocator, wanted: str) -> str:
        """The one class to ask for to find an entity that is to be of the wanted one."""
        for class_iri in (wanted, locator.class_iri):
            ends = self.ends([class_iri]) if class_iri in self.classes else []
            found = [c for c in ends if set(self.keys(c)) == set(locator.keys)]
            if len(found) == 1:
                return found[0]
        raise BackendError("BAD_LOCATOR", SEVERAL_CLASSES)

    def check_class(self, class_iri: str) -> None:
        if class_iri not in self.classes:
            raise BackendError("UNKNOWN_CLASS", f"The ontology has no class {class_iri}.")


@dataclass
class _Asked:
    """A query, the class or relationship it is about, the most rows to take from it, and those
    rows once it has been sent. `reached` is the reason to give if there are more, and `cut` the
    one there is."""

    query: Query
    about: str
    limit: int
    reached: str
    rows: list[dict[str, Any]] = field(default_factory=list)
    cut: str | None = None
    # Of the request that it went with, if the source says what ran. One record for all of a request.
    ran: Citation | None = None


@dataclass
class _Listing:
    """The first instances of a class, in the order of their keys."""

    class_iri: str
    keys: list[tuple[str, str]]
    asked: _Asked

    @property
    def entity(self) -> str:
        """The variable that is the instance."""
        return self.asked.query.names[0]


class _Gathering:
    """The rows of several queries, projected together: what they say of one entity is one node."""

    def __init__(self, source: ArangoSource, schema: _Schema, timeout_ms: int) -> None:
        self._source = source
        self._schema = schema
        self._timeout_ms = timeout_ms
        self._ends = time.monotonic() + timeout_ms / 1000
        self._queries = 0
        self._waiting: list[_Asked] = []
        self._answered: list[_Asked] = []
        self._requests = 0
        # Whether the caller has left out nodes itself.
        self.more = False
        # Whether some of what the caller asked about was not there.
        self.missing = False
        self._refusal: BackendError | None = None
        self._some_answer = False
        # What the source could not be asked about.
        self.unavailable: set[str] = set()
        # What there was no request left for.
        self.unasked: set[str] = set()

    def left_ms(self) -> int:
        left = int((self._ends - time.monotonic()) * 1000)
        if left <= 0:
            raise BackendError(
                "TIMEOUT", f"The source gave no answer within {self._timeout_ms / 1000:g} seconds."
            )
        return left

    def query(self) -> Query:
        self._queries += 1
        return Query(f"q{self._queries}")

    @property
    def cut(self) -> str | None:
        """Why there is more than was taken, if there is."""
        found = {asked.cut for asked in self._answered} | ({NODE_LIMIT} if self.more else set())
        return next((reason for reason in REASONS if reason in found), None)

    def ask(self, query: Query, about: str, limit: int, reached: str = ROW_LIMIT) -> _Asked:
        """Notes a query, to be sent with others."""
        asked = _Asked(query, about, limit, reached)
        self._waiting.append(asked)
        return asked

    def send(self) -> None:
        batch: list[_Asked] = []
        length = 0
        waiting, self._waiting = self._waiting, []
        for asked in waiting:
            size = len(asked.query.text(asked.limit + 1))
            if batch and (len(batch) == BATCH or length + size > BATCH_TEXT):
                self._send_batch(batch)
                batch, length = [], 0
            batch.append(asked)
            length += size
        if batch:
            self._send_batch(batch)
        self._answered.extend(waiting)
        if self._refusal is not None and not self._some_answer:
            raise self._refusal

    def _send_batch(self, batch: list[_Asked]) -> None:
        text = union(
            [asked.query.text(asked.limit + 1) for asked in batch],
            [name for asked in batch for name in asked.query.names],
        )
        left = self.left_ms()
        if self._requests == self._source.requests:
            for asked in batch:
                asked.cut = REQUEST_LIMIT
                self.unasked.add(asked.about)
            return
        self._requests += 1
        capped = False
        try:
            out = self._source.service.execute(text, left)
            capped = bool(out.get("truncated"))
        except BackendError as error:
            if error.code != "SOURCE_REFUSED":
                raise
            if len(batch) == 1:
                self._refusal = error
                self.unavailable.add(batch[0].about)
                return
            out = None
        if out is None or (capped and len(batch) > 1):
            # One of them may be to blame, or the service's own cap fell on all of them together.
            half = len(batch) // 2
            self._send_batch(batch[:half])
            self._send_batch(batch[half:])
            return
        self._some_answer = True
        ran: Citation = self._source.citation(None, out)
        # It is no query of its own beside those that it ran for.
        shared = ran | {"shared": True} if "nativeQuery" in ran else None
        answered = out.get("bindings") or []
        for asked in batch:
            rows = [row for row in answered if asked.query.binds(row)]
            # The service's own cap is one on rows.
            asked.cut = asked.reached if len(rows) > asked.limit else ROW_LIMIT if capped else None
            asked.rows = rows[: asked.limit]
            asked.ran = shared

    def project(self) -> SparqlProjection:
        """The graph of all rows so far."""
        self.send()
        return self._project((asked.query, asked.rows) for asked in self._answered)

    def _project(self, parts: Iterable[tuple[Query, list[dict[str, Any]]]]) -> SparqlProjection:
        rows: list[dict[str, Any]] = []
        patterns: list[dict[str, Any]] = []
        for number, (query, found) in enumerate(parts):
            rows.extend(found)
            patterns.extend(pattern | {"answer": number} for pattern in query.patterns)
        ref = self._source.ref
        return project_sparql_result(
            self._schema.ontology,
            {"bindings": rows, "graph": {"patterns": patterns, "widened": True}},
            tenant_id=ref.tenant_id,
            source_id=ref.source_id,
        )

    def shown(self, ids: Collection[str]) -> SparqlProjection:
        """The part of the graph between some of its nodes, with what ran for it."""
        view = _only(self.project(), ids, self)
        ontology = self._schema.ontology
        labels = {c.iri: c.label for c in ontology.classes if c.label}
        labels |= {p.iri: p.label for p in ontology.properties if p.label}
        ends = {p.iri: self._schema.one_at_each_end(p) for p in ontology.properties}
        ran = [
            [
                self._source.citation(asked.query.shown(asked.limit + 1, labels, ends)),
                *([asked.ran] if asked.ran else []),
            ]
            for asked in self._answered
        ]
        return _cited(view, ran)

    def project_what_fits(self, newest: int) -> SparqlProjection:
        """The graph of all rows so far. If the core finds it too large, the queries after the
        first `newest` give up rows until it is not."""
        view = self.project()
        while view.meta is not None and view.meta.admission_refusal is not None:
            longest = max((len(asked.rows) for asked in self._answered[newest:]), default=0)
            if longest == 0:
                break
            for asked in self._answered[newest:]:
                if len(asked.rows) > longest // 2:
                    asked.rows = asked.rows[: longest // 2]
                    asked.cut = ROW_LIMIT
            view = self.project()
        return view

    def fill(self, newest: int) -> None:
        """Notes that the queries after the first `newest` found more nodes than there is room for.
        A higher node limit brings some of those, also where the rows ran out."""
        self.more = True
        for asked in self._answered[newest:]:
            if asked.cut == ROW_LIMIT:
                asked.cut = NODE_LIMIT

    def sent(self) -> int:
        """How many queries have been answered."""
        return len(self._answered)

    def share(self, listings: list[_Listing], limit: int) -> set[str]:
        """Keeps as many nodes as fit: the same number of rows from the start of every listing, so
        that no class crowds out another. Returns their ids."""

        def taken(counts: list[int]) -> list[list[dict[str, Any]]]:
            """The rows of each listing about the first entities of any. Another class's listing
            may have more to say of an entity, such as its key."""
            shown = {
                row[one.entity]
                for one, count in zip(listings, counts, strict=True)
                for row in one.asked.rows[:count]
            }
            return [[row for row in one.asked.rows if row[one.entity] in shown] for one in listings]

        def ids(counts: list[int]) -> set[str] | None:
            view = self._project(
                (one.asked.query, rows) for one, rows in zip(listings, taken(counts), strict=True)
            )
            refused = view.meta is not None and view.meta.admission_refusal is not None
            return None if refused or len(view.nodes) > limit else {n.id for n in view.nodes}

        self.send()
        held = [len(one.asked.rows) for one in listings]
        low, high = 0, max(held, default=0)
        while low < high:
            middle = (low + high + 1) // 2
            if ids([min(middle, count) for count in held]) is not None:
                low = middle
            else:
                high = middle - 1
        counts = [min(low, count) for count in held]
        chosen = ids(counts) or set()
        for i, count in enumerate(held):
            if counts[i] < count and len(chosen) < limit:
                more = [*counts[:i], counts[i] + 1, *counts[i + 1 :]]
                found = ids(more)
                if found is not None:
                    counts, chosen = more, found
        for one, rows, there in zip(listings, taken(counts), held, strict=True):
            one.asked.rows = rows
            if len(rows) < there:
                one.asked.cut = NODE_LIMIT
        return chosen

    # What to ask.

    def _keyed(self, query: Query, entity: str, class_iri: str) -> list[tuple[str, str]]:
        return [(key, query.value(entity, key)) for key in self._schema.keys(class_iri)]

    def members(self, class_iri: str, limit: int) -> _Listing:
        """The first instances of a class by key, with their properties."""
        query = self.query()
        entity = query.entity()
        query.typed(entity, class_iri)
        # One without its key is still there, and is reported.
        keys = self._schema.keys(class_iri)
        names = [query.value(entity, key, optional=True) for key in keys]
        for attribute in self._single(class_iri):
            if attribute not in keys:
                query.value(entity, attribute, optional=True)
        query.ordered([*names, entity])
        asked = self.ask(query, class_iri, limit, NODE_LIMIT)
        return _Listing(class_iri, list(zip(keys, names, strict=True)), asked)

    def _single(self, class_iri: str) -> list[str]:
        """The properties that do not multiply an entity's rows."""
        many = self._schema.storage.one_to_a_row
        return [a for a in self._schema.attributes(class_iri) if a not in many]

    def _many(self, class_iri: str) -> list[str]:
        many = self._schema.storage.one_to_a_row - set(self._schema.keys(class_iri))
        return [a for a in self._schema.attributes(class_iri) if a in many]

    def details(self, found: Sequence[tuple[EntityLocator, GraphNode | None]]) -> None:
        """The classes and properties of entities that a query about something else came upon."""
        for class_iri in self._schema.below({locator.class_iri for locator, _ in found}):
            keys = self._schema.keys(class_iri)
            if not keys:
                continue
            wanted = [
                locator
                for locator, _ in found
                if self._schema.related(locator.class_iri, class_iri)
                and set(locator.keys) == set(keys)
            ]
            for chunk in _chunks(wanted):
                query = self._named(class_iri, chunk)
                for attribute in self._single(class_iri):
                    if attribute not in keys:
                        query.value(query.names[0], attribute, optional=True)
                self.ask(query, class_iri, ROWS)
                for attribute in self._many(class_iri):
                    query = self._named(class_iri, chunk)
                    query.value(query.names[0], attribute)
                    self.ask(query, attribute, ROWS)

    def _named(self, class_iri: str, chunk: list[EntityLocator]) -> Query:
        """A query for some instances of a class. Its first variable is the instance."""
        query = self.query()
        entity = query.entity()
        query.typed(entity, class_iri)
        names = self._keyed(query, entity, class_iri)
        query.one_of(names, [found.keys for found in chunk], self._schema.storage.ranges)
        return query

    def _far(self, query: Query, entity: str, ends: list[str]) -> None:
        """What identifies the far end of a relationship, which is one of the classes `ends`."""
        names: dict[str, str] = {}
        for end in ends:
            # One that has no key is not asked about again, so take what there is to know now.
            for wanted in self._schema.keys(end) or self._single(end):
                if wanted not in names:
                    names[wanted] = query.value(entity, wanted, optional=True)
        query.ordered([*names.values(), entity])

    def follow(self, listings: list[_Listing]) -> None:
        """The relationships between the instances of some listings, and the properties of theirs
        that have several values. The listings already say what each instance is."""
        shown = {row[one.entity] for one in listings for row in one.asked.rows}
        asked: list[tuple[_Asked, list[str]]] = []
        for one in listings:
            if not one.asked.rows:
                continue
            for prop in self._schema.ontology.properties:
                if prop.kind != "object":
                    continue
                domain, _ = self._schema.connects(prop)
                if not any(self._schema.related(one.class_iri, d) for d in domain):
                    continue
                if not self._schema.can_follow(prop):
                    self.unavailable.add(prop.iri)
                    continue
                query, keys = self._again(one)
                source, target = query.names[0], query.entity()
                query.linked(source, prop.iri, target)
                query.ordered([*keys, source, target])
                asked.append((self.ask(query, prop.iri, ROWS), [source, target]))
            for attribute in self._many(one.class_iri):
                query, keys = self._again(one)
                query.value(query.names[0], attribute)
                query.ordered([*keys, query.names[0]])
                asked.append((self.ask(query, attribute, ROWS), [query.names[0]]))
        self.send()
        for given, ends in asked:
            if given.cut and given.rows:
                # In the order of the listing, so past its last instance nothing is missing.
                given.cut = given.cut if given.rows[-1].get(ends[0]) in shown else None
            given.rows = [row for row in given.rows if all(row.get(end) in shown for end in ends)]

    def _again(self, listing: _Listing) -> tuple[Query, list[str]]:
        """A query for the instances of a listing, and as few others as can be said cheaply. Its
        first variable is the instance, and the others are the keys."""
        query = self.query()
        entity = query.entity()
        query.typed(entity, listing.class_iri)
        keys = [(key, query.value(entity, key, optional=True)) for key, _ in listing.keys]
        last = {key: listing.asked.rows[-1].get(name) for key, name in listing.keys}
        ranges = self._schema.storage.ranges
        plain = all(
            value is None or (isinstance(value, (str, int, float)) and fits(value, ranges.get(key)))
            for key, value in last.items()
        )
        if keys and plain and listing.asked.cut:
            query.up_to(keys, last, ranges)
        return query, [name for _, name in keys]

    def neighbours(
        self,
        class_iri: str,
        seeds: Sequence[EntityLocator],
        prop: PropertyDef,
        limit: int,
        *,
        outward: bool,
    ) -> None:
        """What the seeds, all of `class_iri`, are linked to.

        A class at both ends makes the service compare all of the one with all of the other. So
        the far end's class is left out where the ontology names just one there that has a key,
        since the core then knows it.
        """
        schema = self._schema
        near, far = schema.connects(prop) if outward else schema.connects(prop)[::-1]
        ends = schema.ends(far)
        # Rows are pairs, in the order of their far ends. So many hold at least `limit` of those.
        pairs = limit * min(len(seeds), CHUNK)
        # At just as many, a higher limit does not bring more.
        rows, reached = (pairs, NODE_LIMIT) if pairs < ROWS else (ROWS, ROW_LIMIT)
        near_said, far_said = (prop.domain, prop.range)[:: 1 if outward else -1]
        implied = far_said == far and len(far) == 1 and bool(schema.keys(far[0]))
        if not outward and len(seeds) >= MANY:
            for chunk in _chunks(seeds):
                for end in ends:
                    query = self.query()
                    source, seed = query.entity(), query.entity()
                    query.typed(source, end)
                    query.linked(source, prop.iri, seed)
                    if near_said != near or len(near) > 1:
                        query.typed(seed, class_iri)
                    names = self._keyed(query, seed, class_iri)
                    query.one_of(names, [found.keys for found in chunk], schema.storage.ranges)
                    self._far(query, source, [end])
                    self.ask(query, prop.iri, rows, reached)
            return
        for chunk in _chunks(seeds):
            for asked_for in [None] if implied else ends:
                query = self._named(class_iri, chunk)
                seed, other = query.names[0], query.entity()
                query.linked(*((seed, prop.iri, other) if outward else (other, prop.iri, seed)))
                if asked_for is not None:
                    query.typed(other, asked_for)
                self._far(query, other, ends if asked_for is None else [asked_for])
                self.ask(query, prop.iri, rows, reached)


def _lacks(result: Mapping[str, Any], rows: Sequence[Mapping[str, Any]]) -> bool:
    """Whether the service cut a graph run short, in no order, before all of these rows."""
    if not result.get("truncated"):
        return False
    names = sorted({name for row in rows for name in row})
    held = {repr([row.get(name) for name in names]) for row in result.get("bindings") or []}
    return any(repr([row.get(name) for name in names]) not in held for row in rows)


def _only(view: SparqlProjection, ids: Collection[str], gathering: _Gathering) -> SparqlProjection:
    """The part of a view between some of its nodes, whether there is more, and what the source
    could not be asked about."""
    nodes = only_these(view.nodes, ids)
    kept = {node.id for node in nodes}
    edges = [edge for edge in view.edges if edge.source in kept and edge.target in kept]
    meta = view.meta or GraphViewMeta()
    if gathering.cut:
        # How many there are is not known: the queries stopped there.
        cut = TruncationInfo(shown=len(nodes), reason=gathering.cut)
        meta = meta.model_copy(update={"truncated": cut})
    report = view.report.model_copy(update={"unasked": sorted(gathering.unasked)})
    if gathering.unavailable or gathering.missing:
        meta = meta.model_copy(update={"partial": True})
        report = report.model_copy(update={"unavailable": sorted(gathering.unavailable)})
    return view.model_copy(update={"nodes": nodes, "edges": edges, "meta": meta, "report": report})


def _cited(view: SparqlProjection, ran: Sequence[Sequence[Citation]]) -> SparqlProjection:
    """A view whose nodes and edges cite the answers they are in by number, with what ran for those.
    What ran for nothing that is shown is left out."""
    citations: list[Citation] = []
    places: dict[int, int] = {}

    def place(record: Citation) -> int:
        if id(record) not in places:
            places[id(record)] = len(citations)
            citations.append(record)
        return places[id(record)]

    elements: list[GraphNode | GraphEdge] = [*view.nodes, *view.edges]
    for element in elements:
        if element.provenance is not None and element.provenance.cites:
            cites = element.provenance.cites
            gave = element.provenance.gave or [{}] * len(cites)
            own: dict[int, dict[str, Any]] = {}
            for number, given in zip(cites, gave, strict=True):
                for record in ran[number]:
                    # What the service ran can be for several queries, so only those say what they gave.
                    own.setdefault(place(record), given if "sparql" in record else {})
            element.provenance.cites = sorted(own)
            if element.provenance.gave is not None:
                element.provenance.gave = [own[each] for each in sorted(own)]
    return view.model_copy(update={"citations": citations})


class ArangoSparqlBackend:
    """See the module. Nodes come back in the order of their conceptual ids."""

    def __init__(self, sources: Iterable[ArangoSource]) -> None:
        self._sources: dict[tuple[str, str | None], ArangoSource] = {}
        for source in sources:
            key = (source.ref.source_id, source.ref.tenant_id)
            if key in self._sources:
                raise ValueError(f"two sources are {source.ref.source_id} for the same tenant")
            self._sources[key] = source
        self._schemas: dict[tuple[str, str | None], _Schema] = {}

    def supported_query_languages(self) -> list[QueryLanguage]:
        return ["sparql"]

    def list_sources(self) -> list[SourceRef]:
        return [source.ref for source in self._sources.values()]

    def _source(self, ref: SourceRef) -> ArangoSource:
        source = self._sources.get((ref.source_id, ref.tenant_id))
        if source is None:
            raise BackendError("UNKNOWN_SOURCE", f"There is no source {ref.source_id}.")
        return source

    def _schema(self, source: ArangoSource, timeout_ms: int) -> _Schema:
        key = (source.ref.source_id, source.ref.tenant_id)
        if key not in self._schemas:
            read, storage = read_turtle(source.service.turtle(timeout_ms), source.ref.ontology_ref)
            self._schemas[key] = _Schema(source.ontology or read, storage)
        return self._schemas[key]

    def _gather(self, ref: SourceRef, timeout_ms: int) -> tuple[_Schema, _Gathering]:
        source = self._source(ref)
        started = time.monotonic()
        schema = self._schema(source, timeout_ms)
        spent = int((time.monotonic() - started) * 1000)
        return schema, _Gathering(source, schema, max(timeout_ms - spent, 1))

    def get_ontology(self, source: SourceRef) -> OntologyModel:
        timeout_ms = PERFORMANCE_BUDGETS["default_query_timeout_ms"]
        return self._schema(self._source(source), timeout_ms).ontology

    def load_subgraph(self, source: SourceRef, request: LoadRequest) -> GraphView:
        schema, gathering = self._gather(source, request.timeout_ms)
        for class_iri in request.class_iris or []:
            schema.check_class(class_iri)
        if request.abstraction_level == "classSummary":
            return self._summary(self._source(source), schema, gathering, request.class_iris)

        classes = list(schema.classes) if request.class_iris is None else request.class_iris
        gathering.unavailable.update(schema.storage.unknown.intersection(classes))
        listings = [gathering.members(c, request.limit) for c in schema.below(classes)]
        chosen = gathering.share(listings, request.limit)
        gathering.follow(listings)
        return gathering.shown(chosen)

    def _summary(
        self,
        source: ArangoSource,
        schema: _Schema,
        gathering: _Gathering,
        class_iris: list[str] | None,
    ) -> GraphView:
        only = None if class_iris is None else set(class_iris)
        uncounted = [
            c.iri
            for c in schema.ontology.classes
            if (only is None or c.iri in only)
            and c.instance_count is None
            and schema.counted(c.iri)
        ]
        wanted: dict[str, Counted] = {c: (schema.counted(c), None) for c in uncounted}
        counts, refusal, sent = self._counts(source, wanted, source.requests, gathering.left_ms)
        if refusal is not None and not counts and len(uncounted) == len(only or schema.classes):
            raise refusal
        classes = [
            c.model_copy(update={"instance_count": counts[c.iri]}) if c.iri in counts else c
            for c in schema.ontology.classes
        ]
        ontology = schema.ontology.model_copy(update={"classes": classes})
        view = class_summary(ontology, only)
        ends = time.monotonic() + LINKS_MS / 1000

        def left_ms() -> int:
            left = min(gathering.left_ms(), int((ends - time.monotonic()) * 1000))
            if left <= 0:
                raise BackendError("TIMEOUT", "The links took too long to count.")
            return left

        # The classes are what was asked for. They are shown with the counts that there was time for.
        links = self._links(schema, view)
        most = source.requests - sent
        found, _, _ = self._counts(source, links, most, left_ms, parts=LINK_REQUESTS)
        return class_summary(ontology, only, found) if found else view

    @staticmethod
    def _links(schema: _Schema, view: GraphView) -> dict[Link, Counted]:
        """How to count the links that each edge of a summary stands for.

        A link is followed from the class at one end. To check the class at the other as well makes
        the database compare every link with every instance of it, so an edge of a relationship to
        several classes is not counted. Nor is one from a class among several that can only be asked
        for by its subclasses: a link from an instance of two of those would count twice. Where the
        source stores the inverse of what is drawn, that is what is counted.
        """
        out: dict[Link, Counted] = {}
        for edge in view.edges:
            drawn = schema.properties.get(edge.property or "")
            if drawn is None:
                continue
            near, far = schema.connects(drawn)
            start, end, stored = edge.source, edge.target, drawn
            if not schema.can_follow(drawn):
                other = schema.stored_inverse(drawn)
                if other is None:
                    continue
                # What the inverse does not say of its ends, this one says.
                ends = schema.connects(other)
                near, far = ends[0] or far, ends[1] or near
                start, end, stored = end, start, other
            starts = schema.counted(start)
            if far != [end] or not starts:
                continue
            if near == [start]:
                # All links by it are from this class.
                starts = []
            elif len(starts) > 1:
                continue
            out[drawn.iri, edge.source, edge.target] = (starts, stored.iri)
        return out

    @staticmethod
    def _counts[K](
        source: ArangoSource,
        asked: Mapping[K, Counted],
        most: int,
        left_ms: Callable[[], int],
        *,
        parts: int | None = None,
    ) -> tuple[dict[K, int], BackendError | None, int]:
        """How many there are of each, for those that the source can count, in at most so many
        requests. With a refusal that it gave, if any, and how many requests it took. With
        `parts` it goes in that many requests, each in its part of the time: one that takes too long
        is left out, and a failure ends the counting with the counts until then. Without, it is
        raised."""
        counts: dict[K, int] = {}
        refusal: BackendError | None = None
        keys = list(asked)
        size = BATCH if parts is None else min(BATCH, -(-len(keys) // parts) or 1)
        batches = [keys[i : i + size] for i in range(0, len(keys), size)]
        sent = 0
        while batches and sent < most:
            try:
                time_ms = left_ms()
            except BackendError:
                if parts is None:
                    raise
                break
            if parts is not None:
                time_ms = max(time_ms // len(batches), 1)
            sent += 1
            batch = batches.pop(0)
            try:
                counts |= ArangoSparqlBackend._count(source, {k: asked[k] for k in batch}, time_ms)
            except BackendError as error:
                if error.code != "SOURCE_REFUSED":
                    if parts is None:
                        raise
                    if error.code == "TIMEOUT":
                        continue
                    break
                refusal = error
                if len(batch) > 1:
                    # The database has no place for one of them. Its count stays unknown, and the
                    # summary says so.
                    half = len(batch) // 2
                    batches += [batch[:half], batch[half:]]
        return counts, refusal, sent

    @staticmethod
    def _count[K](
        source: ArangoSource, asked: Mapping[K, Counted], timeout_ms: int
    ) -> dict[K, int]:
        names = [f"n{i}" for i in range(len(asked))]

        def of(i: int, classes: list[str], property_iri: str | None) -> str:
            # A class that is stored by itself is counted with its subclasses, as it is loaded.
            typed = [f"?e{i} a {iri(c)}" for c in classes]
            if property_iri is None:
                parts = " UNION ".join(f"{{ {each} }}" for each in typed)
                return f"SELECT (COUNT(DISTINCT ?e{i}) AS ?n{i}) WHERE {{ {parts} }}"
            link = f"?e{i} {iri(property_iri)} ?to{i}"
            return f"SELECT (COUNT(?e{i}) AS ?n{i}) WHERE {{ {' . '.join([*typed, link])} }}"

        text = union([of(i, *what) for i, what in enumerate(asked.values())], names)
        rows = source.service.execute(text, timeout_ms).get("bindings") or []
        counts = {}
        for name, key in zip(names, asked, strict=True):
            count = next((row[name] for row in rows if row.get(name) is not None), None)
            if not isinstance(count, int):
                raise BackendError("SOURCE_UNREADABLE", "The source's answer could not be read.")
            counts[key] = count
        return counts

    @staticmethod
    def _mint(schema: _Schema, locator: EntityLocator, tenant_id: str | None) -> tuple[str, str]:
        root, keys = schema.identity(locator.class_iri)
        return mint_conceptual_id(root, keys, locator.keys, tenant_id=tenant_id)

    def _checked(self, ref: SourceRef, schema: _Schema, locator: EntityLocator) -> str:
        """The id of an entity that a query can name."""
        schema.check_class(locator.class_iri)
        minted, kind = self._mint(schema, locator, ref.tenant_id)
        elsewhere = locator.source_id not in (None, ref.source_id)
        keys = schema.keys(locator.class_iri)
        if elsewhere or kind != "canonical" or set(locator.keys) != set(keys):
            raise BackendError(
                "BAD_LOCATOR", f"A locator does not name one {locator.class_iri} here."
            )
        return minted

    def _seeds(self, ref: SourceRef, schema: _Schema, request: ExpandRequest) -> set[str]:
        """The ids of the seeds, which must be ones that a query can name."""
        ids = {self._checked(ref, schema, locator) for locator in request.seeds}
        if set(request.seed_ids) - ids:
            raise BackendError(
                "SEED_WITHOUT_LOCATOR",
                "This source finds a node by its locator. One of the nodes came without.",
            )
        return ids

    @staticmethod
    def _followed(schema: _Schema, wanted: list[str] | None) -> list[PropertyDef]:
        objects = [p for p in schema.ontology.properties if p.kind == "object"]
        if wanted is None:
            return objects
        for property_iri in wanted:
            prop = schema.properties.get(property_iri)
            if prop is None or prop.kind != "object":
                raise BackendError(
                    "UNKNOWN_PROPERTY", f"The ontology has no relationship {property_iri}."
                )
            if not schema.can_follow(prop):
                raise BackendError(
                    "UNSUPPORTED_PROPERTY",
                    f"The source does not store {property_iri} as edges, so it cannot be followed.",
                )
        return [p for p in objects if p.iri in wanted]

    def expand_nodes(self, source: SourceRef, request: ExpandRequest) -> GraphView:
        """The seeds and their neighbours. Past the limit, the nearest ones stay."""
        if request.order_by is not None:
            raise BackendError(
                "ORDER_BY_UNSUPPORTED", "This source orders neighbours by their keys only."
            )
        schema, gathering = self._gather(source, request.timeout_ms)
        seeds = self._seeds(self._source(source).ref, schema, request)
        followed = self._followed(schema, request.property_iris)
        chosen: set[str] = set()
        frontier: list[tuple[EntityLocator, GraphNode | None]] = [(s, None) for s in request.seeds]
        gathering.details(frontier)
        known = {node.id: node for node in gathering.project().nodes}
        root = {id(s): self._mint(schema, s, source.tenant_id)[0] for s in request.seeds}
        frontier = [(s, known.get(root[id(s)])) for s in request.seeds]
        if not seeds & known.keys():
            if gathering.unasked:
                # Not known to be gone: there was no request left to ask for it.
                return gathering.shown([])
            raise BackendError("NODE_NOT_FOUND", "The source does not have this node any more.")
        gathering.missing = not seeds <= known.keys()
        for _ in range(request.hops):
            before = gathering.sent()
            located: dict[str, list[EntityLocator]] = {}
            for locator, node in frontier:
                for class_iri in schema.asked_as(locator, node):
                    located.setdefault(class_iri, []).append(locator)
            for class_iri, there in sorted(located.items()):
                for prop in followed:
                    for outward in (True, False):
                        if request.direction == ("in" if outward else "out"):
                            continue
                        near = schema.connects(prop)[0 if outward else 1]
                        if not any(schema.related(class_iri, c) for c in near):
                            continue
                        if not schema.can_follow(prop):
                            gathering.unavailable.add(prop.iri)
                            continue
                        gathering.neighbours(class_iri, there, prop, request.limit, outward=outward)
            nodes = gathering.project_what_fits(before).nodes
            new = [node for node in nodes if node.id not in seeds and node.id not in chosen]
            room = request.limit - len(chosen)
            if len(new) > room:
                gathering.fill(before)
            taken = {node.id for node in new[:room]}
            chosen |= taken
            found = [(n.locator, n) for n in new[:room] if n.locator is not None]
            if not found:
                break
            gathering.details(found)
            known = {node.id: node for node in gathering.project().nodes}
            frontier = [(locator, known.get(node.id)) for locator, node in found]
            if gathering.more:
                break
        return gathering.shown(seeds | chosen)

    def execute_query(
        self,
        source: SourceRef,
        language: QueryLanguage,
        query: str,
        params: dict[str, Any],
        *,
        limit: int = 200,
        timeout_ms: int = 15_000,
    ) -> GraphView:
        if language != "sparql":
            raise BackendError("UNSUPPORTED_LANGUAGE", "This source is asked in SPARQL only.")
        if not selects(query):
            raise BackendError("BAD_QUERY", "Only the answer to a SELECT query can be drawn.")
        asked = self._source(source)
        schema, gathering = self._gather(source, timeout_ms)

        def run(text: str, *, graph: bool) -> dict[str, Any]:
            try:
                left = gathering.left_ms()
                return asked.service.execute(text, left, graph=graph, params=params)
            except BackendError as error:
                raise asked.service.wrong(error) from error

        rows = None
        if re.search(r"\b(LIMIT|OFFSET)\b", query, re.IGNORECASE):
            # A `graph` run drops these. Only what is behind the rows of the answer is drawn.
            rows = run(query, graph=False).get("bindings") or []
        result = run(query, graph=True)
        lacking = rows is not None and _lacks(result, rows)
        if rows and lacking:
            patterns = (result.get("graph") or {}).get("patterns") or []
            fewer = only_rows(query, rows, patterns, schema.storage.ranges)
            if fewer is not None:
                try:
                    again = run(fewer, graph=True)
                except BackendError as error:
                    if error.code not in {"BAD_QUERY", "SOURCE_REFUSED"}:
                        raise
                else:
                    result, lacking = again, _lacks(again, rows)
        ran = [[asked.citation(query, result)]]
        if shape := result.get("graph"):
            patterns = [pattern | {"answer": 0} for pattern in shape.get("patterns") or []]
            result = result | {"graph": shape | {"patterns": patterns}}
        view = project_sparql_result(
            schema.ontology,
            result,
            rows=rows,
            tenant_id=asked.ref.tenant_id,
            source_id=asked.ref.source_id,
        )
        if lacking:
            refusal = RefusalInfo(
                code="TOO_MANY_ROWS",
                message="This query matches too much to draw the rows of its answer.",
            )
            meta = GraphViewMeta(refusal=refusal, seedless=True)
            return view.model_copy(update={"nodes": [], "edges": [], "meta": meta})
        if len(view.nodes) > limit:
            gathering.more = True
            view = _only(view, {node.id for node in view.nodes[:limit]}, gathering)
        return _cited(view, ran)

    def node_pattern(
        self, source: SourceRef, locator: EntityLocator, class_iri: str, *, timeout_ms: int = 15_000
    ) -> str:
        asked = self._source(source)
        schema = self._schema(asked, timeout_ms)
        self._checked(asked.ref, schema, locator)
        if class_iri in schema.classes and not schema.related(locator.class_iri, class_iri):
            raise BackendError("BAD_LOCATOR", f"A locator does not name one {class_iri} here.")
        return one_node(schema.named(locator, class_iri), locator.keys, schema.storage.ranges)

    def with_keys(self, source: SourceRef, query: str, nodes: list[str]) -> str:
        # One that cannot be read runs as it is. What it lacks is told with its answer.
        return widen_fabric_query(self.get_ontology(source), query, nodes=nodes).sparql

    def list_actions(self, source: SourceRef) -> list[ConceptualActionDef]:
        self._source(source)
        return []

    def execute_action(
        self,
        source: SourceRef,
        action_id: str,
        selection: list[str],
        params: dict[str, Any] | None = None,
    ) -> GraphView:
        raise BackendError("UNKNOWN_ACTION", f"This source has no action {action_id}.")
