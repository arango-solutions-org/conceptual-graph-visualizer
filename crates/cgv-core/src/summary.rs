//! The class summary: one node per class of the ontology, and one edge per relationship between two
//! of them, being a subclass included. It needs no rows, only the ontology and the counts that came with it.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Number, Value};

use crate::identity::mint_conceptual_edge_id;
use crate::ontology::{Ontology, OntologyIndex, PropertyDef};
use crate::project::{local_name, RDF_TYPE};
use crate::resolve::asserted_classes;

pub(crate) const SUB_CLASS_OF: &str = "http://www.w3.org/2000/01/rdf-schema#subClassOf";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryIn {
    ontology: Ontology,
    /// Only these classes. Every class, without it.
    #[serde(default)]
    class_iris: Option<BTreeSet<String>>,
    /// How many links there are of a relationship between two classes, for those that somebody counted.
    #[serde(default)]
    link_counts: Vec<LinkCount>,
}

#[derive(Debug, Deserialize)]
struct LinkCount {
    property: String,
    source: String,
    target: String,
    count: Number,
}

#[derive(Debug, Serialize)]
pub struct Summary {
    nodes: Vec<Value>,
    edges: Vec<Value>,
    meta: Value,
    report: Report,
}

#[derive(Debug, Serialize)]
struct Report {
    /// Relationships that do not say which classes they connect, so that no edge stands for them.
    unplaced: Vec<String>,
}

/// Whether either of two properties says that it is the inverse of the other.
fn are_inverses(one: &PropertyDef, other: &PropertyDef) -> bool {
    one.inverse_of.as_deref() == Some(other.iri.as_str()) || other.inverse_of.as_deref() == Some(one.iri.as_str())
}

pub fn class_summary(input: &SummaryIn) -> Summary {
    let ontology = &input.ontology;
    let shown = |iri: &str| input.class_iris.as_ref().is_none_or(|only| only.contains(iri));
    let mut nodes = BTreeMap::new();
    for class in ontology.classes.iter().filter(|class| shown(&class.iri)) {
        let label = class.label.clone().filter(|label| !label.is_empty());
        let mut attributes = Map::new();
        let mut node = json!({
            "id": class.iri,
            "label": label.unwrap_or_else(|| local_name(&class.iri).to_string()),
            "class": class.iri,
            "identityKind": "canonical",
        });
        match &class.instance_count {
            Some(count) => {
                attributes.insert("instanceCount".to_string(), json!(count));
            }
            // Not counted is not the same as none.
            None => node["attributeState"] = json!({ "instanceCount": "partial" }),
        }
        if let Some(fraction) = &class.uncovered_fraction {
            attributes.insert("uncoveredFraction".to_string(), json!(fraction));
        }
        if !attributes.is_empty() {
            node["attributes"] = Value::Object(attributes);
        }
        nodes.insert(class.iri.as_str(), node);
    }

    let objects: BTreeMap<&str, &PropertyDef> = ontology
        .properties
        .iter()
        .filter(|property| property.kind.as_deref() == Some("object"))
        .map(|property| (property.iri.as_str(), property))
        .collect();
    let known: BTreeSet<&str> = ontology.classes.iter().map(|class| class.iri.as_str()).collect();
    let names_one = |classes: &[String]| classes.iter().any(|class| known.contains(class.as_str()));
    let placed = |property: &PropertyDef| names_one(&property.domain) && names_one(&property.range);
    let counts: BTreeMap<(&str, &str, &str), &Number> = input
        .link_counts
        .iter()
        .map(|c| ((c.property.as_str(), c.source.as_str(), c.target.as_str()), &c.count))
        .collect();
    let mut edges = BTreeMap::new();
    let mut unplaced = Vec::new();
    // Of two inverses one is drawn: rather one that says what it connects, then the smaller IRI. One
    // that has no drawn inverse is drawn itself, so none is lost.
    let mut in_turn: Vec<&PropertyDef> = objects.values().copied().collect();
    in_turn.sort_by_key(|property| (!placed(property), property.iri.as_str()));
    let mut drawn: Vec<&PropertyDef> = Vec::new();
    for property in in_turn {
        if drawn.iter().any(|other| are_inverses(property, other)) {
            continue;
        }
        drawn.push(property);
        let iri = property.iri.as_str();
        if !placed(property) {
            unplaced.push(iri.to_string());
            continue;
        }
        for source in &property.domain {
            for target in &property.range {
                if !nodes.contains_key(source.as_str()) || !nodes.contains_key(target.as_str()) {
                    continue;
                }
                let id = mint_conceptual_edge_id(iri, source, target, None);
                let mut edge = json!({ "id": id, "source": source, "target": target, "property": iri });
                if let Some(label) = &property.label {
                    edge["label"] = json!(label);
                }
                // Without one, nobody counted, which is not the same as none.
                if let Some(count) = counts.get(&(iri, source.as_str(), target.as_str())) {
                    edge["attributes"] = json!({ "instanceCount": count });
                }
                edges.insert(id, edge);
            }
        }
    }
    // The instances of a subclass are counted in its parent as well, which only this edge tells.
    for edge in &ontology.sub_class_edges {
        let (below, above) = (edge.sub_class.as_str(), edge.super_class.as_str());
        if below != above && nodes.contains_key(below) && nodes.contains_key(above) {
            let id = mint_conceptual_edge_id(SUB_CLASS_OF, below, above, None);
            let mut drawn = json!({
                "id": id, "source": below, "target": above, "property": SUB_CLASS_OF, "label": "Subclass of",
            });
            // One that nobody has confirmed must not look settled. If it is also asserted, it is.
            if edge.proposed == Some(true) {
                drawn["attributes"] = json!({ "proposed": true, "confidence": edge.confidence });
                edges.entry(id).or_insert(drawn);
            } else {
                edges.insert(id, drawn);
            }
        }
    }
    Summary {
        nodes: nodes.into_values().collect(),
        edges: edges.into_values().collect(),
        meta: json!({ "abstractionLevel": "classSummary" }),
        report: Report { unplaced },
    }
}

#[derive(Debug, Deserialize)]
pub struct TypeLinksIn {
    ontology: Ontology,
    nodes: Vec<Typed>,
}

/// A node, as a graph gives it.
#[derive(Debug, Deserialize)]
struct Typed {
    id: String,
    #[serde(default)]
    class: Option<String>,
    #[serde(default)]
    classes: Option<Vec<String>>,
}

/// An edge from each instance to the node that a class summary has for its class, to each if it is of several.
/// None to a class above one that it links to, which that class links to itself, and none from a node that stands
/// for a class.
pub fn type_links(input: &TypeLinksIn) -> Value {
    let index = OntologyIndex::new(&input.ontology);
    let mut edges = BTreeMap::new();
    for node in &input.nodes {
        let asserted = asserted_classes(node.classes.as_deref(), node.class.as_deref());
        if asserted.contains(&node.id.as_str()) {
            continue;
        }
        for class in index.most_specific(&asserted) {
            let id = mint_conceptual_edge_id(RDF_TYPE, &node.id, class, None);
            let edge = json!({ "id": id, "source": node.id, "target": class, "property": RDF_TYPE, "label": "Type" });
            edges.insert(id, edge);
        }
    }
    json!({ "edges": edges.into_values().collect::<Vec<_>>() })
}
