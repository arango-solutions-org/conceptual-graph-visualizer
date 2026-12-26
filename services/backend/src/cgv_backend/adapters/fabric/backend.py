"""A `ConceptualBackend` over a contextual data fabric.

The fabric joins its sources, and decides what a caller may see. Here is what to ask it, and where
to stop. What the answers mean as a graph, which keys a question lacks, and which classes a catalog
relates are the Rust core's to say.
"""

from __future__ import annotations

import time
from collections.abc import Collection, Iterable, Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

from cgv_backend.adapters.fabric.catalog import Relationship, Schema, read_catalog
from cgv_backend.adapters.fabric.questions import Question, count, sort_key
from cgv_backend.adapters.fabric.service import FabricService
from cgv_backend.errors import BackendError
from cgv_backend.identity import mint_conceptual_edge_id, mint_conceptual_id
from cgv_backend.projector import FabricProjection, project_cdf_envelope, widen_fabric_query
from cgv_backend.protocol import (
    PERFORMANCE_BUDGETS,
    ConceptualActionDef,
    EntityLocator,
    ExpandRequest,
    GraphEdge,
    GraphNode,
    GraphView,
    GraphViewMeta,
    LoadRequest,
    OntologyModel,
    QueryLanguage,
    SourceRef,
    TruncationInfo,
)
from cgv_backend.summary import class_summary, identity_keys

# Rows taken from a question about a relationship.
ROWS = 10_000
# A fabric takes one question at a time, and each may ask several sources. The most that one call
# may ask, and how many at once. What is left out then counts as truncated.
QUESTIONS = 50
AT_ONCE = PERFORMANCE_BUDGETS["max_concurrent_queries_per_session"]


@dataclass
class FabricSource:
    """One fabric, and how to reach it.

    Without `ontology`, it is read from the fabric's catalog. Give one to add what a catalog does
    not hold, such as label properties, and keys of classes that it declares none for.
    """

    ref: SourceRef
    service: FabricService
    ontology: OntologyModel | None = None


@dataclass
class _Asked:
    """A question, the most rows to take, and the envelope once it has been answered."""

    question: Question
    limit: int
    envelope: dict[str, Any] | None = None
    cut: bool = False

    @property
    def rows(self) -> list[dict[str, Any]]:
        return (self.envelope or {}).get("bindings") or []

    def keep(self, number: int) -> None:
        if self.envelope is not None and len(self.rows) > number:
            self.envelope["bindings"] = self.rows[:number]
            self.cut = True


@dataclass
class _Listing:
    """The first instances of a class."""

    class_iri: str
    asked: _Asked
    # The property and column that they are in the order of, if the fabric can sort them.
    by: tuple[str, str] | None

    def last(self) -> Any:
        """Where it stopped. Nothing, if it has all of them or no order."""
        if self.by is None or not self.asked.cut or not self.asked.rows:
            return None
        return self.asked.rows[-1].get(self.by[1])


@dataclass
class _Gathering:
    """The answers to several questions, projected together: what they say of one entity is one
    node."""

    source: FabricSource
    schema: Schema
    timeout_ms: int
    ends: float
    answered: list[_Asked] = field(default_factory=list)
    questions: int = 0
    # Whether something was left out here.
    more: bool = False
    missing: bool = False
    # What the fabric could not be asked about.
    unavailable: set[str] = field(default_factory=set)
    # The fabric's sources that did not answer.
    failed: set[str] = field(default_factory=set)
    # Whether the fabric may hold something else than its catalog said.
    stale: bool = False

    def left_ms(self) -> int:
        left = int((self.ends - time.monotonic()) * 1000)
        if left <= 0:
            raise BackendError(
                "TIMEOUT", f"The source gave no answer within {self.timeout_ms / 1000:g} seconds."
            )
        return left

    def federate(self, sparql: str) -> dict[str, Any]:
        try:
            envelope = self.source.service.federate(sparql, self.left_ms())
        except BackendError as error:
            self.stale = self.stale or error.code == "SOURCE_REFUSED"
            raise
        self.failed.update(envelope.get("failed_sources") or [])
        version = (envelope.get("catalog_version") or {}).get("content_hash")
        if envelope.get("status") == "refused" or version not in (None, self.schema.version):
            self.stale = True
        return envelope

    @property
    def cut(self) -> bool:
        return self.more or any(asked.cut for asked in self.answered)

    def ask(self, asked: Sequence[_Asked]) -> None:
        """Asks several questions at once. One that is refused is noted, and the others stand."""
        room = QUESTIONS - self.questions
        self.more = self.more or len(asked) > room
        asked = asked[:room]
        self.questions += len(asked)
        refusals: list[BackendError] = []

        def one(this: _Asked) -> None:
            try:
                this.envelope = self.federate(this.question.text(this.limit + 1))
            except BackendError as error:
                if error.code != "SOURCE_REFUSED":
                    raise
                refusals.append(error)

        with ThreadPoolExecutor(AT_ONCE) as pool:
            running = [pool.submit(one, this) for this in asked]
            try:
                for each in running:
                    each.result()
            finally:
                # After a failure the rest is not worth asking.
                for each in running:
                    each.cancel()
        for this in asked:
            this.keep(this.limit)
            if this.envelope is None or this.envelope.get("status") == "refused":
                self.unavailable.add(this.question.about)
        self.answered += [this for this in asked if this.envelope is not None]
        if refusals and not self.answered:
            raise refusals[0]

    def project(self, asked: Iterable[_Asked] | None = None) -> FabricProjection:
        chosen = self.answered if asked is None else asked
        envelopes = [this.envelope for this in chosen if this.envelope is not None]
        if not envelopes:
            # Nothing to ask is an empty graph.
            envelopes = [{"status": "grounded", "bindings": []}]
        return project_cdf_envelope(
            self.schema.ontology,
            envelopes,
            catalog=self.schema.catalog,
            tenant_id=self.source.ref.tenant_id,
        )

    def listing(self, class_iri: str, limit: int, among: Collection[str]) -> _Listing:
        question = Question(self.schema, class_iri)
        question.entity("a", class_iri)
        by = sort_key(self.schema, class_iri, among)
        column = question.ordered("a", by) if by is not None else None
        question.attributes("a")
        order = (by, column) if by is not None and column is not None else None
        return _Listing(class_iri, _Asked(question, limit), order)

    def between(self, listings: Sequence[_Listing]) -> list[_Asked]:
        """What relates the instances of some listings."""
        shown = {one.class_iri: one for one in listings if one.asked.rows}
        asked = []
        for near in shown:
            for how in self.schema.between(near, shown):
                question = Question(self.schema, how.property)
                question.entity("a", how.source)
                question.entity("b", how.target)
                question.related("a", "b", how)
                for name, class_iri in (("a", how.source), ("b", how.target)):
                    # Past the last one that is listed there is nothing to relate.
                    one = shown[class_iri]
                    last = one.last()
                    if one.by is not None and last is not None:
                        question.compare(name, one.by[0], "<=", last)
                asked.append(_Asked(question, ROWS))
        return asked

    def about(self, locator: EntityLocator, class_iri: str) -> _Asked:
        """One entity, with its properties."""
        question = Question(self.schema, class_iri)
        question.entity("a", class_iri)
        for key, value in locator.keys.items():
            question.compare("a", key, "=", value)
        question.attributes("a")
        return _Asked(question, ROWS)

    def neighbours(
        self, locator: EntityLocator, how: Relationship, limit: int, *, outward: bool
    ) -> _Asked:
        """What one entity is related to, with its properties."""
        question = Question(self.schema, how.property)
        question.entity("a", how.source)
        question.entity("b", how.target)
        question.related("a", "b", how)
        near, far = ("a", "b") if outward else ("b", "a")
        for key, value in locator.keys.items():
            question.compare(near, key, "=", value)
        question.attributes(far)
        return _Asked(question, limit)


def _share(sizes: Sequence[int], limit: int) -> list[int]:
    """How much to take of each, so that no class crowds out another: the small ones whole, and as
    much of each of the others."""
    taken = [0] * len(sizes)
    room = limit
    waiting = sorted(range(len(sizes)), key=lambda i: sizes[i])
    while waiting:
        first, *rest = waiting
        # Rounded up, so that a limit below the number of classes still shows some.
        taken[first] = min(sizes[first], -(-room // len(waiting)))
        room -= taken[first]
        waiting = rest
    return taken


def _only(view: FabricProjection, ids: Collection[str], gathering: _Gathering) -> FabricProjection:
    """The part of a view between some of its nodes, whether there is more, and what the fabric
    could not be asked about."""
    nodes = [node for node in view.nodes if node.id in ids]
    kept = {node.id for node in nodes}
    edges = [edge for edge in view.edges if edge.source in kept and edge.target in kept]
    meta = view.meta or GraphViewMeta()
    if gathering.cut and nodes:
        # How many there are is not known: the questions stopped there.
        cut = TruncationInfo(shown=len(nodes), reason="node limit")
        meta = meta.model_copy(update={"truncated": cut})
    report = view.report.model_copy(update={"unavailable": sorted(gathering.unavailable)})
    if meta.failed_sources and meta.refusal is not None:
        # The question was made up here, so its refusal says nothing to a reader. The source does.
        meta = meta.model_copy(update={"refusal": None})
    if (gathering.unavailable and nodes) or gathering.missing:
        meta = meta.model_copy(update={"partial": True})
    return view.model_copy(update={"nodes": nodes, "edges": edges, "meta": meta, "report": report})


class CdfFederationAdapter:
    """See the module. Nodes come back in the order of their conceptual ids."""

    def __init__(self, sources: Iterable[FabricSource]) -> None:
        self._sources: dict[tuple[str, str | None], FabricSource] = {}
        for source in sources:
            key = (source.ref.source_id, source.ref.tenant_id)
            if key in self._sources:
                raise ValueError(f"two sources are {source.ref.source_id} for the same tenant")
            self._sources[key] = source
        self._schemas: dict[tuple[str, str | None], Schema] = {}

    def supported_query_languages(self) -> list[QueryLanguage]:
        return ["sparql"]

    def list_sources(self) -> list[SourceRef]:
        return [source.ref for source in self._sources.values()]

    def _source(self, ref: SourceRef) -> FabricSource:
        source = self._sources.get((ref.source_id, ref.tenant_id))
        if source is None:
            raise BackendError("UNKNOWN_SOURCE", f"There is no source {ref.source_id}.")
        return source

    def _schema(self, source: FabricSource, timeout_ms: int) -> Schema:
        key = (source.ref.source_id, source.ref.tenant_id)
        if key not in self._schemas:
            catalog = source.service.catalog(timeout_ms)
            read = read_catalog(catalog, source.ref.ontology_ref)
            self._schemas[key] = Schema(catalog, source.ontology or read)
        return self._schemas[key]

    @contextmanager
    def _gather(self, ref: SourceRef, timeout_ms: int) -> Iterator[_Gathering]:
        """For one request. Forgets the catalog if it may have changed, for the next one."""
        source = self._source(ref)
        ends = time.monotonic() + timeout_ms / 1000
        gathering = _Gathering(source, self._schema(source, timeout_ms), timeout_ms, ends)
        try:
            yield gathering
        finally:
            if gathering.stale:
                self._schemas.pop((ref.source_id, ref.tenant_id), None)

    def get_ontology(self, source: SourceRef) -> OntologyModel:
        timeout_ms = PERFORMANCE_BUDGETS["default_query_timeout_ms"]
        return self._schema(self._source(source), timeout_ms).ontology

    def load_subgraph(self, source: SourceRef, request: LoadRequest) -> GraphView:
        with self._gather(source, request.timeout_ms) as gathering:
            return self._load(gathering, request)

    def _load(self, gathering: _Gathering, request: LoadRequest) -> GraphView:
        schema = gathering.schema
        for class_iri in request.class_iris or []:
            schema.check_class(class_iri)
        if request.abstraction_level == "classSummary":
            return self._summary(gathering, request.class_iris)

        wanted = list(schema.classes) if request.class_iris is None else request.class_iris
        classes = schema.askable(wanted)
        listings = [gathering.listing(c, request.limit, classes) for c in classes]
        gathering.ask([one.asked for one in listings])
        shares = _share([len(one.asked.rows) for one in listings], request.limit)
        for one, share in zip(listings, shares, strict=True):
            one.asked.keep(share)
        chosen = {node.id for node in gathering.project().nodes}
        related = gathering.between(listings)
        gathering.ask(related)
        return _only(gathering.project(), chosen, gathering)

    def _summary(self, gathering: _Gathering, class_iris: list[str] | None) -> GraphView:
        schema = gathering.schema
        only = None if class_iris is None else set(class_iris)
        uncounted = [
            c.iri
            for c in schema.ontology.classes
            if c.iri in schema.held and c.instance_count is None and (only is None or c.iri in only)
        ][:QUESTIONS]

        def number(class_iri: str) -> int | None:
            try:
                answer = gathering.federate(count(class_iri))
            except BackendError as error:
                if error.code != "SOURCE_REFUSED":
                    raise
                return None
            rows = answer.get("bindings") or [{}]
            found = rows[0].get("n") if answer.get("status") == "grounded" else None
            # Unknown is not none. The summary says of such a class that it was not counted.
            return found if isinstance(found, int) else None

        with ThreadPoolExecutor(AT_ONCE) as pool:
            counts = dict(zip(uncounted, pool.map(number, uncounted), strict=True))
        classes = [
            c.model_copy(update={"instance_count": counts[c.iri]})
            if counts.get(c.iri) is not None
            else c
            for c in schema.ontology.classes
        ]
        view = class_summary(schema.ontology.model_copy(update={"classes": classes}), only)
        labels = {p.iri: p.label for p in schema.ontology.properties}
        shown = {node.id for node in view.nodes}
        edges = {edge.id: edge for edge in view.edges}
        for relation in schema.relations:
            ends = (relation.from_class, relation.to_class)
            if shown.issuperset(ends):
                edge_id = mint_conceptual_edge_id(relation.property, *ends)
                edges[edge_id] = GraphEdge(
                    id=edge_id,
                    source=ends[0],
                    target=ends[1],
                    label=labels.get(relation.property),
                    property=relation.property,
                    synthetic=True,
                )
        meta = view.meta or GraphViewMeta()
        if gathering.failed:
            missing = {"partial": True, "failed_sources": sorted(gathering.failed)}
            meta = meta.model_copy(update=missing)
        in_order = [edges[key] for key in sorted(edges)]
        return view.model_copy(update={"edges": in_order, "meta": meta})

    def _seeds(self, gathering: _Gathering, request: ExpandRequest) -> dict[str, EntityLocator]:
        """The seeds by their ids. They must be ones that a question can name."""
        schema, ref = gathering.schema, gathering.source.ref
        seeds = {}
        for locator in request.seeds:
            schema.check_class(locator.class_iri)
            rule = identity_keys(schema.ontology, locator.class_iri)
            minted, kind = mint_conceptual_id(
                rule.root_class, rule.keys, locator.keys, tenant_id=ref.tenant_id
            )
            # A node's locator names the source within the fabric that it is from.
            here = locator.source_id in {None, ref.source_id, *schema.sources}
            if not here or kind != "canonical" or set(locator.keys) != set(rule.keys):
                raise BackendError(
                    "BAD_LOCATOR", f"A locator does not name one {locator.class_iri} here."
                )
            seeds[minted] = locator
        if set(request.seed_ids) - seeds.keys():
            raise BackendError(
                "SEED_WITHOUT_LOCATOR",
                "This source finds a node by its locator. One of the nodes came without.",
            )
        return seeds

    @staticmethod
    def _check_properties(schema: Schema, wanted: list[str] | None) -> None:
        known = {relation.property for relation in schema.relations}
        known |= {p.iri for p in schema.ontology.properties if p.kind == "object"}
        for property_iri in wanted or []:
            if property_iri not in known:
                raise BackendError(
                    "UNKNOWN_PROPERTY", f"The ontology has no relationship {property_iri}."
                )

    @staticmethod
    def _asked_as(schema: Schema, locator: EntityLocator, node: GraphNode | None) -> list[str]:
        """The classes to ask for to find one entity: its own, if an answer has already told."""
        own = node.primary_class if node is not None else None
        classes = [own] if own in schema.held else schema.askable([locator.class_iri])
        return [c for c in classes if c and set(schema.keys(c)) == set(locator.keys)]

    def expand_nodes(self, source: SourceRef, request: ExpandRequest) -> GraphView:
        """The seeds and their neighbours. Past the limit, the nearest ones stay."""
        if request.order_by is not None:
            raise BackendError("ORDER_BY_UNSUPPORTED", "This source does not order neighbours.")
        with self._gather(source, request.timeout_ms) as gathering:
            return self._expand(gathering, request)

    def _expand(self, gathering: _Gathering, request: ExpandRequest) -> GraphView:
        schema = gathering.schema
        seeds = self._seeds(gathering, request)
        self._check_properties(schema, request.property_iris)
        gathering.ask(
            [
                gathering.about(locator, class_iri)
                for locator in seeds.values()
                for class_iri in self._asked_as(schema, locator, None)
            ]
        )
        view = gathering.project()
        known = {node.id: node for node in view.nodes}
        if not seeds.keys() & known.keys():
            failed = view.meta is not None and (view.meta.failed_sources or view.meta.refusal)
            if failed or gathering.unavailable:
                # Not gone: the source that has it did not answer.
                return _only(view, [], gathering)
            raise BackendError("NODE_NOT_FOUND", "The source does not have this node any more.")
        gathering.missing = not seeds.keys() <= known.keys()
        chosen: set[str] = set()
        frontier = [(locator, known[i]) for i, locator in seeds.items() if i in known]
        for _ in range(request.hops):
            asked = [
                gathering.neighbours(locator, how, request.limit, outward=outward)
                for locator, node in frontier
                for class_iri in self._asked_as(schema, locator, node)
                for outward in (True, False)
                if request.direction != ("in" if outward else "out")
                for how in self._followed(schema, class_iri, request.property_iris, outward=outward)
            ]
            gathering.ask(asked)
            nodes = gathering.project().nodes
            new = [node for node in nodes if node.id not in seeds and node.id not in chosen]
            room = request.limit - len(chosen)
            gathering.more = gathering.more or len(new) > room
            chosen |= {node.id for node in new[:room]}
            frontier = [(node.locator, node) for node in new[:room] if node.locator is not None]
            if gathering.more or not frontier:
                break
        return _only(gathering.project(), seeds.keys() | chosen, gathering)

    @staticmethod
    def _followed(
        schema: Schema, class_iri: str, wanted: list[str] | None, *, outward: bool
    ) -> list[Relationship]:
        if outward:
            found = schema.between(class_iri)
        else:
            others = sorted(schema.held.keys() & schema.classes.keys())
            found = [how for other in others for how in schema.between(other, [class_iri])]
        return [how for how in found if wanted is None or how.property in wanted]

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
        """Draws the answer to a question. The keys that it does not select are selected as well."""
        if language != "sparql":
            raise BackendError("UNSUPPORTED_LANGUAGE", "This source is asked in SPARQL only.")
        if params:
            raise BackendError("UNSUPPORTED_PARAMS", "This source takes no parameters.")
        with self._gather(source, timeout_ms) as gathering:
            return self._draw(gathering, query, limit)

    def ask_question(
        self, source: SourceRef, question: str, *, limit: int = 200, timeout_ms: int = 15_000
    ) -> GraphView:
        """Draws the answer to a question in words, which the fabric first turns into SPARQL."""
        with self._gather(source, timeout_ms) as gathering:
            query = gathering.source.service.translate(question, gathering.left_ms())
            return self._draw(gathering, query, limit)

    def _draw(self, gathering: _Gathering, query: str, limit: int) -> GraphView:
        schema = gathering.schema
        wide = widen_fabric_query(schema.ontology, query, catalog=schema.catalog)
        if wide.refusal is not None:
            return GraphView(meta=GraphViewMeta(refusal=wide.refusal, seedless=True))
        envelope = gathering.federate(wide.sparql)
        view = project_cdf_envelope(
            schema.ontology,
            envelope,
            catalog=schema.catalog,
            tenant_id=gathering.source.ref.tenant_id,
        )
        if len(view.nodes) <= limit:
            return view
        gathering.more = True
        return _only(view, {node.id for node in view.nodes[:limit]}, gathering)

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
