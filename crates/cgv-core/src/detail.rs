//! What to tell the reader about a result and about one element of it.
//!
//! [`graph_status`] turns a view's `meta` into the notices a banner shows: a result that is
//! refused, incomplete, withheld in part, out of date, or cut short must never look whole.
//! [`describe`] lists what is known about one node or edge, with the three attribute states kept
//! apart and the citations its provenance carries.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::ontology::Ontology;
use crate::resolve::{attribute_state, State};

#[derive(Debug, Clone, Deserialize)]
pub struct Refusal {
    code: String,
    message: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StaleSource {
    source: String,
    /// When the data was read, as the source's owner wrote it. Not parsed here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    as_of: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Truncation {
    shown: u64,
    total: u64,
    #[serde(default)]
    reason: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusMeta {
    #[serde(default)]
    partial: Option<bool>,
    #[serde(default)]
    failed_sources: Option<Vec<String>>,
    /// How many, never which: naming one would tell what the policy withholds.
    #[serde(default)]
    withheld_sources: Option<u32>,
    #[serde(default)]
    stale_sources: Option<Vec<StaleSource>>,
    #[serde(default)]
    truncated: Option<Truncation>,
    #[serde(default)]
    refusal: Option<Refusal>,
    #[serde(default)]
    admission_refusal: Option<Refusal>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Notice {
    Refused {
        level: &'static str,
        code: String,
        message: String,
    },
    /// Some sources gave no answer. `sources` is empty if the host did not say which.
    Failed {
        level: &'static str,
        sources: Vec<String>,
    },
    Withheld {
        level: &'static str,
        count: u32,
    },
    Stale {
        level: &'static str,
        sources: Vec<StaleSource>,
    },
    Truncated {
        level: &'static str,
        shown: u64,
        total: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
}

#[derive(Debug, Serialize)]
pub struct Status {
    /// The host or the arena said no: what is drawn, if anything, is not the answer.
    refused: bool,
    /// Nothing to tell. False means the picture is not the whole, current answer.
    complete: bool,
    /// The most serious first.
    notices: Vec<Notice>,
}

/// `refused` is a refusal the view does not carry, such as an arena's answer to a delta.
pub fn graph_status(meta: Option<StatusMeta>, refused: Option<Refusal>) -> Status {
    let meta = meta.unwrap_or_default();
    let mut notices = Vec::new();
    for Refusal { code, message } in [refused, meta.refusal, meta.admission_refusal].into_iter().flatten() {
        let notice = Notice::Refused { level: "error", code, message };
        if !notices.contains(&notice) {
            notices.push(notice);
        }
    }
    let refused = !notices.is_empty();
    let mut sources: Vec<String> = Vec::new();
    for source in meta.failed_sources.unwrap_or_default() {
        if !sources.contains(&source) {
            sources.push(source);
        }
    }
    if !sources.is_empty() || meta.partial == Some(true) {
        notices.push(Notice::Failed { level: "warning", sources });
    }
    if let Some(count) = meta.withheld_sources.filter(|count| *count > 0) {
        notices.push(Notice::Withheld { level: "warning", count });
    }
    let stale = meta.stale_sources.unwrap_or_default();
    if !stale.is_empty() {
        notices.push(Notice::Stale { level: "warning", sources: stale });
    }
    if let Some(Truncation { shown, total, reason }) = meta.truncated.filter(|cut| cut.shown < cut.total) {
        notices.push(Notice::Truncated { level: "info", shown, total, reason });
    }
    Status { refused, complete: notices.is_empty(), notices }
}

#[derive(Debug, Default, Deserialize)]
pub struct Provenance {
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    citations: Option<Vec<Value>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeIn {
    id: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    class: Option<String>,
    #[serde(default)]
    classes: Option<Vec<String>>,
    #[serde(default)]
    review: Option<String>,
    #[serde(default)]
    check: Option<String>,
    #[serde(default)]
    identity_kind: Option<String>,
    #[serde(default)]
    attributes: Option<Map<String, Value>>,
    #[serde(default)]
    attribute_state: Option<BTreeMap<String, String>>,
    #[serde(default)]
    provenance: Option<Provenance>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeIn {
    id: String,
    source: String,
    target: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    property: Option<String>,
    #[serde(default)]
    synthetic: Option<bool>,
    #[serde(default)]
    attributes: Option<Map<String, Value>>,
    #[serde(default)]
    attribute_state: Option<BTreeMap<String, String>>,
    #[serde(default)]
    provenance: Option<Provenance>,
}

/// Where a value came from. Read from a citation's own fields, in camel or snake case; others are
/// ignored.
#[derive(Debug, Default, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Citation {
    #[serde(alias = "source_id", skip_serializing_if = "Option::is_none")]
    source_id: Option<String>,
    /// The kind of store, such as `arangodb`.
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    /// The conceptual query this source answered.
    #[serde(skip_serializing_if = "Option::is_none")]
    sparql: Option<String>,
    /// The query as the store ran it.
    #[serde(alias = "native_query", skip_serializing_if = "Option::is_none")]
    native_query: Option<String>,
    /// Its language, such as `SQL` or `AQL`. Never guessed from the text.
    #[serde(alias = "native_language", skip_serializing_if = "Option::is_none")]
    native_language: Option<String>,
    /// The tables or collections it read.
    #[serde(alias = "source_objects", skip_serializing_if = "Option::is_none")]
    source_objects: Option<Vec<String>>,
    #[serde(alias = "as_of", skip_serializing_if = "Option::is_none")]
    as_of: Option<String>,
    #[serde(alias = "row_count", skip_serializing_if = "Option::is_none")]
    row_count: Option<u64>,
    /// The source this one is a copy of.
    #[serde(alias = "copy_of", skip_serializing_if = "Option::is_none")]
    copy_of: Option<String>,
    /// A policy keeps the source from this reader: said here, or by a `kind` of `withheld`.
    /// Nothing else is then passed on.
    #[serde(skip_serializing_if = "Option::is_none")]
    withheld: Option<bool>,
}

impl Citation {
    /// What of it may be shown; None if there is nothing in it that this version reads.
    fn shown(mut self) -> Option<Self> {
        if self.withheld == Some(true) || self.kind.as_deref() == Some("withheld") {
            return Some(Self { withheld: Some(true), ..Self::default() });
        }
        self.withheld = None;
        for text in [&mut self.sparql, &mut self.native_query] {
            if text.as_deref().is_some_and(|text| text.trim().is_empty()) {
                *text = None;
            }
        }
        self.source_objects = self.source_objects.filter(|objects| !objects.is_empty());
        (self != Self::default()).then_some(self)
    }
}

#[derive(Debug, Serialize)]
pub struct ClassLine {
    iri: String,
    label: String,
    known: bool,
}

#[derive(Debug, Serialize)]
pub struct PropertyLine {
    iri: String,
    label: String,
    known: bool,
    /// `present`, `null`, or `partial`: known, known to be empty, or not loaded.
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<Value>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    properties: Vec<PropertyLine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    citations: Vec<Citation>,
    /// Citations with no field that this version reads. Said, not dropped in silence.
    unread_citations: usize,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Detail {
    #[serde(rename_all = "camelCase")]
    Node {
        id: String,
        label: String,
        classes: Vec<ClassLine>,
        /// The id was made up for this view and does not name the thing elsewhere.
        ephemeral: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        review: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        check: Option<String>,
        #[serde(flatten)]
        facts: Facts,
    },
    #[serde(rename_all = "camelCase")]
    Edge {
        id: String,
        source_id: String,
        target_id: String,
        /// The relationship's label, or null if the edge has none.
        label: Option<String>,
        property: Option<String>,
        synthetic: bool,
        #[serde(flatten)]
        facts: Facts,
    },
}

fn property_label(ontology: &Ontology, iri: &str) -> Option<String> {
    ontology.properties.iter().find(|p| p.iri == iri).and_then(|p| p.label.clone()).filter(|label| !label.is_empty())
}

fn facts(
    ontology: &Ontology,
    attributes: Option<&Map<String, Value>>,
    states: Option<&BTreeMap<String, String>>,
    provenance: Option<Provenance>,
) -> Facts {
    let mut keys: BTreeSet<&str> = BTreeSet::new();
    keys.extend(attributes.iter().flat_map(|a| a.keys()).map(String::as_str));
    keys.extend(states.iter().flat_map(|s| s.keys()).map(String::as_str));
    // The ontology's order first, then what it does not know, by name.
    let known: Vec<&str> =
        ontology.properties.iter().map(|p| p.iri.as_str()).filter(|iri| keys.contains(iri)).collect();
    let mut order: Vec<&str> = Vec::new();
    for iri in known {
        if keys.remove(iri) {
            order.push(iri);
        }
    }
    let first_unknown = order.len();
    order.extend(keys);
    let properties = order
        .into_iter()
        .enumerate()
        .map(|(i, iri)| {
            let state = attribute_state(attributes, states, iri);
            let value = attributes.and_then(|a| a.get(iri)).filter(|value| !value.is_null()).cloned();
            PropertyLine {
                iri: iri.to_string(),
                label: property_label(ontology, iri).unwrap_or_else(|| iri.to_string()),
                known: i < first_unknown,
                state: match state {
                    State::Present => "present",
                    State::Null => "null",
                    State::Partial => "partial",
                },
                value: if state == State::Null { None } else { value },
            }
        })
        .collect();

    let Provenance { source, citations } = provenance.unwrap_or_default();
    let mut read: Vec<Citation> = Vec::new();
    let mut unread_citations = 0;
    for value in citations.unwrap_or_default() {
        match serde_json::from_value::<Citation>(value).ok().and_then(Citation::shown) {
            // Several withheld sources stay several; the same query twice is one.
            Some(citation) if citation.withheld.is_some() || !read.contains(&citation) => read.push(citation),
            Some(_) => {}
            None => unread_citations += 1,
        }
    }
    Facts { properties, source, citations: read, unread_citations }
}

pub fn describe_node(ontology: &Ontology, node: NodeIn) -> Detail {
    let mut classes: Vec<ClassLine> = Vec::new();
    for iri in node.classes.into_iter().flatten().chain(node.class) {
        if iri.is_empty() || classes.iter().any(|line| line.iri == iri) {
            continue;
        }
        let known = ontology.classes.iter().find(|class| class.iri == iri);
        let label = known.and_then(|class| class.label.clone()).filter(|label| !label.is_empty());
        classes.push(ClassLine { label: label.unwrap_or_else(|| iri.clone()), known: known.is_some(), iri });
    }
    Detail::Node {
        label: node.label.filter(|label| !label.is_empty()).unwrap_or_else(|| node.id.clone()),
        id: node.id,
        classes,
        ephemeral: node.identity_kind.as_deref() == Some("ephemeral"),
        review: node.review,
        check: node.check,
        facts: facts(ontology, node.attributes.as_ref(), node.attribute_state.as_ref(), node.provenance),
    }
}

pub fn describe_edge(ontology: &Ontology, edge: EdgeIn) -> Detail {
    let named = edge.label.filter(|label| !label.is_empty());
    let label = named
        .or_else(|| edge.property.as_deref().and_then(|iri| property_label(ontology, iri)))
        .or_else(|| edge.property.clone());
    Detail::Edge {
        id: edge.id,
        source_id: edge.source,
        target_id: edge.target,
        label,
        property: edge.property,
        synthetic: edge.synthetic.unwrap_or(false),
        facts: facts(ontology, edge.attributes.as_ref(), edge.attribute_state.as_ref(), edge.provenance),
    }
}
