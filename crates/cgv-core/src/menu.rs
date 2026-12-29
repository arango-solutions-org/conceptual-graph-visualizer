//! What a menu on the graph may offer: the relationships that the ontology gives the classes of
//! the selected nodes, and the actions declared for them. For several nodes, what all of them allow.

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

/// What an action asks for. One with a class takes an instance of it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Parameter {
    name: String,
    #[serde(default)]
    class_iri: Option<String>,
    #[serde(default)]
    required: bool,
}

/// The parts of an action that decide where it is offered. Its query stays with the caller.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    id: String,
    label: String,
    /// `node`, `selection`, `edge` or `canvas`. One for anything else is not offered.
    target: String,
    /// Classes, or for an edge its properties. Empty means any.
    applicable_types: Vec<String>,
    #[serde(default)]
    database_local: Option<bool>,
    #[serde(default)]
    parameters: Vec<Parameter>,
}

/// The classes of a selected node, as a graph gives them.
#[derive(Debug, Deserialize)]
pub struct Selected {
    #[serde(default)]
    class: Option<String>,
    #[serde(default)]
    classes: Option<Vec<String>>,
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
    },
}

#[derive(Debug, Deserialize)]
pub struct MenuIn {
    ontology: Ontology,
    actions: Vec<Action>,
    context: Context,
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
    }
}

/// By label, with case set aside, so that "audit" is not put after "Zone".
fn by_label<'a>(actions: impl Iterator<Item = &'a Action>) -> Vec<Item<'a>> {
    let mut found: Vec<&Action> = actions.collect();
    found.sort_by_cached_key(|a| (a.label.to_lowercase(), a.label.clone()));
    found.into_iter().map(offer).collect()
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

    let is_a = |asserted: &[&str], types: &[String]| {
        asserted.iter().any(|class| types.iter().any(|wanted| index.is_subclass_of(class, wanted)))
    };
    let allowed = |a: &&Action| {
        (a.target == "node" || a.target == "selection")
            && (a.applicable_types.is_empty() || kinds.iter().all(|asserted| is_a(asserted, &a.applicable_types)))
    };
    // An instance of a class goes into an input for that class: into the first that must be filled, or
    // else the first. An action that takes no instance at all is offered as it is.
    let taking = |action: &Action| {
        let takes = |p: &&Parameter| {
            p.class_iri.as_ref().is_some_and(|c| kinds.iter().all(|asserted| is_a(asserted, std::slice::from_ref(c))))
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
        Context::Canvas => by_label(actions.iter().filter(|a| a.target == "canvas")),
        Context::Edge { edge_property } => {
            let property = edge_property.as_ref().filter(|iri| !iri.is_empty());
            let applies =
                |a: &Action| a.applicable_types.is_empty() || property.is_some_and(|p| a.applicable_types.contains(p));
            by_label(actions.iter().filter(|a| a.target == "edge" && applies(a)))
        }
        Context::Node { nodes } => for_nodes(&OntologyIndex::new(ontology), actions, nodes),
    }
}
