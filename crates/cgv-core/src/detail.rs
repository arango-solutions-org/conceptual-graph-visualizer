//! What to tell the reader about a result and about one element of it.
//!
//! [`graph_status`] turns a view's `meta` into the notices a banner shows: a result that is
//! refused, incomplete, withheld in part, out of date, or cut short must never look whole.
//! [`describe`] lists what is known about one node or edge, with the three attribute states kept
//! apart and the citations its provenance carries.

use std::collections::{BTreeMap, BTreeSet};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use crate::ontology::Ontology;
use crate::project::local_name;
use crate::resolve::{attribute_state, State, MASKED};

/// A refusal counts with either of its two parts.
#[derive(Debug, Deserialize)]
struct Refusal {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    message: Option<String>,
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
    /// Not known when the source stopped at a limit.
    #[serde(default)]
    total: Option<u64>,
    #[serde(default)]
    reason: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Notice {
    Refused {
        level: &'static str,
        code: String,
        message: String,
    },
    /// Parts of the status that could not be read, by name. What they hold is not repeated: it may
    /// name what a policy withholds.
    Unread {
        level: &'static str,
        fields: Vec<&'static str>,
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
        #[serde(skip_serializing_if = "Option::is_none")]
        total: Option<u64>,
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

/// The fields of a status, each read on its own, so that a bad one hides no other.
struct Fields<'a> {
    meta: Option<&'a Map<String, Value>>,
    unread: Vec<&'static str>,
}

impl Fields<'_> {
    fn parse<T: DeserializeOwned>(&mut self, name: &'static str, value: &Value) -> Option<T> {
        if value.is_null() {
            return None;
        }
        let read = serde_json::from_value(value.clone()).ok();
        if read.is_none() {
            self.unread.push(name);
        }
        read
    }

    fn get<T: DeserializeOwned>(&mut self, name: &'static str) -> Option<T> {
        let value = self.meta.and_then(|meta| meta.get(name))?;
        self.parse(name, value)
    }

    fn refusal(&mut self, name: &'static str, value: &Value) -> Option<Notice> {
        let Refusal { code, message } = self.parse(name, value)?;
        if code.is_none() && message.is_none() {
            self.unread.push(name);
            return None;
        }
        Some(Notice::Refused { level: "error", code: code.unwrap_or_default(), message: message.unwrap_or_default() })
    }
}

/// `refused` is a refusal the view does not carry, such as an arena's answer to a delta.
pub fn graph_status(meta: &Value, refused: &Value) -> Status {
    let mut fields = Fields { meta: meta.as_object(), unread: Vec::new() };
    if !meta.is_object() && !meta.is_null() {
        fields.unread.push("meta");
    }
    let mut notices = Vec::new();
    let of_meta = |name| meta.get(name).unwrap_or(&Value::Null);
    for (name, value) in
        [("refused", refused), ("refusal", of_meta("refusal")), ("admissionRefusal", of_meta("admissionRefusal"))]
    {
        if let Some(notice) = fields.refusal(name, value).filter(|notice| !notices.contains(notice)) {
            notices.push(notice);
        }
    }
    let refused = !notices.is_empty();

    let partial = fields.get::<bool>("partial") == Some(true);
    let mut sources: Vec<String> = Vec::new();
    for source in fields.get::<Vec<String>>("failedSources").unwrap_or_default() {
        if !sources.contains(&source) {
            sources.push(source);
        }
    }
    let withheld = fields.get::<u32>("withheldSources").unwrap_or(0);
    let stale = fields.get::<Vec<StaleSource>>("staleSources").unwrap_or_default();
    let truncated = fields.get::<Truncation>("truncated").filter(|cut| cut.total.is_none_or(|total| cut.shown < total));

    // Next to a refusal: what could not be read may be one.
    if !fields.unread.is_empty() {
        notices.push(Notice::Unread { level: "error", fields: fields.unread });
    }
    if !sources.is_empty() || partial {
        notices.push(Notice::Failed { level: "warning", sources });
    }
    if withheld > 0 {
        notices.push(Notice::Withheld { level: "warning", count: withheld });
    }
    if !stale.is_empty() {
        notices.push(Notice::Stale { level: "warning", sources: stale });
    }
    if let Some(Truncation { shown, total, reason }) = truncated {
        notices.push(Notice::Truncated { level: "info", shown, total, reason });
    }
    Status { refused, complete: notices.is_empty(), notices }
}

/// A state that is not text is passed over: it must not lose the element's other properties.
fn states_or_none<'de, D: Deserializer<'de>>(from: D) -> Result<Option<BTreeMap<String, String>>, D::Error> {
    let states = Option::<BTreeMap<String, Value>>::deserialize(from)?;
    Ok(states.map(|all| all.into_iter().filter_map(|(key, v)| Some((key, v.as_str()?.to_string()))).collect()))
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
    /// What finds it again. Its keys are what the queries behind it have in common.
    #[serde(default)]
    locator: Value,
    #[serde(default)]
    attributes: Option<Map<String, Value>>,
    #[serde(default, deserialize_with = "states_or_none")]
    attribute_state: Option<BTreeMap<String, String>>,
    #[serde(default)]
    provenance: Value,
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
    #[serde(default, deserialize_with = "states_or_none")]
    attribute_state: Option<BTreeMap<String, String>>,
    #[serde(default)]
    provenance: Value,
}

/// Where a value came from.
#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Citation {
    #[serde(skip_serializing_if = "Option::is_none")]
    source_id: Option<String>,
    /// The kind of store, such as `arangodb`.
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    /// The conceptual query this source answered.
    #[serde(skip_serializing_if = "Option::is_none")]
    sparql: Option<String>,
    /// The query as the store ran it.
    #[serde(skip_serializing_if = "Option::is_none")]
    native_query: Option<String>,
    /// Its language, such as `SQL` or `AQL`. Never guessed from the text.
    #[serde(skip_serializing_if = "Option::is_none")]
    native_language: Option<String>,
    /// The tables or collections it read.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    source_objects: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    as_of: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    row_count: Option<u64>,
    /// The source this one is a copy of.
    #[serde(skip_serializing_if = "Option::is_none")]
    copy_of: Option<String>,
    /// It is what a store ran for some of the other queries here, so it is none of its own.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    shared: bool,
    /// Its number, if several queries are behind the element. A `shared` one has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    step: Option<usize>,
    /// The properties that it gave this element, in the ontology's order. Of its keys only if it gave
    /// nothing else, since every query about it has them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    properties: Vec<Named>,
    /// The relationships that it found this node by, or from it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    relationships: Vec<Found>,
    /// It gave every key of the node.
    #[serde(skip)]
    keyed: bool,
    /// A policy keeps the source from this reader. Nothing else is then passed on.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    withheld: bool,
}

/// A property with its label.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Named {
    iri: String,
    label: String,
}

/// What one query found between a node and others.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Found {
    iri: String,
    label: String,
    /// It leads to this node.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    incoming: bool,
    count: u64,
    /// The node at the other end, if there is one only.
    #[serde(skip_serializing_if = "Option::is_none")]
    node: Option<String>,
}

/// Whether a citation says that a policy keeps its source from this reader. Anything but a plain no
/// withholds: a mark that cannot be read must not disclose.
pub(crate) fn is_withheld(citation: &Map<String, Value>) -> bool {
    let marked = !matches!(citation.get("withheld"), None | Some(Value::Null | Value::Bool(false)));
    let kind = citation.get("kind").and_then(Value::as_str);
    marked || kind.is_some_and(|kind| kind.eq_ignore_ascii_case("withheld"))
}

impl Citation {
    /// Reads each field on its own, in camel or snake case, so that an odd one, such as a row count
    /// of -1 for "unknown", does not lose the query beside it. None if nothing in it is read.
    fn read(value: &Value) -> Option<Self> {
        let fields = value.as_object()?;
        let get = |camel: &str, snake: &str, fits: fn(&Value) -> bool| {
            [camel, snake].into_iter().filter_map(|name| fields.get(name)).find(|value| fits(value))
        };
        let text = |camel: &str, snake: &str| {
            get(camel, snake, |v| v.as_str().is_some_and(|text| !text.trim().is_empty()))
                .and_then(Value::as_str)
                .map(str::to_string)
        };
        let kind = text("kind", "kind");
        if is_withheld(fields) {
            return Some(Self { withheld: true, ..Self::default() });
        }
        let citation = Self {
            source_id: text("sourceId", "source_id"),
            kind,
            sparql: text("sparql", "sparql"),
            native_query: text("nativeQuery", "native_query"),
            native_language: text("nativeLanguage", "native_language"),
            source_objects: match get("sourceObjects", "source_objects", |v| v.is_string() || v.is_array()) {
                Some(Value::String(one)) => vec![one.clone()],
                Some(Value::Array(many)) => many.iter().filter_map(Value::as_str).map(str::to_string).collect(),
                _ => Vec::new(),
            },
            as_of: text("asOf", "as_of"),
            row_count: get("rowCount", "row_count", Value::is_u64).and_then(Value::as_u64),
            copy_of: text("copyOf", "copy_of"),
            shared: false,
            step: None,
            properties: Vec::new(),
            relationships: Vec::new(),
            keyed: false,
            withheld: false,
        };
        let shared = citation.native_query.is_some() && fields.get("shared") == Some(&Value::Bool(true));
        (citation != Self::default()).then_some(Self { shared, ..citation })
    }

    /// Adds what a record says that its query gave the element, as `project` writes it in `gave`.
    fn gave(&mut self, record: &Value, names: &Names) {
        let gave = &record["gave"];
        let listed = |field: &str| gave[field].as_array().into_iter().flatten();
        for iri in listed("properties").filter_map(Value::as_str) {
            if !self.properties.iter().any(|one| one.iri == iri) {
                self.properties.push(names.named(iri));
            }
        }
        for one in listed("relationships") {
            let Some(iri) = one["property"].as_str() else { continue };
            let incoming = one["incoming"] == Value::Bool(true);
            let count = one["count"].as_u64().unwrap_or(1);
            let node = one["node"].as_str().map(str::to_string);
            let same = |found: &&mut Found| found.iri == iri && found.incoming == incoming;
            let Some(found) = self.relationships.iter_mut().find(same) else {
                let label = names.named(iri).label;
                self.relationships.push(Found { iri: iri.to_string(), label, incoming, count, node });
                continue;
            };
            if (found.count, &found.node) != (count, &node) {
                // Two that are named are two. Of more, nobody says how many are in both.
                let both_named = found.node.is_some() && node.is_some();
                found.count = if both_named { 2 } else { found.count.max(count) };
                found.node = None;
            }
        }
    }

    fn is_step(&self) -> bool {
        !self.shared && (self.sparql.is_some() || self.native_query.is_some() || self.gives())
    }

    fn gives(&self) -> bool {
        !self.properties.is_empty() || !self.relationships.is_empty()
    }

    /// Puts its properties in order, without the keys if it gave more than those.
    fn tidy(&mut self, names: &Names) {
        let is_key = |one: &Named| names.keys.contains(&one.iri.as_str());
        self.keyed = names.keys.iter().all(|key| self.properties.iter().any(|one| one.iri == *key));
        if !self.relationships.is_empty() || !self.properties.iter().all(is_key) {
            self.properties.retain(|one| !is_key(one));
        }
        let place = |one: &Named| names.ontology.properties.iter().position(|p| p.iri == one.iri);
        self.properties.sort_by_cached_key(|one| (place(one).unwrap_or(usize::MAX), one.iri.clone()));
    }
}

/// The names of what an element has, and the keys that it is found by.
struct Names<'a> {
    ontology: &'a Ontology,
    keys: Vec<&'a str>,
}

impl Names<'_> {
    fn named(&self, iri: &str) -> Named {
        let label = property_label(self.ontology, iri);
        Named { iri: iri.to_string(), label: label.unwrap_or_else(|| local_name(iri).to_string()) }
    }
}

/// What an element's provenance says: its source, its citations, and how much could not be read.
fn provenance(value: &Value, names: &Names) -> (Option<String>, Vec<Citation>, usize) {
    let mut unread = 0;
    if !value.is_null() && !value.is_object() {
        unread += 1;
    }
    let mut source = match value.get("source") {
        None | Some(Value::Null) => None,
        Some(Value::String(source)) => Some(source.clone()),
        Some(_) => {
            unread += 1;
            None
        }
    };
    let alone;
    let (given, whole): (&[Value], bool) = match value.get("citations") {
        None | Some(Value::Null) => (&[], true),
        Some(Value::Array(all)) => (all, true),
        Some(one @ Value::Object(_)) => {
            alone = [one.clone()];
            (&alone, true)
        }
        Some(_) => (&[], false),
    };
    unread += usize::from(!whole);
    let mut read: Vec<(Citation, &Value)> = Vec::new();
    for one in given {
        match Citation::read(one) {
            Some(citation) => read.push((citation, one)),
            None => unread += 1,
        }
    }
    // Beside a withheld citation, or citations that may hold one, a name that no open citation
    // gives may be the withheld one's.
    if !whole || read.iter().any(|(citation, _)| citation.withheld) {
        let open: BTreeSet<String> = read.iter().filter_map(|(citation, _)| citation.source_id.clone()).collect();
        source = source.filter(|name| open.contains(name));
        for (citation, _) in &mut read {
            citation.copy_of = citation.copy_of.take().filter(|name| open.contains(name));
        }
    }
    let mut kept: Vec<(Citation, Vec<&Value>)> = Vec::new();
    for (citation, record) in read {
        if citation == Citation::default() {
            unread += 1;
            continue;
        }
        // Several withheld sources stay several; the same query twice is one.
        let twin = if citation.withheld { None } else { kept.iter_mut().find(|(other, _)| *other == citation) };
        match twin {
            Some((_, records)) => records.push(record),
            None => kept.push((citation, vec![record])),
        }
    }
    let told = |(mut citation, records): (Citation, Vec<&Value>)| {
        if !citation.withheld {
            for record in records {
                citation.gave(record, names);
            }
            citation.tidy(names);
        }
        citation
    };
    let mut citations: Vec<Citation> = kept.into_iter().map(told).collect();
    let mut steps: Vec<&mut Citation> = citations.iter_mut().filter(|citation| citation.is_step()).collect();
    if steps.len() > 1 {
        for (i, citation) in steps.iter_mut().enumerate() {
            citation.step = Some(i + 1);
        }
    }
    (source, citations, unread)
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
    /// `present`, `null`, `partial` or `masked`: known, known to be empty, not loaded, or hidden by a policy.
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
    /// Citations, and parts of the provenance, in which this version can read nothing. Said, not dropped in silence.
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
        /// Of a node that several queries are behind: its keys, if every one of them gave those. A store
        /// can also say by its own id that two answers are about one node, and then this is empty.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        joined_on: Vec<Named>,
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
    provenance_in: &Value,
    names: &Names,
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
                    State::Masked => MASKED,
                },
                value: if [State::Null, State::Masked].contains(&state) { None } else { value },
            }
        })
        .collect();

    let (source, citations, unread_citations) = provenance(provenance_in, names);
    Facts { properties, source, citations, unread_citations }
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
    let keys = node.locator["keys"].as_object().into_iter().flat_map(|keys| keys.keys()).map(String::as_str);
    let names = Names { ontology, keys: keys.collect() };
    let facts = facts(ontology, node.attributes.as_ref(), node.attribute_state.as_ref(), &node.provenance, &names);
    let steps: Vec<&Citation> = facts.citations.iter().filter(|citation| citation.step.is_some()).collect();
    let joined = !steps.is_empty() && steps.iter().all(|citation| citation.keyed);
    Detail::Node {
        joined_on: if joined { names.keys.iter().map(|key| names.named(key)).collect() } else { Vec::new() },
        label: node.label.filter(|label| !label.is_empty()).unwrap_or_else(|| node.id.clone()),
        id: node.id,
        classes,
        ephemeral: node.identity_kind.as_deref() == Some("ephemeral"),
        review: node.review,
        check: node.check,
        facts,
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
        facts: facts(
            ontology,
            edge.attributes.as_ref(),
            edge.attribute_state.as_ref(),
            &edge.provenance,
            &Names { ontology, keys: Vec::new() },
        ),
    }
}
