"""A `ConceptualBackend` over a contextual data fabric.

The fabric joins its sources, and decides what a caller may see. Here is what to ask it, and where
to stop. What the answers mean as a graph, which keys a question lacks, and which classes a catalog
relates are the Rust core's to say.
"""

from __future__ import annotations

import re
import time
from collections.abc import Collection, Iterable, Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, field
from itertools import zip_longest
from typing import Any

from cgv_backend.adapters.fabric.catalog import Relationship, Schema, read_catalog
from cgv_backend.adapters.fabric.questions import Question, count, one_node, sort_key
from cgv_backend.adapters.fabric.service import FabricService
from cgv_backend.adapters.sparql import large_number
from cgv_backend.errors import BackendError
from cgv_backend.identity import mint_conceptual_edge_id, mint_conceptual_id
from cgv_backend.projector import (
    FabricProjection,
    only_these,
    project_cdf_envelope,
    widen_fabric_query,
)
from cgv_backend.protocol import (
    PERFORMANCE_BUDGETS,
    ConceptualActionDef,
    EntityLocator,
    ExpandRequest,
    GraphEdge,
    GraphView,
    GraphViewMeta,
    LoadRequest,
    OntologyModel,
    QueryLanguage,
    SourceRef,
    TranslatedQuestion,
    TruncationInfo,
)
from cgv_backend.summary import class_summary

# Rows taken from a question about a relationship.
ROWS = 10_000
# A fabric takes one question at a time, and each may ask several sources. The most that one call
# may ask, and how many at once. What is left out then counts as truncated.
QUESTIONS = 50
AT_ONCE = 4
# Rows to draw of all answers together, well below what the core takes. A row of an expansion has
# one new entity.
DRAWN = 40_000

# What cut an answer short, as `meta.truncated` gives it. If there are several, the first is given: a
# higher node limit does not bring what one of the others kept back.
QUESTION_LIMIT, ROW_LIMIT, NODE_LIMIT = REASONS = ("question limit", "row limit", "node limit")


@dataclass
class FabricSource:
    """One fabric, and how to reach it.

    Without `ontology`, it is read from the fabric's catalog. Give one to add what a catalog does
    not hold, such as label properties, and keys of classes that it declares none for.

    `questions` is the most that one request may ask. A class takes one, and so does a relationship
    between two. More takes longer, and all of it has to be done within the request's time limit.
    """

    ref: SourceRef
    service: FabricService
    ontology: OntologyModel | None = None
    questions: int = QUESTIONS

    def __post_init__(self) -> None:
        if self.questions < 1:
            raise ValueError("a request needs at least one question")


@dataclass
class _Asked:
    """A question, the most rows to take, and the envelope once it has been answered. `reached` is
    the reason to give if there are more, and `cut` the one there is."""

    question: Question
    limit: int
    # The entities it is about, by their variable: their classes.
    entities: dict[str, str] = field(default_factory=dict)
    envelope: dict[str, Any] | None = None
    reached: str = ROW_LIMIT
    cut: str | None = None

    @property
    def rows(self) -> list[dict[str, Any]]:
        return (self.envelope or {}).get("bindings") or []

    def keep(self, number: int, reason: str) -> None:
        if self.envelope is None:
            return
        # Cut before at the same place, it would have been cut here too.
        if len(self.rows) > number or (self.cut and len(self.rows) == number):
            self.envelope["bindings"] = self.rows[:number]
            self.cut = reason


@dataclass
class _Listing:
    """The first instances of a class."""

    class_iri: str
    asked: _Asked
    # The property and column that they are in the order of, if the fabric can sort them.
    by: tuple[str, str] | None

    def last(self) -> Any:
        """Where it stopped. Nothing, if it has all of them, or no order that its source shares."""
        if self.by is None or not self.asked.cut or not self.asked.rows:
            return None
        values = [row.get(self.by[1]) for row in self.asked.rows]
        return values[-1] if _same_order(values) else None


def _same_order(values: Sequence[Any]) -> bool:
    """Whether these are in one order wherever they are sorted. The fabric sorts text by its
    characters, and a source may by the rules of a language: with a and B it depends."""
    texts = [value for value in values if isinstance(value, str)]
    if not all(re.fullmatch("[ -~]*", text) for text in texts):
        return False
    joined = "".join(texts)
    if joined != joined.lower() and joined != joined.upper():
        return False
    # Some pass over what is not a letter or digit, unless it is at the same place in all.
    marks = [{c if not c.isalnum() else "" for c in at if c} for at in zip_longest(*texts)]
    return all(len(found) == 1 for found in marks)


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
    # What there was no question left for.
    unasked: set[str] = field(default_factory=set)
    # What the fabric could not be asked about.
    unavailable: set[str] = field(default_factory=set)
    # The fabric's sources that did not answer. Not every name here is for the reader: the core says
    # which are, in the `failed_sources` of what it projects.
    failed: set[str] = field(default_factory=set)
    # Whether the fabric may hold something else than its catalog said.
    stale: bool = False
    _ids: dict[str, str] = field(default_factory=dict)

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
    def cut(self) -> str | None:
        """Why there is more than was taken, if there is."""
        found = {asked.cut for asked in self.answered}
        found |= {QUESTION_LIMIT} if self.unasked else set()
        found |= {NODE_LIMIT} if self.more else set()
        return next((reason for reason in REASONS if reason in found), None)

    def fill(self, newest: int) -> None:
        """Notes that the answers after the first `newest` have more nodes than there is room for. A
        higher node limit brings some of those, also where the rows ran out."""
        self.more = True
        for asked in self.answered[newest:]:
            if asked.cut == ROW_LIMIT:
                asked.cut = NODE_LIMIT

    def ask(self, asked: Sequence[_Asked], *, spare: int = 0) -> None:
        """Asks several questions at once. One that is refused is noted, and the others stand. Leaves
        room for `spare` later ones, but no more than half."""
        most = self.source.questions
        room = most - self.questions - min(spare, most // 2)
        self.unasked.update(this.question.about for this in asked[room:])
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
            this.keep(this.limit, this.reached)
            if this.envelope is None or this.envelope.get("status") == "refused":
                self.unavailable.add(this.question.about)
        self.answered += [this for this in asked if this.envelope is not None]
        if refusals and not self.answered:
            raise refusals[0]

    def ids(self, asked: _Asked, row: dict[str, Any]) -> list[str | None]:
        """What tells the entities of a row apart. Nothing for one that the row does not identify."""
        out: list[str | None] = []
        for name, class_iri in asked.entities.items():
            rule = self.schema.rule(class_iri)
            if not rule.keys:
                out.append(row.get(name))
                continue
            values = {key: row.get(asked.question.column(name, key) or "") for key in rule.keys}
            if not all(isinstance(value, (str, int, float)) for value in values.values()):
                out.append(None)
                continue
            text = repr((rule.root_class, values))
            if text not in self._ids:
                self._ids[text] = mint_conceptual_id(rule.root_class, rule.keys, values)[0]
            out.append(self._ids[text])
        return out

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
        asked = _Asked(question, limit, {"a": class_iri}, reached=NODE_LIMIT)
        return _Listing(class_iri, asked, order)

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
                ends = {"a": how.source, "b": how.target}
                for name, class_iri in ends.items():
                    # Past the last one that is listed there is nothing to relate. What the question
                    # does not ask for anyway stays out: not every instance has it.
                    one = shown[class_iri]
                    last = one.last()
                    if one.by and last is not None and question.column(name, one.by[0]):
                        question.compare(name, one.by[0], "<=", last)
                asked.append(_Asked(question, ROWS, ends))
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
        return _Asked(question, limit, reached=NODE_LIMIT)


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
    nodes = only_these(view.nodes, ids)
    kept = {node.id for node in nodes}
    edges = [edge for edge in view.edges if edge.source in kept and edge.target in kept]
    meta = view.meta or GraphViewMeta()
    if gathering.cut and (gathering.unasked or nodes):
        # How many there are is not known: the questions stopped there.
        cut = TruncationInfo(shown=len(nodes), reason=gathering.cut)
        meta = meta.model_copy(update={"truncated": cut})
    left_out = {
        "unavailable": sorted(gathering.unavailable),
        "unasked": sorted(gathering.unasked),
    }
    report = view.report.model_copy(update=left_out)
    if gathering.failed and meta.refusal is not None:
        # The question was made up here, so its refusal says nothing to a reader. That a source
        # failed does, also of one that has no name here.
        meta = meta.model_copy(update={"refusal": None})
    if (gathering.unavailable and (nodes or meta.refusal is None)) or gathering.missing:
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
        # Read once: another request may forget it at any time.
        schema = self._schemas.get(key)
        if schema is None:
            catalog = source.service.catalog(timeout_ms)
            read = read_catalog(catalog, source.ref.ontology_ref)
            schema = self._schemas[key] = Schema(catalog, source.ontology or read)
        return schema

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
        spare = sum(len(schema.between(near, classes)) for near in classes)
        gathering.ask([one.asked for one in listings], spare=spare)
        shares = _share([len(one.asked.rows) for one in listings], request.limit)
        for one, share in zip(listings, shares, strict=True):
            one.asked.keep(share, NODE_LIMIT)
        chosen = {node.id for node in gathering.project().nodes}
        related = gathering.between(listings)
        gathering.ask(related)
        # Only what relates two of them. All the rows could be more than can be drawn.
        listed = {
            i for one in listings for row in one.asked.rows for i in gathering.ids(one.asked, row)
        }
        listed.discard(None)
        for asked in related:
            if asked.envelope is not None:
                rows = [row for row in asked.rows if listed.issuperset(gathering.ids(asked, row))]
                asked.envelope["bindings"] = rows
        return _only(gathering.project(), chosen, gathering)

    def _summary(self, gathering: _Gathering, class_iris: list[str] | None) -> GraphView:
        schema = gathering.schema
        only = None if class_iris is None else set(class_iris)
        uncounted = [
            c.iri
            for c in schema.ontology.classes
            if c.iri in schema.held and c.instance_count is None and (only is None or c.iri in only)
        ][: gathering.source.questions]

        answers: list[dict[str, Any]] = []

        def number(class_iri: str) -> int | None:
            try:
                answer = gathering.federate(count(class_iri))
            except BackendError as error:
                if error.code != "SOURCE_REFUSED":
                    raise
                return None
            # Without the count, which is not a graph.
            answers.append({**answer, "bindings": []})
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
        update = {"classes": classes, "sub_class_edges": schema.edges}
        view = class_summary(schema.ontology.model_copy(update=update), only)
        labels = {p.iri: p.label for p in schema.ontology.properties}
        shown = {node.id for node in view.nodes}
        # Of links with one name, the ontology does not say which class goes with which. They do.
        linked = {relation.property for relation in schema.relations}
        edges = {edge.id: edge for edge in view.edges if edge.property not in linked}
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
            # Only the core knows which of them the caller may see.
            told = project_cdf_envelope(schema.ontology, answers, catalog=schema.catalog).meta
            named = told.failed_sources if told is not None else None
            meta = meta.model_copy(update={"partial": True, "failed_sources": named})
        in_order = [edges[key] for key in sorted(edges)]
        return view.model_copy(update={"edges": in_order, "meta": meta})

    @staticmethod
    def _checked(ref: SourceRef, schema: Schema, locator: EntityLocator) -> str:
        """The id of an entity that a question can name."""
        schema.check_class(locator.class_iri)
        rule = schema.rule(locator.class_iri)
        minted, kind = mint_conceptual_id(
            rule.root_class, rule.keys, locator.keys, tenant_id=ref.tenant_id
        )
        # A node's locator names the source within the fabric that it is from.
        here = locator.source_id in {None, ref.source_id, *schema.sources}
        if not here or kind != "canonical" or set(locator.keys) != set(rule.keys):
            raise BackendError(
                "BAD_LOCATOR", f"A locator does not name one {locator.class_iri} here."
            )
        return minted

    def _seeds(self, gathering: _Gathering, request: ExpandRequest) -> dict[str, EntityLocator]:
        """The seeds by their ids. They must be ones that a question can name."""
        schema, ref = gathering.schema, gathering.source.ref
        seeds = {self._checked(ref, schema, locator): locator for locator in request.seeds}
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
    def _readings(schema: Schema, class_iri: str, locator: EntityLocator) -> list[EntityLocator]:
        """The keys as they came. If the catalog does not say whether a large number that came as
        text is one, also as a number."""
        out = [locator]
        for key, value in locator.keys.items():
            number = large_number(value, None)
            if number is not None and schema.datatype(class_iri, key) is None:
                keys = [one.keys | {key: number} for one in out]
                out += [locator.model_copy(update={"keys": each}) for each in keys]
        return out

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
                gathering.about(reading, class_iri)
                for locator in seeds.values()
                for class_iri in schema.alike(locator.class_iri)
                for reading in self._readings(schema, class_iri, locator)
            ],
            spare=gathering.source.questions,
        )
        view = gathering.project()
        known = {node.id: node for node in view.nodes}
        if not seeds.keys() & known.keys():
            # That a source failed is told also of one that has no name here.
            failed = view.meta is not None and (view.meta.partial or view.meta.refusal)
            if failed or gathering.unavailable or gathering.unasked:
                # Not gone: the source that has it did not answer, or was not asked.
                return _only(view, [], gathering)
            raise BackendError("NODE_NOT_FOUND", "The source does not have this node any more.")
        gathering.missing = not seeds.keys() <= known.keys()
        chosen: set[str] = set()
        # As the source has their keys, not as they came.
        frontier = [known[i].locator or seed for i, seed in seeds.items() if i in known]
        for _ in range(request.hops):
            asked = [
                gathering.neighbours(locator, how, request.limit, outward=outward)
                for locator in frontier
                for class_iri in schema.alike(locator.class_iri)
                for outward in (True, False)
                if request.direction != ("in" if outward else "out")
                for how in self._followed(schema, class_iri, request.property_iris, outward=outward)
            ]
            before = len(gathering.answered)
            gathering.ask(asked)
            for one in gathering.answered:
                one.keep(DRAWN // len(gathering.answered), ROW_LIMIT)
            nodes = gathering.project().nodes
            new = [node for node in nodes if node.id not in seeds and node.id not in chosen]
            room = request.limit - len(chosen)
            if len(new) > room:
                gathering.fill(before)
            chosen |= {node.id for node in new[:room]}
            frontier = [node.locator for node in new[:room] if node.locator is not None]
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
            made = gathering.source.service.translate(question, gathering.left_ms())
            view = self._draw(gathering, made.query, limit)
            report = view.report.model_copy(update={"unmatched": made.unmatched})
            return view.model_copy(update={"report": report})

    def translate_question(
        self, source: SourceRef, question: str, *, timeout_ms: int = 15_000
    ) -> TranslatedQuestion:
        """The SPARQL that the fabric makes of a question, to be looked at and then run."""
        return self._source(source).service.translate(question, timeout_ms)

    def _draw(self, gathering: _Gathering, query: str, limit: int) -> FabricProjection:
        schema = gathering.schema
        wide = widen_fabric_query(schema.ontology, query, catalog=schema.catalog)
        if wide.refusal is not None:
            meta = GraphViewMeta(refusal=wide.refusal, seedless=True)
            return gathering.project().model_copy(update={"meta": meta})
        try:
            envelope = gathering.federate(wide.sparql)
        except BackendError as error:
            raise gathering.source.service.wrong(error) from error
        asked = _Asked(Question(schema, ""), DRAWN, envelope=envelope)
        gathering.answered.append(asked)
        asked.keep(DRAWN, ROW_LIMIT)
        view = gathering.project()
        while view.meta and view.meta.admission_refusal and len(asked.rows) > 1:
            # Each row can have several entities.
            asked.keep(len(asked.rows) // 2, ROW_LIMIT)
            view = gathering.project()
        if len(view.nodes) > limit:
            gathering.fill(0)
        if not gathering.cut:
            return view
        return _only(view, {node.id for node in view.nodes[:limit]}, gathering)

    def node_pattern(
        self, source: SourceRef, locator: EntityLocator, class_iri: str, *, timeout_ms: int = 15_000
    ) -> str:
        with self._gather(source, timeout_ms) as gathering:
            schema = gathering.schema
        self._checked(gathering.source.ref, schema, locator)
        named = schema.named(locator, class_iri)
        if len(self._readings(schema, named, locator)) > 1:
            # The fabric takes no "either", and what does not match would look like nothing found.
            raise BackendError(
                "BAD_LOCATOR",
                "The source does not say whether this node's key is a number or a text, "
                "so a query cannot start from it.",
            )
        return one_node(schema, named, locator.keys)

    def with_keys(self, source: SourceRef, query: str, nodes: list[str]) -> str:
        # `execute_query` adds them to every query.
        return query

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
