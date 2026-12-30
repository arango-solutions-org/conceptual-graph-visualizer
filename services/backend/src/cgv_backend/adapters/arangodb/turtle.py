"""Reads an OWL ontology in Turtle: the concepts as an `OntologyModel`, and of the physical mapping
only what decides which queries the service can answer."""

from __future__ import annotations

from dataclasses import dataclass, field

from rdflib import OWL, RDF, RDFS, SKOS, Graph, Literal, URIRef
from rdflib.collection import Collection
from rdflib.plugins.parsers.notation3 import RDFSink, SinkParser
from rdflib.term import Node

from cgv_backend.errors import BackendError
from cgv_backend.protocol import ClassDef, OntologyModel, OntologyRef, PropertyDef, SubClassEdge
from cgv_backend.styles import label_of, read_styles
from cgv_backend.templates import BASE, carried_templates

# The service reads the mapping under any of these names.
_MAPPING = (
    "http://arangodb.com/schema/physical#",
    "https://arango.solutions/phys#",
    "https://arango-schema-mapper.example.org/phys#",
)


def _iris(graph: Graph, subject: Node, predicate: URIRef) -> list[str]:
    return sorted({str(o) for o in graph.objects(subject, predicate) if isinstance(o, URIRef)})


def _classes(graph: Graph, subject: Node, predicate: URIRef) -> list[str]:
    """The classes that a domain or range names, one by one or as a union."""
    found = set(_iris(graph, subject, predicate))
    for value in graph.objects(subject, predicate):
        for members in graph.objects(value, OWL.unionOf):
            found |= {str(m) for m in Collection(graph, members) if isinstance(m, URIRef)}
    return sorted(found)


def _names(graph: Graph, classes: set[str]) -> dict[str, str]:
    """By class, the property that names its instances: one below `rdfs:label` in the ontology.
    One whose domain names no class is for all that have no other, by themselves or from above."""
    found: dict[str, str] = {}
    for_any: list[str] = []
    for general in (RDFS.label, SKOS.prefLabel):
        below = graph.transitive_subjects(RDFS.subPropertyOf, general)
        for prop in sorted(p for p in below if isinstance(p, URIRef)):
            if (prop, RDF.type, OWL.DatatypeProperty) in graph:
                domain = classes.intersection(_classes(graph, prop, RDFS.domain))
                for class_iri in domain:
                    found.setdefault(class_iri, str(prop))
                if not domain:
                    for_any.append(str(prop))
    if for_any:
        named = set(found)
        for class_iri in classes:
            above = graph.transitive_objects(URIRef(class_iri), RDFS.subClassOf)
            if named.isdisjoint(str(c) for c in above):
                found[class_iri] = for_any[0]
    return found


def _keys(graph: Graph, iri: URIRef) -> list[str] | None:
    """The class's key. Of several, always the same one."""
    keys = [
        [str(item) for item in Collection(graph, head)] for head in graph.objects(iri, OWL.hasKey)
    ]
    return min((key for key in keys if key), default=None)


@dataclass
class Storage:
    """What the service can be asked. Nothing here says where anything is stored."""

    # A parent class whose instances are all stored as its subclasses.
    only_a_parent: set[str] = field(default_factory=set)
    # Classes that the service does not know, since they are not `owl:Class`.
    unknown: set[str] = field(default_factory=set)
    # Classes that already stand for their subclasses in a query.
    with_subclasses: set[str] = field(default_factory=set)
    # Relationships that are not stored as edges, so that they cannot be followed.
    not_edges: set[str] = field(default_factory=set)
    # The datatype of each property that declares one. The service compares keys by it.
    ranges: dict[str, str] = field(default_factory=dict)
    # Properties whose values come one to a row.
    one_to_a_row: set[str] = field(default_factory=set)


def _storage(graph: Graph) -> Storage:
    said: dict[str, dict[str, str]] = {}
    for name in ("mappingStyle", "collectionName", "triplesCollection", "edgeCollectionName"):
        for namespace in _MAPPING:
            for subject, value in graph.subject_objects(URIRef(namespace + name)):
                said.setdefault(str(subject), {}).setdefault(name, str(value))
    one_to_a_row = {
        str(subject)
        for namespace in _MAPPING
        for subject, value in graph.subject_objects(URIRef(namespace + "multiValued"))
        if str(value).strip().lower() in ("true", "1", "yes")
    }
    declared = {str(s) for s in graph.subjects(RDF.type, OWL.Class)}
    parents = {str(o) for s, o in graph.subject_objects(RDFS.subClassOf) if s != o}
    # The service looks for a collection of the class's name if the mapping names none. For a
    # parent there is mostly none, but if nothing is mapped there may as well be.
    # A class of a triple store has its relationships in there too, and need not say so.
    triples = any(says.get("mappingStyle") == "RPT" for says in said.values())
    some_mapped = any(iri in declared for iri in said)
    return Storage(
        only_a_parent={c for c in declared & parents if some_mapped and c not in said},
        unknown={str(s) for s in graph.subjects(RDF.type, RDFS.Class)} - declared,
        with_subclasses={c for c, says in said.items() if says.get("mappingStyle") == "UNION"},
        not_edges={
            str(s)
            for s in graph.subjects(RDF.type, OWL.ObjectProperty)
            if not triples
            and "edgeCollectionName" not in said.get(str(s), {})
            and said.get(str(s), {}).get("mappingStyle") != "RPT_EDGE"
        },
        ranges={
            str(s): ranges[0]
            for s in graph.subjects(RDF.type, OWL.DatatypeProperty)
            if len(ranges := _iris(graph, s, RDFS.range)) == 1
        },
        one_to_a_row=one_to_a_row,
    )


class _AsWritten(RDFSink):
    """Keeps the text of a value. `rdflib` would make `+00:00` of the `Z` of a time and drop its
    `.000`, and a rule in the ontology is compared with the text that the data has."""

    def newLiteral(self, s: str, dt: URIRef | None, lang: str | None) -> Literal:
        return Literal(s, lang=None if dt else lang, datatype=dt, normalize=False)


def _parse(turtle: str) -> Graph:
    graph = Graph()
    try:
        # What `graph.parse` does, but for the sink.
        parser = SinkParser(_AsWritten(graph), baseURI=BASE, turtle=True)
        parser.loadBuf(turtle)
    except Exception as error:  # rdflib raises several unrelated kinds
        raise BackendError(
            "BAD_ONTOLOGY", "The ontology is not valid Turtle.", detail=str(error)
        ) from error
    return graph


def _own_names(graph: Graph) -> list[URIRef]:
    own = graph.subjects(RDF.type, OWL.Ontology)
    return sorted(iri for iri in own if isinstance(iri, URIRef))


def declared_ref(turtle: str, ref: OntologyRef) -> OntologyRef:
    """`ref` with the name and version that an ontology gives itself, so that two sources of one
    ontology say the same. For a file that someone wrote: one that was inferred from a database is
    named by the tool, the same for every database. A file of several ontologies does not say which
    of them it is, and one that cannot be read is reported when it is used."""
    try:
        graph = _parse(turtle)
    except BackendError:
        return ref
    own = _own_names(graph)
    # `<>` is no name.
    if len(own) != 1 or str(own[0]).startswith(("file:", BASE)):
        return ref
    said = (graph.objects(own[0], OWL.versionInfo), graph.objects(own[0], OWL.versionIRI))
    versions = [text for values in said for text in sorted(str(v).strip() for v in values) if text]
    update = {"ontology_id": str(own[0]).rstrip("#/"), "version": [*versions, ref.version][0]}
    return ref.model_copy(update=update)


def read_turtle(turtle: str, ref: OntologyRef) -> tuple[OntologyModel, Storage]:
    graph = _parse(turtle)

    def of_type(*types: URIRef) -> list[URIRef]:
        found = {s for t in types for s in graph.subjects(RDF.type, t) if isinstance(s, URIRef)}
        return sorted(found)

    classes = of_type(OWL.Class, RDFS.Class)
    known = {str(iri) for iri in classes}
    objects = of_type(OWL.ObjectProperty)
    properties = [(iri, "object") for iri in objects]
    properties += [(iri, "datatype") for iri in of_type(OWL.DatatypeProperty) if iri not in objects]
    storage = _storage(graph)
    names = _names(graph, known)
    # A file of several does not say which of them it is.
    own = _own_names(graph)
    ontology = OntologyModel(
        ref=ref,
        iri=str(own[0]) if len(own) == 1 else None,
        classes=[
            ClassDef(
                iri=str(iri),
                label=label_of(graph, iri),
                keyFields=_keys(graph, iri),
                labelProperty=names.get(str(iri)),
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
                label=label_of(graph, iri),
                kind="object" if kind == "object" else "datatype",
                domain=_classes(graph, iri, RDFS.domain),
                range=_classes(graph, iri, RDFS.range),
                inverseOf=next(iter(_iris(graph, iri, OWL.inverseOf)), None),
                unsupportedInMvp=True if str(iri) in storage.not_edges else None,
            )
            for iri, kind in properties
        ],
        styles=read_styles(graph, map(str, objects)),
        queries=carried_templates(graph),
    )
    return ontology, storage
