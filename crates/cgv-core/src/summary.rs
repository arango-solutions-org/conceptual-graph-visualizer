//! The class summary: one node per class of the ontology, and one edge per relationship between two
//! of them. It needs no rows, only the ontology and the counts that came with it.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::identity::mint_conceptual_edge_id;
use crate::ontology::{Ontology, PropertyDef};
use crate::project::local_name;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryIn {
    ontology: Ontology,
    /// Only these classes. Every class, without it.
    #[serde(default)]
    class_iris: Option<BTreeSet<String>>,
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

/// The property that is drawn for a pair of inverses: one that says what it connects, and of two
/// such the smaller IRI.
fn drawn_for<'a>(
    property: &'a PropertyDef,
    objects: &BTreeMap<&'a str, &'a PropertyDef>,
    placed: impl Fn(&PropertyDef) -> bool,
) -> &'a str {
    let declared = property.inverse_of.as_deref().and_then(|iri| objects.get(iri).copied());
    let declaring = || objects.values().copied().find(|p| p.inverse_of.as_deref() == Some(property.iri.as_str()));
    let pair = [Some(property), declared.or_else(declaring)];
    let chosen = pair.into_iter().flatten().min_by_key(|p| (!placed(p), p.iri.as_str()));
    chosen.map_or(property.iri.as_str(), |p| p.iri.as_str())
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
    let mut edges = BTreeMap::new();
    let mut unplaced = Vec::new();
    for (iri, property) in &objects {
        if drawn_for(property, &objects, placed) != *iri {
            continue;
        }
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
                edges.insert(id, edge);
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
