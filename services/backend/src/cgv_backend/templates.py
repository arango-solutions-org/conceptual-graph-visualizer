"""Saved queries, as ontology query templates (`CGV-FR-13`).

A saved query is one `tq:QueryTemplate` in Turtle, so that it can move into an ontology as it is.
What a template may hold, and how values get into it, is decided by the library
`ontology-query-templates`. This only writes and reads them, and says what the library says.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import replace
from threading import Lock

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
from ontology_query_templates.namespace import local_name
from pydantic import ValidationError
from rdflib import BNode, Graph, Literal, URIRef
from rdflib.namespace import OWL, RDF, RDFS, SH, SKOS, XSD
from rdflib.plugins.sparql import prepareQuery
from rdflib.plugins.sparql.algebra import traverse
from rdflib.plugins.sparql.parserutils import CompValue
from rdflib.term import Node

from cgv_backend.adapters.sparql import naming
from cgv_backend.errors import BackendError
from cgv_backend.protocol import (
    MAX_TEMPLATE_LENGTH,
    End,
    EntityLocator,
    InputValue,
    SavedTemplate,
    StoredTemplate,
    TemplateInput,
    TemplateReading,
)
from cgv_backend.styles import CGV

BAD_TEMPLATE = "BAD_TEMPLATE"
# Names in a template or an ontology that are not whole are read against this. Without it rdflib takes the folder
# that the service runs in.
BASE = "https://relative.invalid/"
# What the inputs of a query that is written here are called in RDF: this, and their name.
_INPUT = "urn:cgv:input#"
# The inputs that take the nodes at the ends of an edge. A property that is only called so is none.
_ENDS: Mapping[URIRef, End] = {
    URIRef(CGV + "sourceNode"): "source",
    URIRef(CGV + "targetNode"): "target",
}
# The library reads a query again for each of its inputs. This much, in characters read, takes it
# about a second.
_MOST_WORK = 50_000
# The variable of a node that goes into a query, before the library makes it one of its own.
_NODE = "node"
_ANY = URIRef("urn:cgv:any")
# Stands for the variables of all nodes, until they are known.
_NODES = "cgv_all_nodes"
Find = Callable[[EntityLocator, str], str]
# Held around each call that parses SPARQL. The parser below rdflib finds out on its first texts how to
# call its own functions. Two threads that do so at once leave it broken until the process ends.
_PARSING = Lock()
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
        graph = Graph().parse(data=turtle, format="turtle", publicID=BASE)
    except Exception as error:  # rdflib raises many kinds for a text that is not Turtle
        raise BackendError(BAD_TEMPLATE, "The saved query is not Turtle.") from error
    try:
        found = load_templates(graph).templates
    except TemplateError as error:
        raise BackendError(BAD_TEMPLATE, "The saved query is not a query template.") from error
    if not found and any(isinstance(each, BNode) for each in graph.objects(None, TQ.template)):
        raise BackendError(BAD_TEMPLATE, "A query of an ontology needs an IRI.")
    if len(found) != 1:
        raise BackendError(BAD_TEMPLATE, "A saved query is one query template.")
    return graph, found[0]


def _work(template: QueryTemplate) -> int:
    return len(template.sparql) * (1 + len(template.parameters))


def _refusal(template: QueryTemplate) -> str | None:
    if _work(template) > _MOST_WORK:
        return "The query is too long for so many inputs."
    try:
        with _PARSING:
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
    problem = _refusal(template)
    known = {each.name: each for each in template.parameters}
    for each in saved.inputs:
        # To look costs as much as the check did. Without it the input may take one.
        if problem is None and each.class_iri and work + _work(template) <= most:
            work += _work(template)
            each.no_node = True if _tried(template, known[each.name]) is None else None
    return TemplateReading(template=saved, problem=problem), work


def _property(each: Parameter) -> str | None:
    """What an input for a value stands for. One that the service could not take back is only asked for."""
    if each.class_iri is not None or each.path.startswith(_INPUT):
        return None
    try:
        return TemplateInput(name=each.name, property=str(each.path)).property
    except ValidationError:
        return None


def _label(graph: Graph, template: QueryTemplate) -> str:
    # Of several, in as many languages, always the same one.
    label = min(filter(None, map(str, graph.objects(template.iri, RDFS.label))), default=None)
    return str(label or template.description or template.local_name)


def _held(turtle: str, graph: Graph, template: QueryTemplate) -> SavedTemplate:
    def place(name: str) -> int:
        # The library reads the inputs in no order, so they go as the query has them.
        found = re.search(rf"\${re.escape(name)}\b", template.select)
        return found.start() if found else len(template.select)

    return SavedTemplate(
        iri=str(template.iri),
        label=_label(graph, template),
        description=template.description or None,
        sparql=template.sparql,
        inputs=[
            TemplateInput(
                name=each.name,
                datatype=each.datatype and str(each.datatype),
                classIri=each.class_iri and str(each.class_iri),
                optional=each.optional,
                end=_ENDS.get(each.path) if each.class_iri else None,
                property=_property(each),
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


def carried_templates(graph: Graph) -> list[StoredTemplate] | None:
    """The templates in an ontology, each as a text of its own, so that a bad one is a problem of its
    own (`CGV-FR-14`). None if it has none."""
    found = set(graph.subjects(RDF.type, TQ.QueryTemplate)) | set(graph.objects(None, TQ.template))
    # One without an IRI cannot be used. It is there so that someone is told.
    texts = [(str(each) if isinstance(each, URIRef) else "", _alone(graph, each)) for each in found]
    return [StoredTemplate(iri=iri, turtle=turtle) for iri, turtle in sorted(texts)] or None


def _is_writable(triple: tuple[Node, Node, Node]) -> bool:
    try:
        return all(isinstance(each, BNode) or each.n3() for each in triple)
    # What rdflib raises for an IRI with a space or a brace, which it does read.
    except Exception:  # noqa: BLE001
        return False


def _alone(graph: Graph, template: Node) -> str:
    """What an ontology says of one template, with the prefixes that it declares for it. What
    cannot be written is left out, and if it mattered the reading of the template says so."""
    own = Graph()

    def add(triple: tuple[Node, Node, Node]) -> None:
        if _is_writable(triple):
            own.add(triple)

    for prefix, namespace in graph.namespaces():
        own.bind(prefix, namespace)
    own.bind("tq", TQ)
    for triple in graph.triples((None, TQ.template, template)):
        add(triple)
    pending, seen = [template], {template}

    def follow(triple: tuple[Node, Node, Node]) -> None:
        add(triple)
        if triple[2] not in seen:
            seen.add(triple[2])
            pending.append(triple[2])

    # Where the prefixes are declared, only the declarations are about the template.
    # That can be the template itself.
    holders, visited = list(graph.objects(template, SH.prefixes)), set[Node]()
    while holders:
        holder = holders.pop()
        if holder in visited:
            continue
        visited.add(holder)
        for triple in graph.triples((holder, SH.declare, None)):
            follow(triple)
        for triple in graph.triples((holder, OWL.imports, None)):
            add(triple)
            holders.append(triple[2])
    while pending:
        for triple in graph.triples((pending.pop(), None, None)):
            # An input or a column can have an IRI of its own.
            if isinstance(triple[2], BNode) or triple[1] in (SH.parameter, TQ.returns):
                follow(triple)
            else:
                add(triple)
    try:
        return own.serialize(format="turtle")
    # It sorts what it writes, and some values cannot be compared, such as a decimal that is none.
    except Exception:  # noqa: BLE001
        return ""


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


def _path(each: TemplateInput, before: URIRef | None) -> URIRef:
    """What an input stands for. The library takes its name from it."""
    if each.property is not None and each.class_iri is None:
        if local_name(URIRef(each.property)) != each.name:
            raise BackendError(
                BAD_TEMPLATE, f"The input {each.name} does not have the name of its property."
            )
        return URIRef(each.property)
    if before is not None and not before.startswith(_INPUT):
        return before
    end = URIRef(CGV + each.name)
    return end if each.class_iri and end in _ENDS else URIRef(_INPUT + each.name)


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
    for i, each in enumerate(sorted(parts.inputs, key=lambda each: each.name)):
        # The text has them in the order of these ids. `rdflib` would choose random ones.
        blank = BNode(f"input{i:06}")
        graph.add((iri, SH.parameter, blank))
        graph.add((blank, SH.path, _path(each, paths.get(each.name))))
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


def _finder(name: str, class_iri: URIRef, pattern: str) -> QueryTemplate:
    """A template that finds one node, for sources that have no IRI for it. It is flat, so that a
    data fabric takes it too."""
    return QueryTemplate(
        iri=URIRef(f"urn:cgv:node-for:{name}"),
        local_name=f"urn:cgv:node-for:{name}",
        select=f"SELECT ?{_NODE} WHERE {{ {pattern} }}",
        returns=(ReturnColumn(var=_NODE, class_iri=class_iri),),
    )


def _finds(name: str, template: QueryTemplate, node: EntityLocator, find: Find) -> QueryTemplate:
    wanted = next((each for each in template.parameters if each.name == name), None)
    if wanted is None:
        raise BackendError("BAD_INPUT", f"The query has no input {name}.")
    if wanted.class_iri is None:
        raise BackendError("BAD_INPUT", f"The input {name} does not take a node.")
    if not node.keys or any(value is None for value in node.keys.values()):
        raise BackendError("BAD_INPUT", f"The node for {name} has no key to find it by.")
    tried = _tried(template, wanted)
    if tried is None:
        raise BackendError("BAD_INPUT", f"The query uses {name} where a node cannot go.")
    pattern = find(node, str(wanted.class_iri))
    if _says_it_beside(tried, wanted.class_iri):
        # Said twice, a database looks for it twice. Of a class in several parts, planning that
        # can take longer than any answer.
        pattern = pattern.removeprefix(f"?{_NODE} a <{wanted.class_iri}> . ")
    return _finder(name, wanted.class_iri, pattern)


def _says_it_beside(tried: str, class_iri: URIRef) -> bool:
    """Whether a query of `_tried` itself says the class of the node, in the very group where the
    finder stands. That can also be a query within the query, which then has to say it too."""
    groups: list[set[tuple[Node, ...]]] = []

    def look(part: object) -> None:
        if isinstance(part, CompValue) and part.name == "BGP":
            groups.append(set(part.triples))

    with _PARSING:
        traverse(prepareQuery(tried).algebra, visitPre=look)
    return any(
        (node, RDF.type, class_iri) in group
        for group in groups
        for node, _, said in group
        if said == _ANY
    )


def _tried(template: QueryTemplate, wanted: Parameter) -> str | None:
    """The query with a node of the class `_ANY` in the place of an input, or none if the library
    does not let it. It cannot be within another group than what finds it, such as a branch of a
    UNION."""
    if wanted.class_iri is None:
        return None
    # The others are left out, whatever they want.
    others = tuple(replace(each, optional=each.name != wanted.name) for each in template.parameters)
    finder = _finder(wanted.name, wanted.class_iri, f"?{_NODE} a <{_ANY}> .")
    try:
        return _compiled(
            _with_columns(replace(template, parameters=others)), {}, {wanted.name: finder}
        )
    except BackendError:
        return None


def fill_template(turtle: str, inputs: Mapping[str, InputValue]) -> str:
    """The query to run. One without inputs runs as it is, also if the library refuses it: whether
    it can be answered is then for the source to say."""
    _, template = _load(turtle)
    if not template.parameters and not inputs:
        return template.sparql
    return _compiled(template, inputs, {})


def fill_from_nodes(
    turtle: str, inputs: Mapping[str, InputValue], nodes: Mapping[str, EntityLocator], find: Find
) -> tuple[str, list[str]]:
    """The query to run from some nodes, and the variables that they are in. `find` gives the
    pattern of a node that is to be of a class, as `NodeBackend.node_pattern` does."""
    _, template = _load(turtle)
    if refusal := _refusal(template):
        raise BackendError("BAD_INPUT", refusal)
    finds = {name: _finds(name, template, nodes[name], find) for name in sorted(nodes)}
    query = _compiled(_with_columns(template, bool(finds)), inputs, finds)
    # The library gives each a name that the query does not have yet.
    made = rf"[?$](oqt[0-9]+_{_NODE})\b"
    names = sorted(set(re.findall(made, query)) - set(re.findall(made, template.sparql)))
    return query.replace(f"?{_NODES}", " ".join(f"?{name}" for name in names)), names


def shown_query(turtle: str, query: str, nodes: Sequence[str]) -> str:
    """A query of a template for a reader: what it is for, and the names that the library made up
    without what makes them its own. It asks for the same. `nodes` are the inputs that took one."""
    graph, template = _load(turtle)
    taken = set(re.findall(r"[?$](\w+)", query))
    new: dict[str, str] = {}
    for made in sorted(taken - set(re.findall(r"[?$](\w+)", template.sparql))):
        if not (parts := re.fullmatch(r"oqt[0-9]+_(\w+)", made)):
            continue
        # Of several, it is not known here which is which.
        wanted = nodes[0] if parts[1] == _NODE and len(nodes) == 1 else parts[1]
        if wanted not in taken and not wanted[0].isdigit():
            taken.add(wanted)
            new[made] = wanted
    text = re.sub(r"([?$])(\w+)", lambda each: each[1] + new.get(each[2], each[2]), query)
    said = [
        " ".join(each.split()).rstrip(".")
        for each in (_label(graph, template), template.description)
    ]
    return "".join(f"# {each}.\n" for each in dict.fromkeys(said) if each) + text


def _with_columns(template: QueryTemplate, nodes: bool = True) -> QueryTemplate:
    """The template with its columns by name. With `SELECT *` the library adds no node to it."""
    inputs = {each.name for each in template.parameters}
    with _PARSING:
        columns = [str(each) for each in prepareQuery(template.sparql).algebra.PV]
    own = [name for name in columns if name not in inputs]
    if not own and not nodes:
        return template
    # All of them can be inputs. Then the nodes are what there is to select.
    return replace(template, select=naming(template.select, own or [_NODES]))


def _compiled(
    template: QueryTemplate, inputs: Mapping[str, InputValue], finds: Mapping[str, QueryTemplate]
) -> str:
    if refusal := _refusal(template):
        raise BackendError("BAD_INPUT", refusal)
    found = {name: PlanNode(use=str(each.iri), output=_NODE) for name, each in finds.items()}
    try:
        plan = Plan(PlanNode(use=str(template.iri), inputs={**inputs, **found}))
        catalog = TemplateCatalog((template, *finds.values()))
        with _PARSING:
            return str(compile_plan(plan, catalog, inline_flat=True).sparql)
    except TemplateError as error:
        raise BackendError("BAD_INPUT", _said(error, template)) from error
