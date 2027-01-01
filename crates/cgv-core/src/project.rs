//! From the rows of a SPARQL SELECT to the graph behind them.
//!
//! `arango-sparql-py` answers a `graph` run with rows that bind every variable and with the
//! query's triple patterns (its `GraphShape`). The patterns say what a row means:
//! `?loan :borrowedBy ?member` is an edge, `?member :name ?n` a value, `?loan a :Loan` a class.
//! [`project`] applies them to each row and gives every entity its conceptual identity, so the same
//! entities stored in another physical layout, or reached by browsing, are the same nodes.
//!
//! Nothing is guessed from a field's name or a value's looks. A store's document id never leaves:
//! an entity without a declared key gets an ephemeral id, and a value that may be a document id
//! but that the ontology does not explain is reported instead of shown.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Map, Number, Value};

use crate::arena::{EDGE_LIMIT, NODE_LIMIT};
use crate::identity::{
    find_root_class, is_too_large, mint_conceptual_edge_id, mint_conceptual_id, plain_text, Rounded,
};
use crate::ontology::{Ontology, OntologyIndex, PropertyDef};
use crate::resolve::MASKED;
use crate::sparql::Group;

pub(crate) const RDF_TYPE: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
/// What a store calls its own ids. As an identity key they would put one in a node's id.
const PHYSICAL_KEYS: [&str; 4] = ["_id", "_key", "_from", "_to"];

pub(crate) type Row = Map<String, Value>;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIn {
    pub(crate) ontology: Ontology,
    /// The service's answer to a `graph` run, as it came.
    pub(crate) result: RunResult,
    /// The rows of the table that the graph is drawn beside. Only what is behind them is kept.
    #[serde(default)]
    pub(crate) rows: Option<Vec<Row>>,
    #[serde(default)]
    pub(crate) tenant_id: Option<String>,
    /// Which source this is. Goes into locators and provenance.
    #[serde(default)]
    pub(crate) source_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct RunResult {
    #[serde(default)]
    pub bindings: Vec<Row>,
    #[serde(default)]
    pub truncated: bool,
    /// Columns whose values are all literals of one datatype.
    #[serde(default)]
    pub terms: BTreeMap<String, Value>,
    #[serde(default)]
    pub graph: Option<Shape>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Shape {
    #[serde(default)]
    pub patterns: Vec<Pattern>,
    /// False when the rows bind only what the query selects, as with a GROUP BY.
    #[serde(default)]
    pub widened: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Term {
    Var(String),
    Iri(String),
    Literal(String),
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Pattern {
    pub subject: Term,
    pub predicate: Term,
    pub object: Term,
    /// What the service says the predicate is. It says `property` of what its schema lacks, too.
    #[serde(default)]
    pub kind: Option<String>,
    /// For a pattern in an OPTIONAL or a UNION branch: it holds for a row that binds one variable
    /// of each group.
    #[serde(default, deserialize_with = "groups")]
    pub when: Vec<Group>,
    /// For a relationship that a computation found: what it says of it, by property and variable.
    #[serde(skip)]
    pub carries: Vec<(String, String)>,
    /// It holds only for a row with a value for one of these that can be read, and not one that is withheld.
    #[serde(skip)]
    pub readable: Option<Group>,
    /// Of several answers, the one that it is about. A host gives the place of what ran for it in the
    /// citations of the view.
    #[serde(default)]
    pub answer: Option<usize>,
}

fn groups<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<Group>, D::Error> {
    Ok(Vec::<Vec<String>>::deserialize(from)?.into_iter().map(Group::from).collect())
}

/// The groups of which a row binds a variable, also to a value that is withheld. One that many patterns share is
/// looked for once.
#[derive(Default)]
pub(crate) struct Held<'p>(BTreeMap<*const String, (&'p Group, bool)>);

impl<'p> Held<'p> {
    /// Whether the row, the same at each call, binds one variable of each group.
    pub(crate) fn all(&mut self, when: &'p [Group], row: &Row) -> bool {
        when.iter().all(|group| {
            let look = || (group, group.iter().any(|name| has_value(row, name)));
            self.0.entry(group.as_ptr()).or_insert_with(look).1
        })
    }
}

pub(crate) fn holds(when: &[Group], row: &Row) -> bool {
    Held::default().all(when, row)
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Type,
    Relationship,
    Property,
    /// One of the store's own fields.
    Physical,
    /// Nobody says.
    Open,
}

/// By property, then by the value's text: each value once, and in the same order whatever order the
/// rows came in.
type Values = BTreeMap<String, BTreeMap<String, Value>>;
/// By subject, property and object.
type Links = BTreeMap<(String, String, String), Link>;
/// The answers that something was read from, if the patterns say, and what each said of it.
pub(crate) type Answers = BTreeMap<usize, Said>;

/// What one answer says of a node, so that a reader can tell what each of several queries was for.
#[derive(Debug, Default, Clone, PartialEq)]
pub(crate) struct Said {
    properties: BTreeSet<String>,
    /// By relationship, and whether it leads to the node: to how many others, and to which if it is one.
    relationships: BTreeMap<(String, bool), (usize, Option<String>)>,
}

impl Said {
    fn linked(&mut self, property: &str, incoming: bool, other: &str) {
        let (count, only) = self.relationships.entry((property.to_string(), incoming)).or_default();
        *count += 1;
        *only = (*count == 1).then(|| other.to_string());
    }

    /// Without what a prefix names.
    pub(crate) fn without(&self, prefix: &str) -> Self {
        let mut rest = self.clone();
        rest.properties.retain(|iri| !iri.starts_with(prefix));
        rest.relationships.retain(|(iri, _), _| !iri.starts_with(prefix));
        rest
    }

    fn json(&self) -> Value {
        let mut out = json!({});
        if !self.properties.is_empty() {
            out["properties"] = json!(self.properties);
        }
        if !self.relationships.is_empty() {
            let one = |((property, incoming), (count, only)): (&(String, bool), &(usize, Option<String>))| {
                let mut one = json!({ "property": property, "count": count });
                if *incoming {
                    one["incoming"] = json!(true);
                }
                if let Some(node) = only {
                    one["node"] = json!(node);
                }
                one
            };
            out["relationships"] = self.relationships.iter().map(one).collect();
        }
        out
    }
}

/// The provenance of an element: its source, the places of what ran for it, and what each of those
/// said of it, in the same order.
pub(crate) fn cited(source: &str, said: impl IntoIterator<Item = (usize, Said)>) -> Value {
    let (cites, said): (Vec<usize>, Vec<Said>) = said.into_iter().unzip();
    let mut out = json!({ "source": source });
    if !cites.is_empty() {
        out["cites"] = json!(cites);
    }
    if said.iter().any(|said| *said != Said::default()) {
        out["gave"] = said.iter().map(Said::json).collect();
    }
    out
}

/// Leaves some relationships out of what the queries behind an element gave it.
pub(crate) fn forget_links(provenance: &mut Value, forget: impl Fn(&str) -> bool) {
    let Some(gave) = provenance.get_mut("gave").and_then(Value::as_array_mut) else { return };
    for one in gave.iter_mut().filter_map(Value::as_object_mut) {
        let Some(links) = one.get_mut("relationships").and_then(Value::as_array_mut) else { continue };
        links.retain(|link| !link["property"].as_str().is_some_and(&forget));
        if links.is_empty() {
            one.remove("relationships");
        }
    }
    if gave.iter().all(|one| one.as_object().is_some_and(Map::is_empty)) {
        provenance.as_object_mut().map(|fields| fields.remove("gave"));
    }
}

#[derive(Default)]
struct Link {
    said: Values,
    answers: BTreeSet<usize>,
}

fn attributes(values: &Values) -> Map<String, Value> {
    let one_or_all = |values: &BTreeMap<String, Value>| {
        let mut all: Vec<Value> = values.values().cloned().collect();
        if all.len() == 1 {
            all.remove(0)
        } else {
            Value::Array(all)
        }
    };
    values.iter().map(|(property, values)| (property.clone(), one_or_all(values))).collect()
}

/// One entity of the store, with everything the rows say about it.
#[derive(Default)]
struct Entity {
    asserted: BTreeSet<String>,
    /// From the domain and range of the properties it is used with. Counts only without the above.
    implied: BTreeSet<String>,
    values: Values,
    /// Properties that it has, with a value that could not be taken over.
    unloaded: BTreeSet<String>,
    /// Properties with a value that a policy withholds.
    masked: BTreeSet<String>,
    answers: Answers,
}

impl Entity {
    /// Every class it is known to have: either kind may be the one that declares its key.
    fn all_classes(&self) -> BTreeSet<&String> {
        self.asserted.union(&self.implied).collect()
    }

    fn classes(&self) -> &BTreeSet<String> {
        if self.asserted.is_empty() {
            &self.implied
        } else {
            &self.asserted
        }
    }
}

#[derive(Debug, Serialize, PartialEq, Eq, PartialOrd, Ord)]
pub struct Unidentified {
    /// The class whose key is missing, or null for entities with no class.
    class: Option<String>,
    /// The declared keys that the rows do not give one value for. Empty if none is declared.
    keys: Vec<String>,
    count: usize,
}

#[derive(Debug, Serialize)]
pub struct Ambiguous {
    property: String,
    count: usize,
}

/// What was not taken over as it is, so that a host can say so or ask a fuller query.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    rows: usize,
    /// Entities with an ephemeral id. They do not match the same entity reached another way.
    unidentified: Vec<Unidentified>,
    /// Properties that the ontology does not explain, with values that may be ids of the store.
    /// Those values are left out.
    ambiguous: Vec<Ambiguous>,
    /// Entities bound to something that is not an id.
    unread_entities: usize,
    /// Values bound as a class that are neither in the ontology nor an IRI, such as a stored field's.
    unread_classes: usize,
    /// Classes whose declared key is one of the store's own fields. It is not used.
    physical_keys: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Projection {
    pub(crate) nodes: Vec<Value>,
    pub(crate) edges: Vec<Value>,
    pub(crate) meta: Value,
    pub(crate) report: Report,
    /// By the id of a node or edge. Empty if the patterns do not say.
    #[serde(skip)]
    pub(crate) answers: BTreeMap<String, Answers>,
}

pub(crate) fn bound<'a>(row: &'a Row, name: &str) -> Option<&'a Value> {
    row.get(name).filter(|value| !value.is_null() && !is_withheld(value))
}

/// What a row holds in the place of a value that a policy withholds. No store has a value like it.
pub(crate) fn withheld() -> Value {
    json!({ WITHHELD: true })
}

const WITHHELD: &str = "urn:cgv:withheld";

pub(crate) fn is_withheld(value: &Value) -> bool {
    value.as_object().is_some_and(|cell| cell.len() == 1 && cell.contains_key(WITHHELD))
}

/// Whether the row has a value for it, also one that is withheld.
fn has_value(row: &Row, name: &str) -> bool {
    row.get(name).is_some_and(|value| !value.is_null())
}

/// `scheme:rest`. A document id has its slash before any colon, so it is never one.
fn is_iri(text: &str) -> bool {
    let Some((scheme, rest)) = text.split_once(':') else { return false };
    scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        && scheme.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
        && !rest.is_empty()
        && !rest.contains(char::is_whitespace)
}

/// An IRI that names the entity itself. `arango:` ones are made from a document id.
fn names_entity(text: &str) -> bool {
    is_iri(text) && !text.starts_with("arango:")
}

/// `collection/key`, or anything else that could tell where the store keeps something.
fn may_be_store_id(text: &str) -> bool {
    let document = text.split_once('/').is_some_and(|(collection, key)| {
        !collection.is_empty()
            && collection.chars().all(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
            && !key.is_empty()
            && !key.contains(|c: char| c == '/' || c.is_whitespace())
    });
    document || is_iri(text)
}

/// Whether a value is, or holds, what may be a store's id.
fn holds_store_id(value: &Value) -> bool {
    match value {
        Value::String(text) => may_be_store_id(text),
        Value::Array(items) => items.iter().any(holds_store_id),
        Value::Object(fields) => {
            fields.iter().any(|(name, value)| PHYSICAL_KEYS.contains(&name.as_str()) || holds_store_id(value))
        }
        _ => false,
    }
}

pub(crate) fn local_name(iri: &str) -> &str {
    iri.rsplit(['#', '/', ':']).find(|part| !part.is_empty()).unwrap_or(iri)
}

struct Reader<'a> {
    index: &'a OntologyIndex<'a>,
    properties: BTreeMap<&'a str, &'a PropertyDef>,
    /// Properties that a class names as its key or label.
    named: BTreeSet<&'a str>,
    terms: &'a BTreeMap<String, Value>,
    /// Variables that are the subject of a pattern: RDF has no literal subjects.
    subjects: BTreeSet<&'a str>,
    entities: BTreeMap<String, Entity>,
    links: Links,
    ambiguous: BTreeMap<String, BTreeSet<(String, String)>>,
    unread: BTreeSet<String>,
    unread_classes: BTreeSet<String>,
}

impl<'a> Reader<'a> {
    fn kind(&self, pattern: &Pattern, predicate: &str) -> Kind {
        match pattern.kind.as_deref() {
            Some("type") => return Kind::Type,
            Some("relationship") => return Kind::Relationship,
            _ => {}
        }
        if predicate == RDF_TYPE {
            return Kind::Type;
        }
        if PHYSICAL_KEYS.contains(&local_name(predicate)) {
            return Kind::Physical;
        }
        match self.properties.get(predicate).and_then(|p| p.kind.as_deref()) {
            // The service read a value here, whatever this ontology says.
            Some("object") if pattern.kind.as_deref() == Some("property") => {}
            Some("object") => return Kind::Relationship,
            Some("datatype") => return Kind::Property,
            None if self.named.contains(predicate) => return Kind::Property,
            _ => {}
        }
        match &pattern.object {
            Term::Iri(_) => Kind::Relationship,
            Term::Var(name) if self.subjects.contains(name.as_str()) => Kind::Relationship,
            Term::Var(name) if self.terms.contains_key(name) => Kind::Property,
            Term::Literal(_) => Kind::Property,
            Term::Var(_) => Kind::Open,
        }
    }

    /// The id of the entity a term stands for in this row.
    fn entity(&mut self, term: &Term, row: &Row) -> Option<String> {
        match term {
            Term::Iri(iri) => Some(iri.clone()),
            Term::Literal(_) => None,
            Term::Var(name) => match bound(row, name)? {
                Value::String(id) if !id.is_empty() => Some(id.clone()),
                other => {
                    self.unread.insert(format!("{name} {other}"));
                    None
                }
            },
        }
    }

    /// The one class that a property's domain or range names, if the ontology has it.
    fn implied(&self, classes: impl Fn(&PropertyDef) -> &[String], property: &str) -> Option<String> {
        match self.properties.get(property).map(|p| classes(p)) {
            Some([only]) if self.index.class(only).is_some() => Some(only.clone()),
            _ => None,
        }
    }

    fn note(&mut self, id: &str) -> &mut Entity {
        self.entities.entry(id.to_string()).or_default()
    }

    /// An entity that a pattern's answer is about.
    fn answered(&mut self, id: &str, pattern: &Pattern) -> &mut Entity {
        let entity = self.note(id);
        if let Some(answer) = pattern.answer {
            entity.answers.entry(answer).or_default();
        }
        entity
    }

    /// What a pattern says of a row for which it holds.
    fn read(&mut self, pattern: &Pattern, row: &Row) {
        let predicate = match &pattern.predicate {
            Term::Iri(iri) => iri.clone(),
            Term::Var(name) => match bound(row, name) {
                Some(Value::String(iri)) => iri.clone(),
                _ => return,
            },
            Term::Literal(_) => return,
        };
        let Some(subject) = self.entity(&pattern.subject, row) else { return };
        self.answered(&subject, pattern);
        let kind = self.kind(pattern, &predicate);
        if kind == Kind::Type {
            let class = match &pattern.object {
                Term::Iri(iri) => Some(iri.clone()),
                Term::Var(name) => match bound(row, name) {
                    Some(Value::String(class)) if self.index.class(class).is_some() || names_entity(class) => {
                        Some(class.clone())
                    }
                    Some(other) => {
                        self.unread_classes.insert(other.to_string());
                        None
                    }
                    None => None,
                },
                Term::Literal(_) => None,
            };
            if let Some(class) = class.filter(|class| !class.is_empty()) {
                self.note(&subject).asserted.insert(class);
            }
            return;
        }
        if kind != Kind::Open {
            if let Some(class) = self.implied(|p| &p.domain, &predicate) {
                self.note(&subject).implied.insert(class);
            }
        }
        if kind == Kind::Relationship {
            let Some(object) = self.entity(&pattern.object, row) else { return };
            let class = self.implied(|p| &p.range, &predicate);
            self.answered(&object, pattern).implied.extend(class);
            let link = self.links.entry((subject, predicate, object)).or_default();
            link.answers.extend(pattern.answer);
            for (property, name) in &pattern.carries {
                if let Some(value) = bound(row, name) {
                    link.said.entry(property.clone()).or_default().insert(value.to_string(), value.clone());
                }
            }
            return;
        }
        let value = match &pattern.object {
            Term::Var(name) => match bound(row, name) {
                Some(value) => value.clone(),
                None => {
                    if row.get(name).is_some_and(is_withheld) {
                        self.note(&subject).masked.insert(predicate);
                    }
                    return;
                }
            },
            Term::Iri(iri) => Value::String(iri.clone()),
            // The pattern gives a constant's text but not its datatype: 0.8 or "0.8".
            Term::Literal(text) => match self.constant(&predicate, text) {
                Some(value) => value,
                None => {
                    self.note(&subject).unloaded.insert(predicate);
                    return;
                }
            },
        };
        if kind == Kind::Physical || (kind == Kind::Open && holds_store_id(&value)) {
            self.ambiguous.entry(predicate.clone()).or_default().insert((subject.clone(), value.to_string()));
            self.note(&subject).unloaded.insert(predicate);
            return;
        }
        let entity = self.note(&subject);
        if let Some(said) = pattern.answer.and_then(|answer| entity.answers.get_mut(&answer)) {
            said.properties.insert(predicate.clone());
        }
        entity.values.entry(predicate).or_default().insert(value.to_string(), value);
    }

    /// The value a constant stands for, if the property's range says how to read its text.
    fn constant(&self, property: &str, text: &str) -> Option<Value> {
        let [range] = &self.properties.get(property)?.range[..] else { return None };
        match crate::ontology::datatype(range) {
            "string" => Some(Value::String(text.to_string())),
            "boolean" => text.parse().ok().map(Value::Bool),
            "integer" | "int" | "long" => text.parse::<i64>().ok().map(Value::from),
            // How the store holds it is not known: maybe rounded.
            "number" | "decimal" | "double" | "float" if is_too_large(text) => None,
            "number" | "decimal" | "double" | "float" => serde_json::from_str::<Number>(text).ok().map(Value::Number),
            _ => None,
        }
    }
}

/// How the instances of a class are identified: the root its ids are minted under, and the keys the
/// root declares, or else the nearest ancestor that declares any.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyRule {
    #[serde(rename = "rootClass")]
    pub(crate) root: String,
    pub(crate) keys: Vec<String>,
    /// The declared key is one of the store's own fields, and is not used.
    physical: bool,
}

pub(crate) fn key_rule(index: &OntologyIndex, edges: &[(String, String)], class: &str) -> KeyRule {
    let root = find_root_class(edges, class);
    let keys_of = |iri: &str| index.class(iri).map(|c| c.key_fields.clone()).unwrap_or_default();
    let mut keys = keys_of(&root);
    let mut level = BTreeSet::from([class.to_string()]);
    let mut seen: BTreeSet<String> = BTreeSet::new();
    while keys.is_empty() && !level.is_empty() {
        keys = level.iter().map(|iri| keys_of(iri)).find(|keys| !keys.is_empty()).unwrap_or_default();
        let next = level
            .iter()
            .flat_map(|iri| index.parent_edges(iri))
            .map(|edge| edge.super_class.clone())
            .collect::<Vec<_>>();
        seen.append(&mut level);
        level = next.into_iter().filter(|iri| !seen.contains(iri)).collect();
    }
    let physical = keys.iter().any(|key| PHYSICAL_KEYS.contains(&local_name(key)));
    if physical {
        keys.clear();
    }
    KeyRule { root, keys, physical }
}

/// How instances of a class are identified, for a host that asks for the keys it needs.
pub fn identity_keys(ontology: &Ontology, class: &str) -> KeyRule {
    let edges: Vec<(String, String)> =
        ontology.sub_class_edges.iter().map(|e| (e.sub_class.clone(), e.super_class.clone())).collect();
    key_rule(&OntologyIndex::new(ontology), &edges, class)
}

/// The one value an entity has for a key. Several do not identify it, nor does an empty one. `1` and
/// `"1"` give the same id, so they are one.
fn single(entity: &Entity, key: &str, rounded: &Rounded) -> Option<Value> {
    let mut values = entity.values.get(key)?.values().map(|value| match value {
        Value::Array(items) if items.len() == 1 => &items[0],
        value => value,
    });
    let first = values.next()?;
    let text = rounded.key_text(first)?;
    values.all(|other| rounded.key_text(other).as_ref() == Some(&text)).then(|| first.clone())
}

/// A node in the making: one or more of the store's entities that are the same thing.
struct Draft {
    /// The class its id was minted under.
    root: String,
    entity: Entity,
    identity_kind: &'static str,
    keys: Map<String, Value>,
    /// The IRI that names it, if that is its id.
    iri: Option<String>,
}

/// The rows of `result` that are behind the table's rows.
fn behind(bindings: Vec<Row>, table: Option<&Vec<Row>>) -> Vec<Row> {
    let Some(table) = table else { return bindings };
    let columns: BTreeSet<&String> = table.iter().flat_map(Map::keys).collect();
    let key = |row: &Row| {
        let cells: Vec<&Value> = columns.iter().map(|name| row.get(*name).unwrap_or(&Value::Null)).collect();
        json!(cells).to_string()
    };
    let shown: BTreeSet<String> = table.iter().map(key).collect();
    bindings.into_iter().filter(|row| shown.contains(&key(row))).collect()
}

pub fn project(input: ProjectIn, rounded: &Rounded) -> Projection {
    let ProjectIn { ontology, result, rows: table, tenant_id, source_id } = input;
    let RunResult { bindings, truncated, terms, graph } = result;
    let index = OntologyIndex::new(&ontology);
    let limit = bindings.len();
    let rows = behind(bindings, table.as_ref());
    let no_graph = match &graph {
        None => "This result does not say how its rows are connected.",
        Some(Shape { widened: Some(false), .. }) => "This query's rows do not hold the entities behind them.",
        Some(_) => "This result has rows but no entities to draw.",
    };
    let patterns = graph.filter(|shape| shape.widened != Some(false)).map(|shape| shape.patterns).unwrap_or_default();

    let mut reader = Reader {
        index: &index,
        properties: ontology.properties.iter().map(|p| (p.iri.as_str(), p)).collect(),
        named: ontology
            .classes
            .iter()
            .flat_map(|class| class.key_fields.iter().chain(&class.label_property))
            .map(String::as_str)
            .collect(),
        terms: &terms,
        subjects: patterns
            .iter()
            .filter_map(|p| match &p.subject {
                Term::Var(name) => Some(name.as_str()),
                _ => None,
            })
            .collect(),
        entities: BTreeMap::new(),
        links: Links::new(),
        ambiguous: BTreeMap::new(),
        unread: BTreeSet::new(),
        unread_classes: BTreeSet::new(),
    };
    for row in &rows {
        let mut held = Held::default();
        for pattern in patterns.iter().filter(|pattern| held.all(&pattern.when, row)) {
            if pattern.readable.as_ref().is_some_and(|names| names.iter().all(|name| bound(row, name).is_none())) {
                continue;
            }
            reader.read(pattern, row);
        }
    }
    let Reader { entities, links, ambiguous, unread, unread_classes, properties, .. } = reader;

    // Identity.
    let edges: Vec<(String, String)> =
        ontology.sub_class_edges.iter().map(|e| (e.sub_class.clone(), e.super_class.clone())).collect();
    let mut rules: BTreeMap<String, KeyRule> = BTreeMap::new();
    let mut physical: BTreeSet<String> = BTreeSet::new();
    let mut unidentified: BTreeMap<(Option<String>, Vec<String>), usize> = BTreeMap::new();
    let mut ids: BTreeMap<String, String> = BTreeMap::new();
    let mut drafts: BTreeMap<String, Draft> = BTreeMap::new();
    for (store_id, entity) in entities {
        let known = entity.all_classes();
        for class in known.iter().copied() {
            if !rules.contains_key(class) {
                let rule = key_rule(&index, &edges, class);
                if rule.physical {
                    physical.insert(class.clone());
                }
                rules.insert(class.clone(), rule);
            }
        }
        // Of several classes, one whose keys it has, and rather one that the rows state: asking for
        // one more property must not change an id.
        let lacks = |rule: &KeyRule| {
            rule.keys.is_empty() || rule.keys.iter().any(|key| single(&entity, key, rounded).is_none())
        };
        let chosen = known.iter().map(|class| (*class, &rules[*class])).min_by_key(|(class, rule)| {
            (lacks(rule), rule.keys.is_empty(), !entity.asserted.contains(*class), &rule.root, &rule.keys, *class)
        });
        let (root, keys) = chosen.map_or(("Unclassed", &[][..]), |(_, rule)| (rule.root.as_str(), &rule.keys[..]));
        let mut held = Map::new();
        for key in keys {
            if let Some(value) = single(&entity, key, rounded) {
                held.insert(key.clone(), value);
            }
        }
        // The store's id only as a hash: the same entity is the same node on the next query.
        let seed = json!([source_id, store_id]).to_string();
        let (mut id, mut identity_kind) =
            mint_conceptual_id(root, keys, &held, tenant_id.as_deref(), Some(&seed), rounded);
        let mut iri = None;
        if identity_kind != "canonical" {
            held.clear();
            if names_entity(&store_id) {
                id = store_id.clone();
                iri = Some(store_id.clone());
                // With a declared key, browsing would find it under another id.
                if keys.is_empty() {
                    identity_kind = "canonical";
                }
            }
        }
        if identity_kind != "canonical" {
            let missing = keys.iter().filter(|key| single(&entity, key, rounded).is_none()).cloned().collect();
            *unidentified.entry((chosen.map(|(class, _)| class.clone()), missing)).or_default() += 1;
        }
        ids.insert(store_id, id.clone());
        match drafts.get_mut(&id) {
            None => {
                drafts.insert(id, Draft { root: root.to_string(), entity, identity_kind, keys: held, iri });
            }
            Some(draft) => {
                draft.entity.asserted.extend(entity.asserted);
                draft.entity.implied.extend(entity.implied);
                draft.entity.unloaded.extend(entity.unloaded);
                draft.entity.masked.extend(entity.masked);
                for (answer, said) in entity.answers {
                    draft.entity.answers.entry(answer).or_default().properties.extend(said.properties);
                }
                for (property, values) in entity.values {
                    draft.entity.values.entry(property).or_default().extend(values);
                }
            }
        }
    }
    let mut joined = Links::new();
    for ((subject, property, object), Link { said, answers }) in links {
        let link: &mut Link = joined.entry((ids[&subject].clone(), property, ids[&object].clone())).or_default();
        link.answers.extend(answers);
        for (property, values) in said {
            link.said.entry(property).or_default().extend(values);
        }
    }
    let links = joined;
    for ((subject, property, object), Link { answers, .. }) in &links {
        for (end, incoming, other) in [(subject, false, object), (object, true, subject)] {
            let Some(draft) = drafts.get_mut(end) else { continue };
            for answer in answers {
                draft.entity.answers.entry(*answer).or_default().linked(property, incoming, other);
            }
        }
    }

    let report = Report {
        rows: rows.len(),
        unidentified: unidentified
            .into_iter()
            .map(|((class, keys), count)| Unidentified { class, keys, count })
            .collect(),
        ambiguous: ambiguous
            .into_iter()
            .map(|(property, values)| Ambiguous { property, count: values.len() })
            .collect(),
        unread_entities: unread.len(),
        unread_classes: unread_classes.len(),
        physical_keys: physical.into_iter().collect(),
    };

    let mut meta = json!({ "abstractionLevel": "instance", "seedless": true });
    if truncated {
        // The service stopped there, so how many there are is not known.
        meta["truncated"] = json!({ "shown": limit, "reason": "row limit" });
    }
    if drafts.len() > NODE_LIMIT || links.len() > EDGE_LIMIT {
        meta["admissionRefusal"] = json!({
            "code": "ADMISSION_REFUSED",
            "message": format!(
                "This result has {} nodes and {} edges. The limit is {NODE_LIMIT} nodes and {EDGE_LIMIT} edges.",
                drafts.len(),
                links.len()
            ),
        });
        return Projection { nodes: Vec::new(), edges: Vec::new(), meta, report, answers: BTreeMap::new() };
    }
    if drafts.is_empty() && !rows.is_empty() {
        // Rows without a graph are not an empty graph.
        meta["refusal"] = json!({ "code": "NO_GRAPH", "message": no_graph });
    }

    let provenance = |answers: &Answers| {
        Some(cited(source_id.as_ref()?, answers.iter().map(|(answer, said)| (*answer, said.clone()))))
    };
    let mut expected: BTreeMap<Vec<String>, Vec<&str>> = BTreeMap::new();
    let nodes = drafts
        .iter()
        .map(|(id, draft)| {
            let entity = &draft.entity;
            // A class that follows from another one adds nothing, and whether the rows state it
            // depends on what was asked. One that the ontology does not define says too little for that.
            let follows = |class: &String| {
                let below = |other: &&String| {
                    index.class(other).is_some()
                        && index.is_subclass_of(other, class)
                        && !index.is_subclass_of(class, other)
                };
                entity.classes().iter().any(|other| below(&other))
            };
            let classes: Vec<String> = entity.classes().iter().filter(|class| !follows(class)).cloned().collect();
            let asserted: Vec<&str> = classes.iter().map(String::as_str).collect();
            let resolution = index.resolve_effective_class(&asserted);
            let mut attributes = attributes(&entity.values);
            for (key, value) in &draft.keys {
                if entity.values.get(key).is_some_and(|values| values.len() > 1) {
                    attributes.insert(key.clone(), value.clone());
                }
            }
            // What its class can have and the rows do not hold is not known, which is not the same as
            // not there: a query need not ask, and an OPTIONAL can fail on another of its patterns.
            let asked = expected.entry(classes.clone()).or_insert_with(|| {
                let has = |p: &&PropertyDef| {
                    p.kind.as_deref() == Some("datatype")
                        && p.domain.iter().any(|d| asserted.iter().any(|class| index.is_subclass_of(class, d)))
                };
                properties.values().copied().filter(has).map(|p| p.iri.as_str()).collect()
            });
            let names = resolution.chain.iter().filter_map(|class| index.class(class)?.label_property.as_deref());
            let states: Map<String, Value> = asked
                .iter()
                .copied()
                .chain(names)
                .chain(entity.unloaded.iter().map(String::as_str))
                .filter(|property| !attributes.contains_key(*property))
                .map(|property| (property.to_string(), json!("partial")))
                // Another row can have a value for it. That may not be all, unless it is the key.
                .chain(entity.masked.iter().filter(|property| !draft.keys.contains_key(*property)).map(|property| {
                    (property.clone(), json!(if attributes.contains_key(property) { "partial" } else { MASKED }))
                }))
                .collect();

            let text = |value: &Value| value.as_str().map_or_else(|| value.to_string(), str::to_string);
            let named = resolution
                .chain
                .iter()
                .filter_map(|class| index.class(class)?.label_property.as_deref())
                .find_map(|property| attributes.get(property).filter(|value| plain_text(value).is_some()))
                .map(text);
            let class_label = classes.first().map(|first| {
                let class = resolution.primary_class.as_deref().unwrap_or(first);
                let label = index.class(class).and_then(|c| c.label.clone()).filter(|label| !label.is_empty());
                label.unwrap_or_else(|| local_name(class).to_string())
            });
            let label = named
                .or_else(|| {
                    (!draft.keys.is_empty()).then(|| draft.keys.values().map(text).collect::<Vec<_>>().join(", "))
                })
                .or_else(|| draft.iri.as_deref().map(|iri| local_name(iri).to_string()))
                .or(class_label)
                .unwrap_or_else(|| "Unidentified".to_string());

            let mut node = json!({ "id": id, "label": label, "identityKind": draft.identity_kind });
            match &classes[..] {
                [] => {}
                [only] => node["class"] = json!(only),
                several => node["classes"] = json!(several),
            }
            if !attributes.is_empty() {
                node["attributes"] = Value::Object(attributes);
            }
            if !states.is_empty() {
                node["attributeState"] = Value::Object(states);
            }
            // The class that the keys belong to. A node can also have classes with other keys.
            let keyed = |class: &&String| {
                rules.get(*class).is_some_and(|rule| {
                    rule.root == draft.root
                        && rule.keys.len() == draft.keys.len()
                        && rule.keys.iter().all(|key| draft.keys.contains_key(key))
                })
            };
            let class = resolution.primary_class.as_ref().filter(keyed);
            let class = class.or_else(|| entity.all_classes().into_iter().find(keyed));
            if let (false, Some(class)) = (draft.keys.is_empty(), class) {
                node["locator"] = json!({ "classIri": class, "keys": draft.keys });
                if let Some(source) = &source_id {
                    node["locator"]["sourceId"] = json!(source);
                }
            }
            if let Some(provenance) = provenance(&entity.answers) {
                node["provenance"] = provenance;
            }
            node
        })
        .collect();
    let mut read_from: BTreeMap<String, Answers> = drafts
        .into_iter()
        .filter(|(_, draft)| !draft.entity.answers.is_empty())
        .map(|(id, draft)| (id, draft.entity.answers))
        .collect();
    let mut edges: Vec<Value> = links
        .iter()
        .map(|((source, property, target), Link { said, answers })| {
            let id = mint_conceptual_edge_id(property, source, target, None);
            let answers: Answers = answers.iter().map(|answer| (*answer, Said::default())).collect();
            let mut edge = json!({
                "id": id,
                "source": source,
                "target": target,
                "property": property,
            });
            if let Some(label) = properties.get(property.as_str()).and_then(|p| p.label.as_ref()) {
                edge["label"] = json!(label);
            }
            if !said.is_empty() {
                edge["attributes"] = Value::Object(attributes(said));
            }
            if let Some(provenance) = provenance(&answers) {
                edge["provenance"] = provenance;
            }
            if !answers.is_empty() {
                read_from.insert(id, answers);
            }
            edge
        })
        .collect();
    edges.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    Projection { nodes, edges, meta, report, answers: read_from }
}
