//! What a menu on the graph may offer: the relationships that the ontology gives the classes of
//! the selected nodes, and the actions declared for them. For several nodes, what all of them allow.
//! An edge has the actions on its relationship, and the empty canvas those on the ontology itself.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};

use crate::ontology::{datatype, is_number, Ontology, OntologyIndex, PropertyDef};
use crate::project::local_name;
use crate::resolve::{asserted_classes, attribute_state, State};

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

/// What an action asks for. One with a class takes an instance of it, and one for a property of what is
/// selected the value there.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Parameter {
    name: String,
    #[serde(default)]
    class_iri: Option<String>,
    /// The datatype of its value.
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    property: Option<String>,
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

/// The values of a node or an edge, as a graph gives them.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Held {
    #[serde(default)]
    attributes: Option<Map<String, Value>>,
    #[serde(default)]
    attribute_state: Option<BTreeMap<String, String>>,
    /// Of a node. Its keys are known also where its attributes were not read.
    #[serde(default)]
    locator: Value,
}

/// A selected node, as a graph gives it.
#[derive(Debug, Default, Deserialize)]
pub struct Selected {
    #[serde(default)]
    class: Option<String>,
    #[serde(default)]
    classes: Option<Vec<String>>,
    #[serde(flatten)]
    held: Held,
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
        ends: Box<Ends>,
        #[serde(flatten)]
        held: Box<Held>,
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

/// What a node or an edge gives the parameters of an action, by name. None for one that can be left
/// out and has no value.
type Values = BTreeMap<String, Option<String>>;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item<'a> {
    kind: &'static str,
    id: String,
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    disabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    disabled_reason: Option<Cow<'a, str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    database_local: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    property_iri: Option<&'a str>,
    /// The parameter of the action that takes the selected node.
    #[serde(skip_serializing_if = "Option::is_none")]
    node_input: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    edge_inputs: Option<EdgeInputs>,
    /// For each selected node in turn, or once for an edge. Each has the same names.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    values: Vec<Values>,
}

impl<'a> Item<'a> {
    fn switched_off(&mut self, reason: impl Into<Cow<'a, str>>) {
        self.disabled = Some(true);
        self.disabled_reason = Some(reason.into());
    }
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
        disabled_reason: property.unsupported_in_mvp.then(reason).map(Cow::from),
        database_local: None,
        property_iri: Some(&property.iri),
        node_input: None,
        edge_inputs: None,
        values: Vec::new(),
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
        values: Vec::new(),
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

fn all_digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit())
}

fn is_whole(text: &str) -> bool {
    all_digits(text.strip_prefix(['-', '+']).unwrap_or(text))
}

fn is_decimal(text: &str) -> bool {
    let digits = text.strip_prefix(['-', '+']).unwrap_or(text);
    let (whole, part) = digits.split_once('.').unwrap_or((digits, ""));
    all_digits(&format!("{whole}{part}"))
}

/// Text in the form of a pattern, in which `0` stands for a digit.
fn has_form(text: &str, form: &str) -> bool {
    text.len() == form.len()
        && text.bytes().zip(form.bytes()).all(|(b, f)| if f == b'0' { b.is_ascii_digit() } else { b == f })
}

/// Without the time zone that a date or a time can end in.
fn without_zone(text: &str) -> &str {
    let zone = text.len().checked_sub(6).and_then(|at| text.get(at..));
    match zone.filter(|zone| has_form(zone, "+00:00") || has_form(zone, "-00:00")) {
        Some(zone) => &text[..text.len() - zone.len()],
        None => text.strip_suffix('Z').unwrap_or(text),
    }
}

/// Above this, a whole number may be another one by the time it is here: JavaScript has no larger ones.
const MOST_EXACT: f64 = 9_007_199_254_740_991.0;

/// A value as text of a datatype, or none if it is not of that type. What is not known here is for
/// the source to judge.
fn written(value: &Value, kind: &str) -> Option<String> {
    let kind = datatype(kind);
    let rounded = |number: &Number| number.as_f64().is_none_or(|n| n.fract() == 0.0 && n.abs() > MOST_EXACT);
    let text = match value {
        Value::String(text) => text.clone(),
        Value::Bool(yes) if !is_number(kind) => yes.to_string(),
        Value::Number(number) if !matches!(kind, "double" | "float") && rounded(number) => return None,
        // Written out: a decimal has no exponent, and `2.0` is a whole number.
        Value::Number(number) if number.is_f64() => number.as_f64()?.to_string(),
        Value::Number(number) => number.to_string(),
        _ => return None,
    };
    let fits = match kind {
        "decimal" | "number" => is_decimal(&text),
        "double" | "float" => text.parse::<f64>().is_ok_and(f64::is_finite),
        _ if is_number(kind) => is_whole(&text),
        "boolean" => text == "true" || text == "false",
        "date" => has_form(without_zone(&text), "0000-00-00"),
        "dateTime" => {
            let time = without_zone(&text);
            let (time, part) = time.split_once('.').unwrap_or((time, "0"));
            has_form(time, "0000-00-00T00:00:00") && all_digits(part)
        }
        _ => true,
    };
    fits.then_some(text)
}

impl Held {
    /// Whether it says anything of a property, also that it was not loaded.
    fn names(&self, property: &str) -> bool {
        self.attributes.as_ref().is_some_and(|all| all.contains_key(property))
            || self.attribute_state.as_ref().is_some_and(|all| all.contains_key(property))
    }

    /// What it gives a parameter for one of its properties, or why it cannot.
    fn give(&self, parameter: &Parameter, property: &str, label: &str) -> Result<Option<String>, String> {
        let key = self.locator["keys"].get(property).filter(|value| !value.is_null());
        let found = self.attributes.as_ref().and_then(|all| all.get(property));
        // For a rule, what is missing is not set. Here a query would find more without it, so somebody has to have
        // looked: a store does not say of every property that it was not asked for.
        let is_said = self.names(property);
        let value = match attribute_state(self.attributes.as_ref(), self.attribute_state.as_ref(), property) {
            _ if key.is_some() => key,
            State::Present => found.filter(|v| !v.is_null()),
            State::Null if !is_said => return Err(format!("{label} is not known here.")),
            State::Null if !parameter.required => return Ok(None),
            State::Null => return Err(format!("{label} is not set.")),
            // Not left out either: without it the query finds more, and nobody would know why.
            State::Partial => None,
            State::Masked => return Err(format!("{label} is hidden by policy.")),
        };
        let Some(value) = value else { return Err(format!("{label} is not loaded.")) };
        if value.is_array() {
            return Err(format!("{label} has more than one value."));
        }
        written(value, &parameter.kind).map(Some).ok_or_else(|| format!("{label} does not fit the query."))
    }
}

/// What each of `all` gives the parameters for a property that `has` lets it have, or the first reason why one
/// of them cannot.
fn values_from<'b>(
    index: &OntologyIndex,
    action: &Action,
    has: impl Fn(&str) -> bool,
    all: impl Iterator<Item = &'b Held>,
) -> Result<Vec<Values>, String> {
    let own: Vec<(&Parameter, &str, &str)> = action
        .parameters
        .iter()
        .filter(|p| p.class_iri.is_none())
        .filter_map(|p| p.property.as_deref().filter(|iri| has(iri)).map(|iri| (p, iri)))
        .map(|(p, iri)| {
            let said = index.ontology.properties.iter().find(|p| p.iri == iri).and_then(|p| p.label.as_deref());
            (p, iri, said.filter(|label| !label.is_empty()).unwrap_or_else(|| local_name(iri)))
        })
        .collect();
    if own.is_empty() {
        return Ok(Vec::new());
    }
    all.map(|held| own.iter().map(|(p, iri, label)| Ok((p.name.clone(), held.give(p, iri, label)?))).collect())
        .collect()
}

/// Whether each of `values` holds something. A query with nothing from the selection would be about anything.
fn all_filled(values: &[Values]) -> bool {
    !values.is_empty() && values.iter().all(|each| each.values().any(Option::is_some))
}

/// Whether a value could come from what is selected, if it were of the right kind.
fn wants_value(action: &Action) -> bool {
    action.parameters.iter().any(|p| p.class_iri.is_none() && p.property.is_some())
}

/// Whether an action could take something from a selection like this one. If all that it asks for are values that
/// are neither properties of the ontology nor in `held`, it has nothing to do with what is selected.
fn could_take(
    index: &OntologyIndex,
    action: &Action,
    marked: impl Fn(&Parameter) -> bool,
    held: Option<&Held>,
) -> bool {
    let is_known = |iri: &str| {
        index.ontology.properties.iter().any(|p| p.iri == iri && p.kind.as_deref() != Some("object"))
            || held.is_some_and(|held| held.names(iri))
    };
    let known = |p: &Parameter| p.class_iri.is_none() && p.property.as_deref().is_some_and(is_known);
    !wants_value(action) || action.parameters.iter().any(|p| marked(p) || known(p))
}

/// The nodes that an edge links go into the inputs marked for them, if they are of their classes, and its values
/// into those for its properties. An action without such inputs is offered as it is.
fn for_edge<'a>(index: &OntologyIndex, action: &Action, along: Option<&str>, ends: &Ends, held: &Held) -> Item<'a> {
    let mut item = offer(action);
    let marked = |end: End| action.parameters.iter().filter(move |p| p.end == Some(end));
    let taking = |end: End, node: &Selected| {
        let asserted = asserted_classes(node.classes.as_deref(), node.class.as_deref());
        let fits =
            |p: &&Parameter| p.class_iri.as_ref().is_some_and(|c| is_a(index, &asserted, std::slice::from_ref(c)));
        marked(end).find(fits).map(|p| p.name.clone())
    };
    let taken = EdgeInputs { source: taking(End::Source, &ends.source), target: taking(End::Target, &ends.target) };
    let takes_end = taken.source.is_some() || taken.target.is_some();
    let wants_end = marked(End::Source).chain(marked(End::Target)).next().is_some();
    // An input for an end is never asked for.
    let unfilled = |end: End, by: &Option<String>| by.is_none() && marked(end).any(|p| p.required);
    if unfilled(End::Source, &taken.source) || unfilled(End::Target, &taken.target) {
        item.switched_off(NO_INPUT);
        return item;
    }
    // A value that the edge has is its own, whatever the ontology says of the property.
    let has = |iri: &str| {
        held.names(iri)
            || index.ontology.properties.iter().any(|p| {
                p.iri == iri
                    && p.kind.as_deref() != Some("object")
                    && p.domain.iter().any(|d| Some(d.as_str()) == along)
            })
    };
    match values_from(index, action, has, std::iter::once(held)) {
        Err(reason) => item.switched_off(reason),
        Ok(values) if !all_filled(&values) && !takes_end && (wants_end || wants_value(action)) => {
            item.switched_off(NO_INPUT)
        }
        Ok(values) => {
            item.edge_inputs = takes_end.then_some(taken);
            item.values = values;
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
            && could_take(index, a, |p| p.class_iri.is_some(), None)
    };
    // Of the class of every node, so that each has a value of its own or none has.
    let has = |iri: &str| {
        let of = |p: &PropertyDef, asserted: &[&str]| p.domain.is_empty() || is_a(index, asserted, &p.domain);
        index.ontology.properties.iter().any(|p| {
            p.iri == iri && p.kind.as_deref() != Some("object") && kinds.iter().all(|asserted| of(p, asserted))
        })
    };
    let takes_value = |p: &Parameter| p.class_iri.is_none() && p.property.as_deref().is_some_and(has);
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
        if !wants_value(action) && action.parameters.iter().all(|p| p.class_iri.is_none()) {
            return item;
        }
        item.node_input = taking(action);
        let few = if nodes.len() > MOST_NODES { &nodes[..0] } else { nodes };
        match values_from(index, action, has, few.iter().map(|node| &node.held)) {
            _ if item.node_input.is_none() && !action.parameters.iter().any(takes_value) => item.switched_off(NO_INPUT),
            _ if nodes.len() > MOST_NODES => item.switched_off(TOO_MANY_NODES),
            Err(reason) => item.switched_off(reason),
            Ok(values) if item.node_input.is_none() && !all_filled(&values) => item.switched_off(NO_INPUT),
            Ok(values) => item.values = values,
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
        Context::Edge { edge_property, ends, held } => {
            let property = edge_property.as_ref().filter(|iri| !iri.is_empty());
            let applies =
                |a: &Action| a.applicable_types.is_empty() || property.is_some_and(|p| a.applicable_types.contains(p));
            let index = OntologyIndex::new(ontology);
            let takes = |a: &Action| could_take(&index, a, |p| p.end.is_some(), Some(held));
            by_label(actions.iter().filter(|a| a.target == "edge" && applies(a) && takes(a)))
                .map(|a| for_edge(&index, a, property.map(String::as_str), ends, held))
                .collect()
        }
        Context::Node { nodes } => for_nodes(&OntologyIndex::new(ontology), actions, nodes),
    }
}
