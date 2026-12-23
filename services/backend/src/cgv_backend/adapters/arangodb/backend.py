"""A `ConceptualBackend` over ArangoDB, through the `arango-sparql-py` service.

Everything is asked in SPARQL, in the terms of the ontology, so how the database lays the same
things out does not change the answer. What rows mean as a graph, how a class is identified and
what a class summary shows are the Rust core's to say; here is what to ask, and where to stop.
"""

from __future__ import annotations

import time
from collections.abc import Collection, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from cgv_backend.adapters.arangodb.queries import Query, iri, union
from cgv_backend.adapters.arangodb.service import SparqlService
from cgv_backend.adapters.arangodb.turtle import ontology_from_turtle
from cgv_backend.errors import BackendError
from cgv_backend.identity import mint_conceptual_id
from cgv_backend.projector import SparqlProjection, project_sparql_result
from cgv_backend.protocol import (
    PERFORMANCE_BUDGETS,
    ClassDef,
    ConceptualActionDef,
    EntityLocator,
    ExpandRequest,
    GraphNode,
    GraphView,
    GraphViewMeta,
    LoadRequest,
    OntologyModel,
    PropertyDef,
    QueryLanguage,
    SourceRef,
    TruncationInfo,
)
from cgv_backend.summary import class_summary, identity_keys

# Entities named in one query, and how long their keys may be together.
CHUNK = 200
CHUNK_TEXT = 20_000
# For each entity whose incoming relationships are asked for, the service searches its whole
# collection. From this many on it is quicker to go through what the relationships come from.
MANY = 20
# Rows taken from a query that already names its entities.
ROWS = 10_000
# The service counts requests, so several queries go as one, up to this many and this long. It
# takes 100,000 characters, and translates a long one slowly.
BATCH = 10
BATCH_TEXT = 40_000


@dataclass
class ArangoSource:
    """One database, and how to reach it.

    Without `ontology`, it is read from the Turtle that the service is asked in. Give one to add
    what Turtle does not hold, such as label properties and instance counts.
    """

    ref: SourceRef
    service: SparqlService
    ontology: OntologyModel | None = None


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

    def __init__(self, ontology: OntologyModel) -> None:
        self.ontology = ontology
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

    def below(self, classes: Iterable[str]) -> list[str]:
        """The classes and their subclasses that can have instances."""
        found = self._reach(classes, self._children)
        return sorted(c for c in found if c in self.classes and not self.classes[c].abstract)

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

    def ranges(self) -> dict[str, str]:
        return {p.iri: p.range[0] for p in self.ontology.properties if len(p.range) == 1}

    def ends(self, class_iri: str) -> list[str]:
        """The classes to ask for at the far end of a relationship that names `class_iri`. If
        that class has no key, its subclasses may, and then their instances can be identified."""
        if class_iri not in self.classes:
            return []
        below = self.below([class_iri])
        if self.keys(class_iri) and class_iri in below:
            return [class_iri]
        return [c for c in below if c == class_iri or self.keys(c)]

    def check_class(self, class_iri: str) -> None:
        if class_iri not in self.classes:
            raise BackendError("UNKNOWN_CLASS", f"The ontology has no class {class_iri}.")


@dataclass
class _Asked:
    """A query, the most rows to take from it, and those rows once it has been sent."""

    query: Query
    limit: int
    rows: list[dict[str, Any]] = field(default_factory=list)
    cut: bool = False


@dataclass
class _Listing:
    """The first instances of a class, in the order of their keys."""

    class_iri: str
    keys: list[tuple[str, str]]
    asked: _Asked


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
    def cut(self) -> bool:
        """Whether a query had more rows than were taken."""
        return any(asked.cut for asked in self._answered)

    def ask(self, query: Query, limit: int) -> _Asked:
        """Notes a query, to be sent with others."""
        asked = _Asked(query, limit)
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

    def _send_batch(self, batch: list[_Asked]) -> None:
        text = union(
            [asked.query.text(asked.limit + 1) for asked in batch],
            [name for asked in batch for name in asked.query.names],
        )
        out = self._source.service.execute(text, self.left_ms())
        capped = bool(out.get("truncated"))
        if capped and len(batch) > 1:
            # The service's own cap fell on all of them together. One by one they may fit.
            for asked in batch:
                self._send_batch([asked])
            return
        answered = out.get("bindings") or []
        for asked in batch:
            rows = [row for row in answered if asked.query.binds(row)]
            asked.cut = capped or len(rows) > asked.limit
            asked.rows = rows[: asked.limit]

    def project(self, taken: Iterable[tuple[_Asked, int]] | None = None) -> SparqlProjection:
        """The graph of all rows so far, or only of the first ones of some queries."""
        self.send()
        parts = taken if taken is not None else [(a, len(a.rows)) for a in self._answered]
        rows: list[dict[str, Any]] = []
        patterns: list[dict[str, Any]] = []
        for asked, count in parts:
            rows.extend(asked.rows[:count])
            patterns.extend(asked.query.patterns)
        ref = self._source.ref
        return project_sparql_result(
            self._schema.ontology,
            {"bindings": rows, "graph": {"patterns": patterns, "widened": True}},
            tenant_id=ref.tenant_id,
            source_id=ref.source_id,
        )

    def share(self, listings: list[_Listing], limit: int) -> tuple[set[str], list[int]]:
        """As many nodes as fit: the same number of rows from the start of every listing, so that
        no class crowds out another. Returns their ids and the rows taken of each."""

        def ids(counts: list[int]) -> set[str]:
            parts = [(one.asked, count) for one, count in zip(listings, counts, strict=True)]
            return {node.id for node in self.project(parts).nodes}

        self.send()
        held = [len(one.asked.rows) for one in listings]
        low, high = 0, max(held, default=0)
        while low < high:
            middle = (low + high + 1) // 2
            if len(ids([min(middle, count) for count in held])) <= limit:
                low = middle
            else:
                high = middle - 1
        counts = [min(low, count) for count in held]
        chosen = ids(counts)
        for i, count in enumerate(held):
            if counts[i] < count and len(chosen) < limit:
                more = [*counts[:i], counts[i] + 1, *counts[i + 1 :]]
                found = ids(more)
                if len(found) <= limit:
                    counts, chosen = more, found
        return chosen, counts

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
        for attribute in self._schema.attributes(class_iri):
            if attribute not in keys:
                query.value(entity, attribute, optional=True)
        query.ordered([*names, entity])
        return _Listing(class_iri, list(zip(keys, names, strict=True)), self.ask(query, limit))

    def details(self, located: Sequence[EntityLocator]) -> None:
        """The classes and properties of entities that a query about something else came upon."""
        for class_iri in self._schema.below({locator.class_iri for locator in located}):
            keys = self._schema.keys(class_iri)
            if not keys:
                continue
            wanted = [
                locator
                for locator in located
                if self._schema.related(locator.class_iri, class_iri)
                and set(locator.keys) == set(keys)
            ]
            for chunk in _chunks(wanted):
                query = self.query()
                entity = query.entity()
                query.typed(entity, class_iri)
                names = self._keyed(query, entity, class_iri)
                query.one_of(names, [found.keys for found in chunk], self._schema.ranges())
                for attribute in self._schema.attributes(class_iri):
                    if attribute not in keys:
                        query.value(entity, attribute, optional=True)
                self.ask(query, ROWS)

    def _far(self, query: Query, entity: str, classes: Iterable[str]) -> dict[str, str]:
        """What identifies the far end of a relationship: its keys, with their variables.

        Its class is left out of the query. The ontology's domain and range say it already, and
        with a class at both ends the service compares all of the one with all of the other.
        """
        names: dict[str, str] = {}
        ends = sorted({end for class_iri in classes for end in self._schema.ends(class_iri)})
        for end in ends:
            # One that has no key is not asked about again, so take what there is to know now.
            for wanted in self._schema.keys(end) or self._schema.attributes(end):
                if wanted not in names:
                    names[wanted] = query.value(entity, wanted, optional=True)
        query.ordered([*names.values(), entity])
        return names

    def links_from(self, listing: _Listing, count: int) -> None:
        """The relationships that lead out from the first `count` of a listing."""
        if count == 0:
            return
        rows = listing.asked.rows
        last = {key: rows[count - 1].get(name) for key, name in listing.keys}
        everything = count == len(rows) and not listing.asked.cut
        plain = all(value is None or isinstance(value, (str, int, float)) for value in last.values())
        for prop in self._schema.ontology.properties:
            if prop.kind != "object":
                continue
            domain, target_classes = self._schema.connects(prop)
            if not any(self._schema.related(listing.class_iri, d) for d in domain):
                continue
            query = self.query()
            source, target = query.entity(), query.entity()
            query.typed(source, listing.class_iri)
            keys = [(key, query.value(source, key, optional=True)) for key, _ in listing.keys]
            query.linked(source, prop.iri, target)
            if keys and plain and not everything:
                query.up_to(keys, last, self._schema.ranges())
            self._far(query, target, target_classes)
            self.ask(query, ROWS)

    def neighbours(
        self,
        class_iri: str,
        seeds: Sequence[EntityLocator],
        prop: PropertyDef,
        limit: int,
        *,
        outward: bool,
    ) -> None:
        ranges = self._schema.ranges()
        domain, target_classes = self._schema.connects(prop)
        if not outward and len(seeds) >= MANY:
            ends = sorted({end for d in domain for end in self._schema.ends(d)})
            for chunk in _chunks(seeds):
                for end in ends:
                    query = self.query()
                    far, seed = query.entity(), query.entity()
                    query.typed(far, end)
                    query.linked(far, prop.iri, seed)
                    near = self._keyed(query, seed, class_iri)
                    query.one_of(near, [found.keys for found in chunk], ranges)
                    self._far(query, far, [end])
                    self.ask(query, limit)
            return
        for chunk in _chunks(seeds):
            query = self.query()
            seed, far = query.entity(), query.entity()
            query.typed(seed, class_iri)
            near = self._keyed(query, seed, class_iri)
            query.one_of(near, [found.keys for found in chunk], ranges)
            query.linked(*((seed, prop.iri, far) if outward else (far, prop.iri, seed)))
            self._far(query, far, target_classes if outward else domain)
            self.ask(query, limit)


def _by_class(locators: Iterable[EntityLocator]) -> dict[str, list[EntityLocator]]:
    groups: dict[str, list[EntityLocator]] = {}
    for locator in locators:
        groups.setdefault(locator.class_iri, []).append(locator)
    return dict(sorted(groups.items()))


def _only(view: SparqlProjection, ids: Collection[str], *, cut: bool) -> SparqlProjection:
    """The part of a view between some of its nodes, and whether there is more."""
    nodes = [node for node in view.nodes if node.id in ids]
    kept = {node.id for node in nodes}
    edges = [edge for edge in view.edges if edge.source in kept and edge.target in kept]
    meta = view.meta or GraphViewMeta()
    if cut:
        # How many there are is not known: the queries stopped there.
        meta = meta.model_copy(
            update={"truncated": TruncationInfo(shown=len(nodes), reason="node limit")}
        )
    return view.model_copy(update={"nodes": nodes, "edges": edges, "meta": meta})


class ArangoSparqlBackend:
    """See the module. Nodes come back in the order of their conceptual ids."""

    def __init__(self, sources: Iterable[ArangoSource]) -> None:
        self._sources = {source.ref.source_id: source for source in sources}
        self._schemas: dict[str, _Schema] = {}

    def supported_query_languages(self) -> list[QueryLanguage]:
        return ["sparql"]

    def list_sources(self) -> list[SourceRef]:
        return [source.ref for source in self._sources.values()]

    def _source(self, ref: SourceRef) -> ArangoSource:
        source = self._sources.get(ref.source_id)
        if source is None:
            raise BackendError("UNKNOWN_SOURCE", f"There is no source {ref.source_id}.")
        return source

    def _schema(self, source: ArangoSource, timeout_ms: int) -> _Schema:
        key = source.ref.source_id
        if key not in self._schemas:
            ontology = source.ontology or ontology_from_turtle(
                source.service.turtle(timeout_ms), source.ref.ontology_ref
            )
            self._schemas[key] = _Schema(ontology)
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

        classes = schema.classes if request.class_iris is None else request.class_iris
        listings = [gathering.members(c, request.limit) for c in schema.below(classes)]
        chosen, counts = gathering.share(listings, request.limit)
        cut = gathering.cut or len(gathering.project().nodes) > len(chosen)
        for listing, count in zip(listings, counts, strict=True):
            gathering.links_from(listing, count)
        view = gathering.project()
        return _only(view, chosen, cut=cut or gathering.cut)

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
            if (only is None or c.iri in only) and c.instance_count is None and not c.abstract
        ]
        counts: dict[str, int] = {}
        for start in range(0, len(uncounted), BATCH):
            batch = uncounted[start : start + BATCH]
            try:
                counts |= self._count(source, batch, gathering.left_ms())
            except BackendError as error:
                if error.code != "SOURCE_REFUSED":
                    raise
                counts |= self._count_each(source, batch, gathering)
        classes = [
            c.model_copy(update={"instance_count": counts[c.iri]}) if c.iri in counts else c
            for c in schema.ontology.classes
        ]
        return class_summary(schema.ontology.model_copy(update={"classes": classes}), only)

    def _count_each(
        self, source: ArangoSource, class_iris: list[str], gathering: _Gathering
    ) -> dict[str, int]:
        """One by one, to leave out a class that the database has no place for. Its count stays
        unknown, and the summary says so."""
        counts: dict[str, int] = {}
        refused: BackendError | None = None
        for class_iri in class_iris:
            try:
                counts |= self._count(source, [class_iri], gathering.left_ms())
            except BackendError as error:
                if error.code != "SOURCE_REFUSED":
                    raise
                refused = error
        if refused is not None and not counts:
            raise refused
        return counts

    @staticmethod
    def _count(source: ArangoSource, class_iris: list[str], timeout_ms: int) -> dict[str, int]:
        names = [f"n{i}" for i in range(len(class_iris))]
        asked = union(
            [
                f"SELECT (COUNT(DISTINCT ?e{i}) AS ?n{i}) WHERE {{ ?e{i} a {iri(class_iri)} }}"
                for i, class_iri in enumerate(class_iris)
            ],
            names,
        )
        rows = source.service.execute(asked, timeout_ms).get("bindings") or []
        counts = {}
        for name, class_iri in zip(names, class_iris, strict=True):
            count = next((row[name] for row in rows if row.get(name) is not None), None)
            if not isinstance(count, int):
                raise BackendError("SOURCE_UNREADABLE", "The source's answer could not be read.")
            counts[class_iri] = count
        return counts

    def _seeds(self, ref: SourceRef, schema: _Schema, request: ExpandRequest) -> set[str]:
        """The ids of the seeds, which must be ones that a query can name."""
        ids = set()
        for locator in request.seeds:
            schema.check_class(locator.class_iri)
            root, keys = schema.identity(locator.class_iri)
            minted, kind = mint_conceptual_id(root, keys, locator.keys, tenant_id=ref.tenant_id)
            elsewhere = locator.source_id not in (None, ref.source_id)
            if elsewhere or kind != "canonical" or set(locator.keys) != set(keys):
                raise BackendError(
                    "BAD_LOCATOR", f"A locator does not name one {locator.class_iri} here."
                )
            ids.add(minted)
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
        chosen: dict[str, GraphNode] = {}
        frontier = list(request.seeds)
        cut = False
        for _ in range(request.hops):
            for class_iri, located in _by_class(frontier).items():
                for prop in followed:
                    for outward in (True, False):
                        if request.direction == ("in" if outward else "out"):
                            continue
                        near = schema.connects(prop)[0 if outward else 1]
                        if any(schema.related(class_iri, c) for c in near):
                            gathering.neighbours(
                                class_iri, located, prop, request.limit, outward=outward
                            )
            nodes = gathering.project().nodes
            new = [node for node in nodes if node.id not in seeds and node.id not in chosen]
            room = request.limit - len(chosen)
            cut = cut or len(new) > room
            chosen.update((node.id, node) for node in new[:room])
            frontier = [node.locator for node in new[:room] if node.locator is not None]
            if cut or not frontier:
                break
        found = [node.locator for node in chosen.values() if node.locator is not None]
        gathering.details([*request.seeds, *found])
        return _only(gathering.project(), seeds | chosen.keys(), cut=cut or gathering.cut)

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
        asked = self._source(source)
        schema = self._schema(asked, timeout_ms)
        result = asked.service.execute(query, timeout_ms, graph=True, params=params)
        view = project_sparql_result(
            schema.ontology,
            result,
            tenant_id=asked.ref.tenant_id,
            source_id=asked.ref.source_id,
        )
        if len(view.nodes) <= limit:
            return view
        return _only(view, {node.id for node in view.nodes[:limit]}, cut=True)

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
