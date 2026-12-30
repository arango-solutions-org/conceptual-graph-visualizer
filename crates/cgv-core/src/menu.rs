//! What a menu on the graph may offer: the relationships that the ontology gives the classes of
//! the selected nodes, and the actions declared for them. For several nodes, what all of them allow.
//! An edge has the actions on its relationship, and the empty canvas those on the ontology itself.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::ontology::{Ontology, OntologyIndex, PropertyDef};
use crate::resolve::asserted_classes;

/// Shown for a relationship that cannot be followed when the ontology does not say why.
const NOT_STORED_AS_EDGES: &str = "Traversal of relationships that are not stored as edges is not supported yet.";

/// An action that takes a node runs once for each one that is selected, so for no more than these.
const MOST_NODES: usize = 10;
const TOO_MANY_NODES: &str = "It runs for at most 10 nodes at once.";
const NO_INPUT: &str = "Its query has no input that takes this selection.";

/// Stands for the empty canvas among the types of an action, also where the ontology has no name.
const CANVAS: &str = "https://arango.ai/ns/conceptual-graph-visualizer#Canvas";

/// The node of an edge that an input takes.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum End {
    Source,
    Target,
}

/// What an action asks for. One with a class takes an instance of it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Parameter {
    name: String,
    #[serde(default)]
    class_iri: Option<String>,
    #[serde(default)]
    required: bool,
    #[serde(default)]
    end: Option<End>,
}

/// The parts of an action that decide where it is offered. Its query stays with the caller.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    id: String,
    label: String,
    /// `node`, `selection`, `edge` or `canvas`. One for anything else is not offered.
    target: String,
    /// Classes, for an edge its properties, or for the canvas the ontology. Empty means any.
    applicable_types: Vec<String>,
    #[serde(default)]
    database_local: Option<bool>,
    #[serde(default)]
    parameters: Vec<Parameter>,
}

/// The classes of a selected node, as a graph gives them.
#[derive(Debug, Default, Deserialize)]
pub struct Selected {
    #[serde(default)]
    class: Option<String>,
    #[serde(default)]
    classes: Option<Vec<String>>,
}

/// The nodes that an edge links.
#[derive(Debug, Default, Deserialize)]
pub struct Ends {
    #[serde(default)]
    source: Selected,
    #[serde(default)]
    target: Selected,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "target", rename_all = "camelCase")]
pub enum Context {
    Canvas,
    Node {
        nodes: Vec<Selected>,
    },
    #[serde(rename_all = "camelCase")]
    Edge {
        #[serde(default)]
        edge_property: Option<String>,
        #[serde(default)]
        ends: Ends,
    },
}

#[derive(Debug, Deserialize)]
pub struct MenuIn {
    ontology: Ontology,
    actions: Vec<Action>,
    context: Context,
}

/// The parameters of an action that take the nodes of an edge.
#[derive(Debug, Serialize)]
struct EdgeInputs {
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item<'a> {
    kind: &'static str,
    id: String,
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    disabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    disabled_reason: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    database_local: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    property_iri: Option<&'a str>,
    /// The parameter of the action that takes the selected node.
    #[serde(skip_serializing_if = "Option::is_none")]
    node_input: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    edge_inputs: Option<EdgeInputs>,
}

/// The properties that an instance of a class can have, as places in the ontology's list, in the
/// order of their IRIs. One without a domain is for every class.
pub fn legal_properties(index: &OntologyIndex, class: &str) -> Vec<usize> {
    let properties = &index.ontology.properties;
    let legal = |p: &PropertyDef| p.domain.is_empty() || p.domain.iter().any(|d| index.is_subclass_of(class, d));
    let mut places: Vec<usize> = (0..properties.len()).filter(|i| legal(&properties[*i])).collect();
    places.sort_by(|a, b| properties[*a].iri.cmp(&properties[*b].iri));
    places
}

/// The relationships a node with these classes can be expanded along, by IRI.
fn relationships<'a>(index: &OntologyIndex<'a>, asserted: &[&str]) -> BTreeMap<&'a str, &'a PropertyDef> {
    let Some(class) = index.resolve_effective_class(asserted).primary_class else {
        return BTreeMap::new();
    };
    let properties = &index.ontology.properties;
    legal_properties(index, &class)
        .into_iter()
        .map(|i| &properties[i])
        .filter(|p| p.kind.as_deref() == Some("object"))
        .map(|p| (p.iri.as_str(), p))
        .collect()
}

fn expand(property: &PropertyDef) -> Item<'_> {
    let label = property.label.as_deref().filter(|label| !label.is_empty()).unwrap_or(&property.iri);
    let reason = || property.unsupported_reason.as_deref().unwrap_or(NOT_STORED_AS_EDGES);
    Item {
        kind: "expand",
        id: format!("expand:{}", property.iri),
        label: format!("Expand {label}"),
        disabled: Some(property.unsupported_in_mvp),
        disabled_reason: property.unsupported_in_mvp.then(reason),
        database_local: None,
        property_iri: Some(&property.iri),
        node_input: None,
        edge_inputs: None,
    }
}

fn offer<'a>(action: &Action) -> Item<'a> {
    Item {
        kind: "action",
        id: action.id.clone(),
        label: action.label.clone(),
        disabled: None,
        disabled_reason: None,
        database_local: action.database_local,
        property_iri: None,
        node_input: None,
        edge_inputs: None,
    }
}

/// By label, with case set aside, so that "audit" is not put after "Zone".
fn by_label<'b>(actions: impl Iterator<Item = &'b Action>) -> impl Iterator<Item = &'b Action> {
    let mut found: Vec<&Action> = actions.collect();
    found.sort_by_cached_key(|a| (a.label.to_lowercase(), a.label.clone()));
    found.into_iter()
}

fn is_a(index: &OntologyIndex, asserted: &[&str], types: &[String]) -> bool {
    asserted.iter().any(|class| types.iter().any(|wanted| index.is_subclass_of(class, wanted)))
}

/// The nodes that an edge links go into the inputs marked for them, if they are of their classes. An action
/// without such inputs is offered as it is.
fn for_edge<'a>(index: &OntologyIndex, action: &Action, ends: &Ends) -> Item<'a> {
    let mut item = offer(action);
    let marked = |end: End| action.parameters.iter().filter(move |p| p.end == Some(end));
    let taking = |end: End, node: &Selected| {
        let asserted = asserted_classes(node.classes.as_deref(), node.class.as_deref());
        let fits =
            |p: &&Parameter| p.class_iri.as_ref().is_some_and(|c| is_a(index, &asserted, std::slice::from_ref(c)));
        marked(end).find(fits).map(|p| p.name.clone())
    };
    if marked(End::Source).chain(marked(End::Target)).next().is_some() {
        let taken = EdgeInputs { source: taking(End::Source, &ends.source), target: taking(End::Target, &ends.target) };
        // An input for an end is never asked for.
        let unfilled = |end: End, by: &Option<String>| by.is_none() && marked(end).any(|p| p.required);
        let none = taken.source.is_none() && taken.target.is_none();
        if none || unfilled(End::Source, &taken.source) || unfilled(End::Target, &taken.target) {
            item.disabled = Some(true);
            item.disabled_reason = Some(NO_INPUT);
        } else {
            item.edge_inputs = Some(taken);
        }
    }
    item
}

fn for_nodes<'a>(index: &OntologyIndex<'a>, actions: &[Action], nodes: &[Selected]) -> Vec<Item<'a>> {
    // Nodes with the same classes allow the same, so each set of classes is looked at once.
    let mut seen = BTreeSet::new();
    let kinds: Vec<Vec<&str>> = nodes
        .iter()
        .map(|node| asserted_classes(node.classes.as_deref(), node.class.as_deref()))
        .filter(|asserted| seen.insert(asserted.clone()))
        .collect();
    let mut each = kinds.iter().map(|asserted| relationships(index, asserted));
    let Some(mut shared) = each.next() else { return Vec::new() };
    for other in each {
        shared.retain(|iri, _| other.contains_key(iri));
    }

    let allowed = |a: &&Action| {
        (a.target == "node" || a.target == "selection")
            && (a.applicable_types.is_empty()
                || kinds.iter().all(|asserted| is_a(index, asserted, &a.applicable_types)))
    };
    // An instance of a class goes into an input for that class: into the first that must be filled, or
    // else the first. An action that takes no instance at all is offered as it is.
    let taking = |action: &Action| {
        let takes = |p: &&Parameter| {
            p.class_iri
                .as_ref()
                .is_some_and(|c| kinds.iter().all(|asserted| is_a(index, asserted, std::slice::from_ref(c))))
        };
        let fit = || action.parameters.iter().filter(takes);
        fit().find(|p| p.required).or_else(|| fit().next()).map(|p| p.name.clone())
    };
    let for_action = |action: &Action| {
        let mut item = offer(action);
        if action.parameters.iter().any(|p| p.class_iri.is_some()) {
            item.node_input = taking(action);
            let reason = match item.node_input {
                None => Some(NO_INPUT),
                Some(_) => (nodes.len() > MOST_NODES).then_some(TOO_MANY_NODES),
            };
            item.disabled = reason.map(|_| true);
            item.disabled_reason = reason;
        }
        item
    };
    shared.into_values().map(expand).chain(actions.iter().filter(allowed).map(for_action)).collect()
}

/// Relationships first, by IRI, then the actions as given. An edge and the canvas have actions
/// only, by label.
pub fn context_menu(MenuIn { ontology, actions, context }: &MenuIn) -> Vec<Item<'_>> {
    match context {
        Context::Canvas => {
            let itself = |iri: &String| iri == CANVAS || ontology.iri.as_ref() == Some(iri);
            let applies = |a: &&Action| a.applicable_types.is_empty() || a.applicable_types.iter().any(itself);
            by_label(actions.iter().filter(|a| a.target == "canvas").filter(applies)).map(offer).collect()
        }
        Context::Edge { edge_property, ends } => {
            let property = edge_property.as_ref().filter(|iri| !iri.is_empty());
            let applies =
                |a: &Action| a.applicable_types.is_empty() || property.is_some_and(|p| a.applicable_types.contains(p));
            let index = OntologyIndex::new(ontology);
            by_label(actions.iter().filter(|a| a.target == "edge" && applies(a)))
                .map(|a| for_edge(&index, a, ends))
                .collect()
        }
        Context::Node { nodes } => for_nodes(&OntologyIndex::new(ontology), actions, nodes),
    }
}
