//! What each class and relationship is set to, and where each setting comes from (`CGV-FR-12`).
//!
//! The values are read off a picture that the resolver draws of one node for each class and one edge
//! for each relationship, with no rules. So they are what the canvas shows.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::ontology::{Ontology, OntologyIndex};
use crate::resolve::{
    label_property, resolve_visual_state, rules_in_order, theme_of, Colors, Options, Point, Spec, View,
};
use crate::themes::inherited;

#[derive(Debug, Deserialize)]
pub struct SettingsIn {
    pub spec: Value,
    pub ontology: Ontology,
    #[serde(default)]
    pub theme: Option<String>,
    /// That of the graph, by which a node without a size gets one.
    #[serde(default, rename = "abstractionLevel")]
    pub abstraction_level: Option<String>,
    #[serde(default)]
    pub classes: Vec<String>,
    #[serde(default)]
    pub relationships: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Setting {
    /// As it is drawn. Null for none.
    pub value: Value,
    /// The class or relationship whose style has it. Without one, it is chosen automatically.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
}

type Settings = BTreeMap<&'static str, Setting>;

#[derive(Debug, Serialize)]
pub struct AllSettings {
    /// By IRI. A class that the ontology lacks is not in here.
    pub classes: BTreeMap<String, Settings>,
    pub relationships: BTreeMap<String, Settings>,
    /// All of the spec's, in the order they run, with those that are off.
    pub rules: Vec<RuleSettings>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleSettings {
    /// As it is in the spec.
    pub rule: Value,
    /// The color that it sets or mixes in, as `#rrggbb` if it can be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// The color that it gives the border of a node.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_color: Option<String>,
}

const OF_CLASSES: [&str; 8] =
    ["color", "borderColor", "icon", "shape", "size", "opacity", "labelAttribute", "hoverInfoAttributes"];
const OF_RELATIONSHIPS: [&str; 6] = ["color", "width", "lineStyle", "arrow", "opacity", "labelAttribute"];

fn rule_settings(asked: &SettingsIn) -> Result<Vec<RuleSettings>, String> {
    let spec = Spec::deserialize(&asked.spec).map_err(|e| format!("spec: {e}"))?;
    let colors = Colors::new(theme_of(&spec, asked.theme.as_deref())?, &spec);
    let given = asked.spec.pointer("/styles/rules").and_then(Value::as_array);
    let given = |id: &str| given.into_iter().flatten().find(|rule| rule["id"] == id).cloned().unwrap_or_default();
    Ok(rules_in_order(&spec)
        .into_iter()
        .map(|rule| RuleSettings {
            rule: given(&rule.id),
            color: rule.apply.shown_color(&colors),
            border_color: rule.apply.border_color.as_ref().filter(|c| !c.is_empty()).map(|c| colors.resolve(c)),
        })
        .collect())
}

pub fn style_settings(asked: &SettingsIn) -> Result<AllSettings, String> {
    let rules = rule_settings(asked)?;
    // They are for single nodes and edges, and not for what a class looks like.
    let mut plain = asked.spec.clone();
    if let Some(styles) = plain.pointer_mut("/styles").and_then(Value::as_object_mut) {
        styles.remove("rules");
    }
    let spec: Spec = serde_json::from_value(plain).map_err(|e| format!("spec: {e}"))?;
    let index = OntologyIndex::new(&asked.ontology);

    // An edge has two ends, and a class's node gets none: a node can be larger the more edges it has.
    let end = "/";
    let mut nodes = vec![json!({ "id": end })];
    nodes.extend(asked.classes.iter().map(|iri| json!({ "id": format!("class:{iri}"), "class": iri })));
    let edges: Vec<Value> = asked
        .relationships
        .iter()
        .map(|iri| json!({ "id": iri, "source": end, "target": end, "property": iri }))
        .collect();
    let meta = json!({ "abstractionLevel": asked.abstraction_level });
    let view = json!({ "nodes": nodes, "edges": edges, "meta": meta });
    let view: View = serde_json::from_value(view).map_err(|e| e.to_string())?;
    // Places are of no use here, so no layout has to be worked out.
    let nowhere: BTreeMap<String, Point> = BTreeMap::new();
    let options = Options { theme: asked.theme.clone(), frozen_positions: Some(nowhere) };
    let drawn = resolve_visual_state(&spec, &view, &asked.ontology, &options)?;

    let styles = |name: &str| asked.spec.pointer(&format!("/styles/{name}")).and_then(Value::as_object);
    let mut all = AllSettings { classes: BTreeMap::new(), relationships: BTreeMap::new(), rules };
    for iri in &asked.classes {
        let Some(node) = drawn.nodes.get(&format!("class:{iri}")).filter(|node| node.resolved_class.is_some()) else {
            continue;
        };
        let chain = index.resolve_effective_class(&[iri.as_str()]).chain;
        let set = |field: &str| styles("classes").and_then(|styles| inherited(styles, &chain, field));
        let settings = OF_CLASSES.map(|field| {
            let found = set(field).filter(|(_, value)| value.as_str() != Some("") || field == "labelAttribute");
            let value = match field {
                "color" => json!(node.color),
                "borderColor" => json!(node.border_color),
                "icon" => json!(node.icon),
                "shape" => json!(node.shape),
                "size" => json!(node.size),
                "opacity" => json!(node.opacity),
                "labelAttribute" => match found {
                    Some((_, value)) => Some(value.clone()).filter(|value| value != "").unwrap_or_default(),
                    None => json!(label_property(&index, &chain)),
                },
                _ => found.map_or_else(|| json!([]), |(_, value)| value.clone()),
            };
            (field, Setting { value, from: found.map(|(iri, _)| iri.to_string()) })
        });
        all.classes.insert(iri.clone(), settings.into());
    }
    for iri in &asked.relationships {
        let Some(edge) = drawn.edges.get(iri) else { continue };
        let own = styles("relationships").and_then(|styles| styles.get(iri)).and_then(Value::as_object);
        let settings = OF_RELATIONSHIPS.map(|field| {
            let found = own.and_then(|own| own.get(field)).filter(|value| !value.is_null() && *value != "");
            let value = match field {
                "color" => json!(edge.color),
                "width" => json!(edge.width),
                "lineStyle" => json!(edge.line_style),
                "arrow" => json!(edge.arrow.as_deref().unwrap_or("target")),
                "opacity" => json!(edge.opacity),
                _ => found.cloned().unwrap_or_default(),
            };
            (field, Setting { value, from: found.map(|_| iri.clone()) })
        });
        all.relationships.insert(iri.clone(), settings.into());
    }
    Ok(all)
}
