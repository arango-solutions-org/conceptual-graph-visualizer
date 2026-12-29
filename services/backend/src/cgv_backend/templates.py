"""Saved queries, as ontology query templates (`CGV-FR-13`).

A saved query is one `tq:QueryTemplate` in Turtle, so that it can move into an ontology as it is.
What a template may hold, and how values get into it, is decided by the library
`ontology-query-templates`. This only writes and reads them, and says what the library says.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping

from ontology_query_templates import (
    TQ,
    Parameter,
    Plan,
    PlanNode,
    QueryTemplate,
    ReturnColumn,
    TemplateCatalog,
    TemplateError,
    check_template,
    compile_plan,
    load_templates,
)
from pydantic import ValidationError
from rdflib import BNode, Graph, Literal, URIRef
from rdflib.namespace import RDF, RDFS, SH, SKOS, XSD

from cgv_backend.adapters.sparql import fits, iri, large_number, literal
from cgv_backend.errors import BackendError
from cgv_backend.projector import widen_fabric_query
from cgv_backend.protocol import (
    MAX_TEMPLATE_LENGTH,
    EntityLocator,
    InputValue,
    OntologyModel,
    SavedTemplate,
    TemplateInput,
    TemplateReading,
)
from cgv_backend.summary import identity_keys

BAD_TEMPLATE = "BAD_TEMPLATE"
# Names in a template that are not whole are read against this. Without it rdflib takes the folder
# that the service runs in.
_BASE = "https://relative.invalid/"
# What the inputs of a query that is written here are called in RDF: this, and their name.
_INPUT = "urn:cgv:input#"
# The library reads a query again for each of its inputs. This much, in characters read, takes it
# about a second.
_MOST_WORK = 50_000
_TOO_MUCH = "The saved query holds more than can be read here."


def _said(error: TemplateError, template: QueryTemplate) -> str:
    """What the library says, without the names that a reader never sees."""
    text = str(error)
    for name in (str(template.iri), template.local_name):
        text = text.replace(f"{name}: ", "").replace(f"{name}.", "")
    text = text.replace(str(XSD), "").replace("sh:select", "the query")
    # The name of an input stays as its author wrote it.
    if not any(text.startswith(f"{each.name} ") for each in template.parameters):
        text = text[:1].upper() + text[1:]
    return text.rstrip(".") + "."


def _load(turtle: str) -> tuple[Graph, QueryTemplate]:
    try:
        graph = Graph().parse(data=turtle, format="turtle", publicID=_BASE)
    except Exception as error:  # rdflib raises many kinds for a text that is not Turtle
        raise BackendError(BAD_TEMPLATE, "The saved query is not Turtle.") from error
    try:
        found = load_templates(graph).templates
    except TemplateError as error:
        raise BackendError(BAD_TEMPLATE, "The saved query is not a query template.") from error
    if len(found) != 1:
        raise BackendError(BAD_TEMPLATE, "A saved query is one query template.")
    return graph, found[0]


def _work(template: QueryTemplate) -> int:
    return len(template.sparql) * (1 + len(template.parameters))


def _refusal(template: QueryTemplate) -> str | None:
    if _work(template) > _MOST_WORK:
        return "The query is too long for so many inputs."
    try:
        check_template(template)
    except TemplateError as error:
        return _said(error, template)
    return None


def read_templates(turtles: Iterable[str]) -> list[TemplateReading]:
    """Saved queries, each with what the library has against it. When many long ones have been
    checked the rest is only read. They are checked before they run in any case."""
    left = 4 * _MOST_WORK
    readings = []
    for turtle in turtles:
        reading, work = _read(turtle, left)
        left -= work
        readings.append(reading)
    return readings


def _read(turtle: str, most: int = _MOST_WORK) -> tuple[TemplateReading, int]:
    if len(turtle) > MAX_TEMPLATE_LENGTH:
        return TemplateReading(problem=_TOO_MUCH), 0
    try:
        graph, template = _load(turtle)
        saved = _held(turtle, graph, template)
    except BackendError as error:
        return TemplateReading(problem=error.message), 0
    except ValidationError:
        return TemplateReading(problem=_TOO_MUCH), 0
    work = min(_work(template), _MOST_WORK)
    if work > most:
        return TemplateReading(template=saved), 0
    return TemplateReading(template=saved, problem=_refusal(template)), work


def _held(turtle: str, graph: Graph, template: QueryTemplate) -> SavedTemplate:
    def place(name: str) -> int:
        # The library reads the inputs in no order, so they go as the query has them.
        found = re.search(rf"\${re.escape(name)}\b", template.select)
        return found.start() if found else len(template.select)

    label = graph.value(template.iri, RDFS.label)
    return SavedTemplate(
        iri=str(template.iri),
        label=str(label or template.description or template.local_name),
        description=template.description or None,
        sparql=template.sparql,
        inputs=[
            TemplateInput(
                name=each.name,
                datatype=each.datatype and str(each.datatype),
                classIri=each.class_iri and str(each.class_iri),
                optional=each.optional,
            )
            for each in sorted(template.parameters, key=lambda each: (place(each.name), each.name))
        ],
        examples=sorted(template.examples),
        # The library knows one class of each template.
        offeredOn=sorted(
            str(each)
            for each in graph.subjects(TQ.template, template.iri)
            if isinstance(each, URIRef)
        ),
        turtle=turtle,
    )


def _cleared(parts: SavedTemplate) -> tuple[Graph, dict[str, URIRef]]:
    """The template that `parts` changes, without what they say anew, and the properties that its
    inputs stand for. What the parts do not say, such as the columns it returns, stays."""
    graph, iri = Graph(), URIRef(parts.iri)
    if parts.turtle is None:
        return graph, {}
    graph, template = _load(parts.turtle)
    if template.iri != iri:
        raise BackendError(BAD_TEMPLATE, "The saved query is another one.")
    # The text to write has the prefixes in it.
    for said in (RDFS.label, SH.description, SH.select, SH.prefixes, SKOS.example):
        graph.remove((iri, said, None))
    if parts.offered_on is not None:
        graph.remove((None, TQ.template, iri))
    for blank in list(graph.objects(iri, SH.parameter)):
        graph.remove((iri, SH.parameter, blank))
        graph.remove((blank, None, None))
    return graph, {each.name: each.path for each in template.parameters}


def write_template(parts: SavedTemplate) -> TemplateReading:
    """The Turtle of a query, and what the library has against it."""
    graph, paths = _cleared(parts)
    iri = URIRef(parts.iri)
    graph.bind("tq", TQ)
    graph.add((iri, RDF.type, TQ.QueryTemplate))
    graph.add((iri, RDFS.label, Literal(parts.label)))
    graph.add((iri, SH.select, Literal(parts.sparql)))
    if parts.description:
        graph.add((iri, SH.description, Literal(parts.description)))
    for example in parts.examples:
        graph.add((iri, SKOS.example, Literal(example)))
    for each in parts.inputs:
        blank = BNode()
        graph.add((iri, SH.parameter, blank))
        graph.add((blank, SH.path, paths.get(each.name, URIRef(_INPUT + each.name))))
        if each.datatype:
            graph.add((blank, SH.datatype, URIRef(each.datatype)))
        if each.class_iri:
            graph.add((blank, SH["class"], URIRef(each.class_iri)))
        if each.optional:
            graph.add((blank, SH.optional, Literal(True)))
    for class_iri in parts.offered_on or []:
        graph.add((URIRef(class_iri), TQ.template, iri))
    reading = _written(graph)
    columns = list(graph.objects(iri, TQ.returns))
    if reading.problem is not None and columns:
        # A changed query can lack the columns that the old one had.
        for column in columns:
            graph.remove((iri, TQ.returns, column))
            graph.remove((column, None, None))
        without = _written(graph)
        reading = without if without.problem is None else reading
    written = reading.template
    if written is None or (written.sparql, written.label) != (parts.sparql, parts.label):
        raise BackendError(BAD_TEMPLATE, "The query cannot be saved as it is written.")
    return reading


def _written(graph: Graph) -> TemplateReading:
    try:
        turtle = graph.serialize(format="turtle")
        turtle.encode()
    except ValueError as error:  # half of a surrogate pair, which JSON can hold
        raise BackendError(BAD_TEMPLATE, "The query holds text that is not Unicode.") from error
    if len(turtle) > MAX_TEMPLATE_LENGTH:
        raise BackendError(BAD_TEMPLATE, "The query is too long to be saved.")
    return _read(turtle)[0]


def _finds(
    name: str, parameter: Parameter, locator: EntityLocator, ontology: OntologyModel
) -> QueryTemplate:
    """A template that finds one node by the keys that its class declares, for sources that have no
    IRI for it. It is flat and only compares, so that a data fabric takes it too."""
    wanted = parameter.class_iri
    if wanted is None:
        raise BackendError("BAD_INPUT", f"The input {name} does not take a node.")
    keys = identity_keys(ontology, str(wanted)).keys
    if not keys or any(locator.keys.get(key) is None for key in keys):
        raise BackendError("BAD_INPUT", f"The node for {name} has no key to find it by.")
    ranges = {p.iri: p.range for p in ontology.properties if p.kind == "datatype"}
    lines = [f"?node a {iri(str(wanted))} ."]
    for i, key in enumerate(keys):
        value = locator.keys[key]
        datatype = next(iter(ranges.get(key, [])), None)
        lines.append(f"?node {iri(key)} ?part{i} .")
        if (number := large_number(value, datatype)) is not None:
            lines.append(f"FILTER(?part{i} = {literal(number)})")
        elif fits(value, datatype):
            lines.append(f"FILTER(?part{i} = {literal(value, datatype)})")
        else:
            text = value if isinstance(value, str) else literal(value)
            lines.append(f"FILTER(STR(?part{i}) = {literal(text)})")
    return QueryTemplate(
        iri=URIRef(f"urn:cgv:node-for:{name}"),
        local_name=f"urn:cgv:node-for:{name}",
        select=f"SELECT ?node WHERE {{ {' '.join(lines)} }}",
        returns=(ReturnColumn(var="node", class_iri=wanted),),
    )


def fill_template(
    turtle: str,
    inputs: Mapping[str, InputValue],
    nodes: Mapping[str, EntityLocator] | None = None,
    ontology: OntologyModel | None = None,
) -> str:
    """The query to run. One without inputs runs as it is, also if the library refuses it: whether
    it can be answered is then for the source to say. With `nodes` it also selects the keys of what
    it is about, so that its answer can be drawn around them."""
    _, template = _load(turtle)
    if nodes and ontology:
        return _fill_with_nodes(template, inputs, nodes, ontology)
    if not template.parameters and not inputs:
        return template.sparql
    return _compiled(template, inputs, {})


def _fill_with_nodes(
    template: QueryTemplate,
    inputs: Mapping[str, InputValue],
    nodes: Mapping[str, EntityLocator],
    ontology: OntologyModel,
) -> str:
    known = {each.name: each for each in template.parameters}
    if unknown := sorted(nodes.keys() - known.keys()):
        raise BackendError("BAD_INPUT", f"The query has no input {unknown[0]}.")
    finds = {name: _finds(name, known[name], nodes[name], ontology) for name in sorted(nodes)}
    return widen_fabric_query(ontology, _compiled(template, inputs, finds)).sparql


def _compiled(
    template: QueryTemplate, inputs: Mapping[str, InputValue], finds: Mapping[str, QueryTemplate]
) -> str:
    if refusal := _refusal(template):
        raise BackendError("BAD_INPUT", refusal)
    found = {name: PlanNode(use=str(each.iri), output="node") for name, each in finds.items()}
    try:
        plan = Plan(PlanNode(use=str(template.iri), inputs={**inputs, **found}))
        catalog = TemplateCatalog((template, *finds.values()))
        return str(compile_plan(plan, catalog, inline_flat=True).sparql)
    except TemplateError as error:
        raise BackendError("BAD_INPUT", _said(error, template)) from error
