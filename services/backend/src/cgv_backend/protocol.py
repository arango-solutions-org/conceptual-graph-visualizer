"""Source-neutral ConceptualBackend Protocol and canonical Pydantic v2 models.

Hard boundary invariant (enforced by tests/test_boundary.py):
NO imports from `arango`, `python-arango`, `arango_sparql`, or `arango_semantic_analyzer`
are allowed in this module or anywhere outside `cgv_backend/adapters/arangodb/`.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal, Protocol, runtime_checkable

from pydantic import BaseModel, Field, model_validator

# Resource and latency budgets. `/health` gives them, so each limit here is one that is kept. The
# two targets are what the canvas is built for, not limits.
PERFORMANCE_BUDGETS: dict[str, int] = {
    "target_interactive_nodes": 5_000,
    "target_interactive_edges": 15_000,
    "admission_refusal_nodes": 50_000,
    "admission_refusal_edges": 150_000,
    "default_expand_limit": 200,
    "max_expand_limit": 2_000,
    "default_query_timeout_ms": 15_000,
    "max_query_timeout_ms": 60_000,
    "max_payload_bytes": 15 * 1024 * 1024,
}


class OntologyRef(BaseModel):
    """Identifies an ontology release: the system that holds it, its id there, and a version.
    Themes are kept by `ontology_id`, so give all sources of one ontology the same."""

    system: Literal["aoe", "asa", "cdf", "external"]
    ontology_id: str = Field(min_length=1)
    version: str = Field(min_length=1)


class SourceRef(BaseModel):
    backend_kind: str = Field(alias="backendKind")
    source_id: str = Field(alias="sourceId")
    display_name: str = Field(alias="displayName")
    ontology_ref: OntologyRef = Field(alias="ontologyRef")
    tenant_id: str | None = Field(default=None, alias="tenantId")

    model_config = {"populate_by_name": True}


class ClassDef(BaseModel):
    iri: str
    label: str
    abstract: bool | None = None
    synthesized: bool | None = None
    confidence: float | None = None
    disjoint: bool | None = None
    complete: bool | None = None
    uncovered_fraction: float | None = Field(default=None, alias="uncoveredFraction")
    label_property: str | None = Field(default=None, alias="labelProperty")
    key_fields: list[str] | None = Field(default=None, alias="keyFields")
    instance_count: int | None = Field(default=None, alias="instanceCount")

    model_config = {"populate_by_name": True}


class SubClassEdge(BaseModel):
    sub_class: str = Field(alias="subClass")
    super_class: str = Field(alias="superClass")
    confidence: float = 1.0
    proposed: bool | None = None
    mechanism: str | None = None

    model_config = {"populate_by_name": True}


class PropertyDef(BaseModel):
    iri: str
    label: str
    kind: Literal["datatype", "object"]
    domain: list[str]
    range: list[str]
    inverse_of: str | None = Field(default=None, alias="inverseOf")
    functional: bool | None = None
    inverse_functional: bool | None = Field(default=None, alias="inverseFunctional")
    nullable: bool | None = None
    semantic_type: Literal["temporal", "number", "categorical", "boolean", "freeText"] | None = (
        Field(default=None, alias="semanticType")
    )
    unsupported_in_mvp: bool | None = Field(default=None, alias="unsupportedInMvp")
    unsupported_reason: str | None = Field(default=None, alias="unsupportedReason")

    model_config = {"populate_by_name": True}


class StoredTemplate(BaseModel):
    """A saved query as it is kept: the IRI of an ontology query template, and its Turtle."""

    iri: str
    turtle: str


class OntologyModel(BaseModel):
    ref: OntologyRef
    # What the ontology calls itself, if it has one name.
    iri: str | None = None
    classes: list[ClassDef]
    sub_class_edges: list[SubClassEdge] = Field(default_factory=list, alias="subClassEdges")
    properties: list[PropertyDef] = Field(default_factory=list)
    # How the ontology says that its classes and relationships look, with the names of a display
    # spec's `styles`. It is passed on as it was written: the core sets aside what cannot be used.
    styles: dict[str, Any] | None = None
    # The query templates that the ontology carries, each with what it is an action on.
    # Whether one can be used is said when it is read, as of any saved query.
    queries: list[StoredTemplate] | None = None

    model_config = {"populate_by_name": True}


AttributeState = Literal["present", "null", "partial", "masked"]
IdentityKind = Literal["canonical", "ephemeral"]


class ProvenanceInfo(BaseModel):
    source: str | None = None
    citations: list[dict[str, Any]] | None = None
    # The places of its citations in the list that comes with the view.
    cites: list[int] | None = None
    # What each of those gave this element, in the same order.
    gave: list[dict[str, Any]] | None = None


class EntityLocator(BaseModel):
    """What a follow-up query needs to find a node again. Never a document id or a collection."""

    class_iri: str = Field(alias="classIri")
    keys: dict[str, Any]
    source_id: str | None = Field(default=None, alias="sourceId")

    model_config = {"populate_by_name": True}


class GraphNode(BaseModel):
    id: str
    label: str
    primary_class: str | None = Field(default=None, alias="class")
    classes: list[str] | None = None
    review: str | None = None
    check: Literal["passed", "failed", "not-evaluated"] | None = None
    attributes: dict[str, Any] | None = None
    attribute_state: dict[str, AttributeState] | None = Field(default=None, alias="attributeState")
    provenance: ProvenanceInfo | None = None
    identity_kind: IdentityKind | None = Field(default="canonical", alias="identityKind")
    locator: EntityLocator | None = None

    model_config = {"populate_by_name": True}


class GraphEdge(BaseModel):
    id: str
    source: str
    target: str
    label: str | None = None
    property: str | None = None
    classes: list[str] | None = None
    synthetic: bool | None = None
    attributes: dict[str, Any] | None = None
    attribute_state: dict[str, AttributeState] | None = Field(default=None, alias="attributeState")
    provenance: ProvenanceInfo | None = None

    model_config = {"populate_by_name": True}


class TruncationInfo(BaseModel):
    shown: int
    total: int | None = None
    reason: str


class AdmissionRefusalInfo(BaseModel):
    code: str
    message: str


class RefusalInfo(BaseModel):
    code: str
    message: str


class StaleSourceInfo(BaseModel):
    source: str
    as_of: str | None = Field(default=None, alias="asOf")

    model_config = {"populate_by_name": True}


class GraphViewMeta(BaseModel):
    abstraction_level: Literal["classSummary", "instance"] = Field(
        default="instance", alias="abstractionLevel"
    )
    partial: bool | None = None
    failed_sources: list[str] | None = Field(default=None, alias="failedSources")
    truncated: TruncationInfo | None = None
    admission_refusal: AdmissionRefusalInfo | None = Field(default=None, alias="admissionRefusal")
    refusal: RefusalInfo | None = None
    withheld_sources: int | None = Field(default=None, ge=0, alias="withheldSources")
    stale_sources: list[StaleSourceInfo] | None = Field(default=None, alias="staleSources")
    seedless: bool | None = None

    model_config = {"populate_by_name": True}


class GraphView(BaseModel):
    nodes: list[GraphNode] = Field(default_factory=list)
    edges: list[GraphEdge] = Field(default_factory=list)
    meta: GraphViewMeta | None = None


# What a caller asks with. A field that is not known is refused: a misspelled filter that was passed
# over would answer with everything.


class LoadRequest(BaseModel):
    class_iris: list[str] | None = Field(default=None, alias="classIris")
    limit: int = Field(default=200, ge=1, le=PERFORMANCE_BUDGETS["admission_refusal_nodes"])
    abstraction_level: Literal["classSummary", "instance"] = Field(
        default="instance", alias="abstractionLevel"
    )
    timeout_ms: int = Field(
        default=PERFORMANCE_BUDGETS["default_query_timeout_ms"],
        alias="timeoutMs",
        ge=100,
        le=PERFORMANCE_BUDGETS["max_query_timeout_ms"],
    )

    model_config = {"populate_by_name": True, "extra": "forbid"}


class ExpandRequest(BaseModel):
    seed_ids: list[str] = Field(default_factory=list, alias="seedIds")
    # The `locator` of each seed node. A backend that keeps no ids needs them to find the nodes.
    seeds: list[EntityLocator] = Field(default_factory=list)
    property_iris: list[str] | None = Field(default=None, alias="propertyIris")
    direction: Literal["out", "in", "both"] = "both"
    hops: int = Field(default=1, ge=1, le=3)
    limit: int = Field(
        default=PERFORMANCE_BUDGETS["default_expand_limit"],
        ge=1,
        le=PERFORMANCE_BUDGETS["max_expand_limit"],
    )
    order_by: str | None = Field(default=None, alias="orderBy")
    timeout_ms: int = Field(
        default=PERFORMANCE_BUDGETS["default_query_timeout_ms"],
        alias="timeoutMs",
        ge=100,
        le=PERFORMANCE_BUDGETS["max_query_timeout_ms"],
    )

    model_config = {"populate_by_name": True, "extra": "forbid"}

    @model_validator(mode="after")
    def _has_a_seed(self) -> ExpandRequest:
        if not self.seed_ids and not self.seeds:
            raise ValueError("expansion needs at least one of seedIds and seeds")
        return self


QueryLanguage = Literal["sparql", "cypher", "aql"]

# The longest that a query and a question in words may be.
MAX_QUERY_LENGTH = 20_000
MAX_QUESTION_LENGTH = 2_000


# A saved query in Turtle also holds its description and inputs, and escapes.
MAX_TEMPLATE_LENGTH = 2 * MAX_QUERY_LENGTH
MAX_TEMPLATES = 100

InputValue = Annotated[str, Field(max_length=MAX_QUESTION_LENGTH)] | bool | int | float
TemplateText = Annotated[str, Field(min_length=1, max_length=MAX_TEMPLATE_LENGTH)]


class QueryRequest(BaseModel):
    """A query as a caller wrote it, or a saved one with the values of its inputs. Its answer is
    drawn."""

    language: QueryLanguage = "sparql"
    query: str | None = Field(default=None, min_length=1, max_length=MAX_QUERY_LENGTH)
    template: TemplateText | None = None
    inputs: dict[str, InputValue] = Field(default_factory=dict, max_length=50)
    # Nodes of the graph for inputs that take an instance of a class. Each is found by its keys. With
    # it, also an empty one, the query is an action: it also selects the keys of what it finds.
    nodes: dict[str, EntityLocator] | None = Field(default=None, max_length=10)
    limit: int = Field(default=200, ge=1, le=PERFORMANCE_BUDGETS["admission_refusal_nodes"])
    timeout_ms: int = Field(
        default=PERFORMANCE_BUDGETS["default_query_timeout_ms"],
        alias="timeoutMs",
        ge=100,
        le=PERFORMANCE_BUDGETS["max_query_timeout_ms"],
    )

    model_config = {"populate_by_name": True, "extra": "forbid"}

    @model_validator(mode="after")
    def _is_one_query(self) -> QueryRequest:
        if (self.query is None) == (self.template is None):
            raise ValueError("give either query or template")
        if (self.inputs or self.nodes is not None) and self.template is None:
            raise ValueError("only a template has inputs")
        if self.inputs.keys() & (self.nodes or {}).keys():
            raise ValueError("an input takes a value or a node")
        return self


_IRI = r'^[A-Za-z][A-Za-z0-9+.\-]*:[^\x00-\x20<>"{}|\\^`]+$'
IRI = Annotated[str, Field(max_length=500, pattern=_IRI)]


End = Literal["source", "target"]


class TemplateInput(BaseModel):
    """What a saved query asks for before it runs: `$name` in its text."""

    name: str = Field(max_length=100, pattern=r'^[^\x00-\x20<>"{}|\\^`#/]+$')
    # One of these: a value of a datatype, or an instance of a class by its IRI.
    datatype: IRI | None = None
    class_iri: IRI | None = Field(default=None, alias="classIri")
    optional: bool = False
    # Said by a reading: the query uses it where no node can go, only an IRI.
    no_node: bool | None = Field(default=None, alias="noNode")
    # Said by a reading: from an edge, it takes the node that this names. Its path marks it.
    end: End | None = None
    # Of one for a value: the property that it stands for, if it is one (`sh:path`). What is selected can
    # fill it with its own value there. The name of an input is that of its property.
    property: IRI | None = None

    model_config = {"populate_by_name": True, "extra": "forbid"}


class SavedTemplate(BaseModel):
    """A saved query: an ontology query template, and what it holds."""

    iri: IRI
    label: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2_000)
    sparql: str = Field(min_length=1, max_length=MAX_QUERY_LENGTH)
    inputs: list[TemplateInput] = Field(default_factory=list, max_length=50)
    # Questions in words that it answers.
    examples: list[Annotated[str, Field(max_length=MAX_QUESTION_LENGTH)]] = Field(
        default_factory=list, max_length=20
    )
    # What it is offered on as an action (`tq:template`): classes for their instances, relationships
    # for their edges, and for the empty canvas the ontology or `cgv:Canvas`. Without it a change
    # leaves this as it is. The length of the Turtle is what limits them.
    offered_on: list[IRI] | None = Field(
        default=None, alias="offeredOn", max_length=MAX_TEMPLATE_LENGTH
    )
    # The form to keep. A caller that changes a saved query gives it as it was, and what else it
    # holds stays.
    turtle: str | None = None

    model_config = {"populate_by_name": True, "extra": "forbid"}


class TemplateReading(BaseModel):
    """A saved query as it was read. With a `problem` and a template, the library refuses it as a
    template: without inputs it can still run. With no template it cannot be read."""

    template: SavedTemplate | None = None
    problem: str | None = None


class ReadTemplatesRequest(BaseModel):
    # One that is too long is a problem of its own, and not of the others.
    templates: list[str] = Field(max_length=MAX_TEMPLATES)

    model_config = {"extra": "forbid"}


class TranslateRequest(BaseModel):
    """A question in words, to be turned into a query."""

    question: str = Field(min_length=1, max_length=MAX_QUESTION_LENGTH)
    timeout_ms: int = Field(
        default=PERFORMANCE_BUDGETS["default_query_timeout_ms"],
        alias="timeoutMs",
        ge=100,
        le=PERFORMANCE_BUDGETS["max_query_timeout_ms"],
    )

    model_config = {"populate_by_name": True, "extra": "forbid"}


class TranslatedQuestion(BaseModel):
    language: QueryLanguage = "sparql"
    query: str
    # The words of the question that the query does not use, as far as the source can tell. None
    # of them is no promise that the query says all of the question.
    unmatched: list[str] = Field(default_factory=list)


class ActionQueryDef(BaseModel):
    language: QueryLanguage
    template: str


class ActionLimits(BaseModel):
    max_elements: int | None = Field(default=None, alias="maxElements")
    timeout_ms: int | None = Field(default=None, alias="timeoutMs")

    model_config = {"populate_by_name": True}


class ConceptualActionDef(BaseModel):
    id: str
    label: str
    description: str | None = None
    target: Literal["node", "edge", "canvas", "selection"]
    applicable_types: list[str] = Field(default_factory=list, alias="applicableTypes")
    query: ActionQueryDef
    limits: ActionLimits | None = None
    read_only: Literal[True] = Field(default=True, alias="readOnly")
    database_local: bool | None = Field(default=None, alias="databaseLocal")
    parameters: list[dict[str, Any]] | None = None
    permission_ref: str | None = Field(default=None, alias="permissionRef")
    audit_tag: str | None = Field(default=None, alias="auditTag")

    model_config = {"populate_by_name": True}


class ValidationDiagnostic(BaseModel):
    path: str
    code: str
    message: str
    suggestion: str | None = None


class ValidationResult(BaseModel):
    valid: bool
    errors: list[ValidationDiagnostic] = Field(default_factory=list)
    warnings: list[ValidationDiagnostic] = Field(default_factory=list)


@runtime_checkable
class ConceptualBackend(Protocol):
    """Source-neutral conceptual backend protocol.

    A backend loads a conceptual graph from one kind of store. What it cannot answer it raises as
    a `BackendError`. `adapters.arangodb` and `adapters.fabric` implement it.
    """

    def supported_query_languages(self) -> list[QueryLanguage]: ...

    def list_sources(self) -> list[SourceRef]: ...

    def get_ontology(self, source: SourceRef) -> OntologyModel: ...

    def load_subgraph(self, source: SourceRef, request: LoadRequest) -> GraphView: ...

    def expand_nodes(self, source: SourceRef, request: ExpandRequest) -> GraphView: ...

    def execute_query(
        self,
        source: SourceRef,
        language: QueryLanguage,
        query: str,
        params: dict[str, Any],
        *,
        limit: int = 200,
        timeout_ms: int = 15_000,
    ) -> GraphView: ...

    def list_actions(self, source: SourceRef) -> list[ConceptualActionDef]: ...

    def execute_action(
        self,
        source: SourceRef,
        action_id: str,
        selection: list[str],
        params: dict[str, Any] | None = None,
    ) -> GraphView: ...


@runtime_checkable
class NodeBackend(Protocol):
    """A `ConceptualBackend` whose queries can start from a node, as an action does. The source has
    no IRI for a node, so what finds it is part of the query."""

    def node_pattern(
        self, source: SourceRef, locator: EntityLocator, class_iri: str, *, timeout_ms: int = 15_000
    ) -> str:
        """The triples and filters that only this node fits, as `?node`. It is to stand where a
        query wants an instance of the class."""
        ...

    def with_keys(self, source: SourceRef, query: str, nodes: list[str]) -> str:
        """The query, and what its answer needs to be drawn around the nodes in these variables."""
        ...


@runtime_checkable
class QuestionBackend(Protocol):
    """A `ConceptualBackend` that also takes questions in words."""

    def translate_question(
        self, source: SourceRef, question: str, *, timeout_ms: int = 15_000
    ) -> TranslatedQuestion:
        """The query that a question comes to. It is not run."""
        ...
