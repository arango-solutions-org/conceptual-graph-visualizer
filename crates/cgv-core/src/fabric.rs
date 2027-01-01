//! From a data fabric's answer to the graph behind it.
//!
//! A fabric answers one question from several sources. Its envelope holds the rows, the question as
//! SPARQL and what each source did, and its catalog the links between sources. [`project`] works
//! out what the rows mean, gives the entities their conceptual identity through
//! [`crate::project`], and adds what only a fabric has: relationships that are matched by value and
//! stored nowhere (`synthetic`), graph computations as attributes, and which sources failed, are out
//! of date, or are withheld.
//!
//! An answer holds only the columns that the question selects, so the entities themselves are often
//! not in it. One whose declared key is there is still known. Of any other nothing is made up: it is
//! left out and reported, with the key that would identify it.

use std::cell::OnceCell;
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Map, Value};

use crate::detail::is_withheld;
use crate::identity::Rounded;
use crate::ontology::{Ontology, OntologyIndex};
use crate::project::{
    self, bound, holds, key_rule, Held, KeyRule, Pattern, ProjectIn, Projection, Row, Said, Term, RDF_TYPE,
};
use crate::sparql::{self, Equal, Group, More, Node};

pub(crate) const FUNCTIONS: &str = "urn:cdf:fn#";
/// The name that a fabric gives every source it keeps from the reader.
const WITHHELD: &str = "withheld";

#[derive(Debug, Deserialize)]
#[serde(try_from = "Given")]
pub struct EnvelopeIn {
    ontology: Ontology,
    envelopes: Vec<Envelope>,
    catalog: Catalog,
    tenant_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Given {
    ontology: Ontology,
    /// The fabric's answer, as it came.
    #[serde(default)]
    envelope: Option<Envelope>,
    /// Or several, to be drawn as one graph.
    #[serde(default)]
    envelopes: Vec<Envelope>,
    /// Its catalog, as it came. Without it no relationship between sources is known.
    #[serde(default, deserialize_with = "or_default")]
    catalog: Catalog,
    #[serde(default)]
    tenant_id: Option<String>,
}

impl TryFrom<Given> for EnvelopeIn {
    type Error = &'static str;

    fn try_from(given: Given) -> Result<Self, Self::Error> {
        let Given { ontology, envelope, envelopes, catalog, tenant_id } = given;
        let envelopes: Vec<Envelope> = envelope.into_iter().chain(envelopes).collect();
        // No answer is not an empty one.
        if envelopes.is_empty() {
            return Err("there is no envelope");
        }
        Ok(EnvelopeIn { ontology, envelopes, catalog, tenant_id })
    }
}

fn or_default<'de, D: Deserializer<'de>, T: Default + Deserialize<'de>>(from: D) -> Result<T, D::Error> {
    Ok(Option::deserialize(from)?.unwrap_or_default())
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Grounded,
    Partial,
    Refused,
}

#[derive(Debug, Deserialize)]
struct Envelope {
    status: Status,
    #[serde(default, deserialize_with = "or_default")]
    bindings: Vec<Row>,
    #[serde(default, deserialize_with = "or_default")]
    citations: Vec<Value>,
    #[serde(default, deserialize_with = "or_default")]
    retrieval_path: Vec<Step>,
    #[serde(default)]
    conceptual_sparql: Option<String>,
    #[serde(default)]
    refusal_reason: Option<String>,
    #[serde(default)]
    refusal_class: Option<String>,
    #[serde(default)]
    authorization_refusal: Option<Reason>,
    #[serde(default)]
    admission_refusal: Option<Reason>,
    #[serde(default)]
    resolution_refusal: Option<Reason>,
    #[serde(default)]
    assembly_refusal: Option<Reason>,
    #[serde(default)]
    concept_refusal: Option<Reason>,
    #[serde(default, deserialize_with = "or_default")]
    failed_sources: Vec<String>,
    #[serde(default, deserialize_with = "or_default")]
    withheld_sources: Vec<String>,
    #[serde(default)]
    empty_reason: Option<Reason>,
}

#[derive(Debug, Deserialize)]
struct Reason {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Step {
    source_id: String,
    #[serde(default)]
    stale: Option<bool>,
    #[serde(default)]
    as_of: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    /// What a concept's or property's name is put after to give its IRI.
    concept_base: String,
    #[serde(default)]
    sources: Vec<Source>,
    #[serde(default)]
    links: Vec<Link>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    source_id: String,
    #[serde(default)]
    concepts: Vec<Concept>,
    #[serde(default)]
    join_keys: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct Concept {
    iri: String,
}

/// A relationship that holds where two properties have the same value.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Link {
    iri: String,
    from: String,
    from_property: String,
    to: String,
    to_property: String,
}

/// An entity that the question is about and the rows do not identify.
#[derive(Debug, Serialize, PartialEq, Eq, PartialOrd, Ord)]
struct Unbound {
    variable: String,
    class: Option<String>,
    /// The declared keys to select. Empty if none is declared, or if the question selects them and
    /// the rows have no value there.
    keys: Vec<String>,
    /// How many rows are about such an entity and do not say which.
    rows: usize,
}

/// A column's name, and for which rows it counts.
type Column = (String, Vec<Group>);

/// A variable that is compared: whose value it is, and of which property.
struct End<'p> {
    entity: &'p str,
    side: Side<'p>,
    /// The variable itself, which a condition can make the same as another one.
    value: &'p str,
    when: &'p [Group],
}

/// The name of the column that a node of the query is read from. The space keeps the made-up ones
/// apart from the query's own.
fn term(node: Node, constants: &mut BTreeMap<String, Value>) -> Term {
    match node {
        Node::Var(name) => Term::Var(name),
        Node::Iri(iri) => Term::Iri(iri),
        Node::Blank(name) => Term::Var(format!("_ {name}")),
        Node::Literal(value) => {
            let name = format!("= {value}");
            constants.insert(name.clone(), value);
            Term::Var(name)
        }
    }
}

fn var(term: &Term) -> Option<&str> {
    match term {
        Term::Var(name) => Some(name),
        _ => None,
    }
}

fn iri(term: &Term) -> Option<&str> {
    match term {
        Term::Iri(iri) => Some(iri),
        _ => None,
    }
}

fn computed(name: &str) -> String {
    format!("{FUNCTIONS}{name}")
}

/// What a policy puts in a value's place. It says nothing of the entity, and as a key it would make
/// all of them one.
fn is_masked(value: &Value) -> bool {
    value.as_str().is_some_and(|text| {
        text == "[REDACTED]"
            || text
                .strip_prefix("hmac-sha256:")
                .is_some_and(|hash| hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()))
    })
}

/// Gives each variable the value of those that a condition makes the same: `(?k AS ?id)` selects `?k`. If the
/// value of one is withheld, so is that of the others that the row does not give.
fn copy_equal(row: &mut Row, equal: &[Equal], masked: &BTreeSet<String>) {
    for _ in 0..equal.len() {
        let mut changed = false;
        for Equal { left, right, when } in equal {
            let hides = |name: &String| row.get(name).is_some_and(project::is_withheld);
            let other = match (hides(left), hides(right)) {
                (true, false) => right,
                (false, true) => left,
                _ => continue,
            };
            if bound(row, other).is_none() && holds(when, row) {
                row.insert(other.clone(), project::withheld());
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    let mut held = Held::default();
    for _ in 0..equal.len() {
        let mut changed = false;
        for equal in equal.iter().filter(|equal| ![&equal.left, &equal.right].iter().any(|name| masked.contains(*name)))
        {
            if !held.all(&equal.when, row) {
                continue;
            }
            let (from, to) = match (bound(row, &equal.left), bound(row, &equal.right)) {
                (Some(value), None) => (value.clone(), &equal.right),
                (None, Some(value)) => (value.clone(), &equal.left),
                _ => continue,
            };
            row.insert(to.clone(), from);
            held = Held::default();
            changed = true;
        }
        if !changed {
            break;
        }
    }
}

/// For each variable, those that a condition makes the same, and when.
type Equals<'s> = BTreeMap<&'s str, Vec<(&'s str, &'s Vec<Group>)>>;

/// For each variable that conditions make the same as others, the first by name of them all.
fn firsts<'s>(equals: &Equals<'s>) -> BTreeMap<&'s str, &'s str> {
    let mut firsts = BTreeMap::new();
    for first in equals.keys() {
        let mut open = vec![*first];
        while let Some(name) = open.pop() {
            if !firsts.contains_key(name) {
                firsts.insert(name, *first);
                open.extend(equals[name].iter().map(|(other, _)| *other));
            }
        }
    }
    firsts
}

/// The variables that conditions make the same as one, and what must hold for each. Of a chain of
/// variables each needs all that the one before it needs, so a step says only what it adds.
struct Same<'s> {
    /// The step before, and what this one adds. The first step adds nothing and has none before it.
    steps: Vec<(usize, &'s [Group])>,
    /// The step that ends at each variable.
    last: BTreeMap<&'s str, usize>,
}

impl<'s> Same<'s> {
    /// All that must hold up to a step, from the first on.
    fn when(&self, mut step: usize) -> Vec<&'s Group> {
        let mut added = Vec::new();
        while step != 0 {
            let (before, also) = self.steps[step];
            added.push(also);
            step = before;
        }
        added.into_iter().rev().flatten().collect()
    }
}

/// The groups without those that are there already: along a chain of conditions it is often one.
fn distinct(when: impl Iterator<Item = Group>) -> Vec<Group> {
    let mut seen: BTreeMap<*const String, Group> = BTreeMap::new();
    when.filter(|group| seen.insert(group.as_ptr(), group.clone()).is_none()).collect()
}

struct Reader<'a> {
    index: &'a OntologyIndex<'a>,
    catalog: &'a Catalog,
    rounded: &'a Rounded,
    sub_classes: Vec<(String, String)>,
    patterns: Vec<Pattern>,
    rows: Vec<Row>,
    /// Columns that hold a value, whatever it looks like.
    terms: BTreeMap<String, Value>,
    /// Properties that are drawn as relationships because their values are compared.
    compared: BTreeSet<String>,
    skipped: BTreeSet<String>,
    /// The columns the question asks for, or nothing for all.
    selected: Option<BTreeSet<String>>,
    equal: Vec<Equal>,
    undeclared: BTreeSet<Vec<String>>,
}

/// One side of a comparison: what the entity can be, and the property compared.
struct Side<'s> {
    classes: BTreeSet<String>,
    property: &'s str,
}

impl<'a> Reader<'a> {
    fn new(index: &'a OntologyIndex<'a>, catalog: &'a Catalog) -> Self {
        let edges = &index.ontology.sub_class_edges;
        Reader {
            index,
            catalog,
            rounded: Rounded::NONE,
            sub_classes: edges.iter().map(|e| (e.sub_class.clone(), e.super_class.clone())).collect(),
            patterns: Vec::new(),
            rows: Vec::new(),
            terms: BTreeMap::new(),
            compared: BTreeSet::new(),
            skipped: BTreeSet::new(),
            selected: None,
            equal: Vec::new(),
            undeclared: BTreeSet::new(),
        }
    }

    fn rule(&self, class: &str) -> KeyRule {
        key_rule(self.index, &self.sub_classes, class)
    }

    fn is_relationship(&self, pattern: &Pattern) -> bool {
        pattern.kind.as_deref() == Some("relationship")
    }

    /// Says of each pattern whether it is a class, a relationship or a value.
    fn sort(&mut self) {
        let subjects: BTreeSet<String> =
            self.patterns.iter().filter_map(|p| var(&p.subject).map(str::to_string)).collect();
        for pattern in &mut self.patterns {
            let Some(property) = iri(&pattern.predicate) else { continue };
            let declared = self.index.ontology.properties.iter().find(|p| p.iri == property);
            let linked = self.catalog.links.iter().any(|link| link.iri == property);
            let relationship = match declared.and_then(|p| p.kind.as_deref()) {
                Some("object") => true,
                Some("datatype") => linked,
                _ => {
                    linked
                        || matches!(pattern.object, Term::Iri(_))
                        || var(&pattern.object).is_some_and(|name| subjects.contains(name))
                }
            };
            let kind = match property {
                RDF_TYPE => "type",
                _ if property.starts_with(FUNCTIONS) => "property",
                _ if relationship => "relationship",
                _ => "property",
            };
            pattern.kind = Some(kind.to_string());
            if let (true, Some(name)) = (property.starts_with(FUNCTIONS), var(&pattern.object)) {
                self.terms.insert(name.to_string(), Value::Null);
            }
        }
    }

    /// A declared link names the classes of its ends, which the question need not say and the ontology
    /// may not know.
    fn type_ends(&mut self) {
        let mut found = Vec::new();
        for pattern in self.patterns.iter().filter(|p| self.is_relationship(p)) {
            let links = || self.catalog.links.iter().filter(|link| iri(&pattern.predicate) == Some(&link.iri));
            let from: BTreeSet<&String> = links().map(|link| &link.from).collect();
            let to: BTreeSet<&String> = links().map(|link| &link.to).collect();
            for (end, classes) in [(&pattern.subject, from), (&pattern.object, to)] {
                let (Some(entity), [class]) = (var(end), &classes.into_iter().collect::<Vec<_>>()[..]) else {
                    continue;
                };
                let class = self.name(class);
                let stated = |p: &Pattern| p.kind.as_deref() == Some("type") && p.subject == *end;
                if self.index.class(&class).is_none() || self.patterns.iter().any(stated) || self.is_a(entity, &class) {
                    continue;
                }
                found.push(Pattern {
                    subject: end.clone(),
                    predicate: Term::Iri(RDF_TYPE.to_string()),
                    object: Term::Iri(class),
                    kind: Some("type".to_string()),
                    when: pattern.when.clone(),
                    carries: Vec::new(),
                    readable: None,
                    answer: None,
                });
            }
        }
        self.patterns.extend(found);
    }

    /// The classes that the question gives an entity, or else those that its properties imply.
    fn classes(&self, entity: &str) -> BTreeSet<String> {
        let is = |term: &Term| var(term) == Some(entity);
        let stated: BTreeSet<String> = self
            .patterns
            .iter()
            .filter(|p| p.kind.as_deref() == Some("type") && is(&p.subject))
            .filter_map(|p| iri(&p.object).map(str::to_string))
            .collect();
        if !stated.is_empty() {
            return stated;
        }
        let mut implied = BTreeSet::new();
        for pattern in &self.patterns {
            let Some(property) = iri(&pattern.predicate) else { continue };
            let Some(property) = self.index.ontology.properties.iter().find(|p| p.iri == property) else { continue };
            let ends = [
                (is(&pattern.subject), &property.domain),
                (is(&pattern.object) && self.is_relationship(pattern), &property.range),
            ];
            for (_, classes) in ends.into_iter().filter(|(here, _)| *here) {
                if let [only] = &classes[..] {
                    implied.extend(self.index.class(only).map(|class| class.iri.clone()));
                }
            }
        }
        implied
    }

    /// Every variable that stands for an entity.
    fn entities(&self) -> BTreeSet<String> {
        let ends = self.patterns.iter().flat_map(|p| {
            let object = Some(&p.object).filter(|_| self.is_relationship(p));
            [Some(&p.subject), object]
        });
        ends.flatten().filter_map(|term| var(term).map(str::to_string)).collect()
    }

    /// Whether the question asks for this property of an entity, or fixes it.
    fn selects(&self, entity: &str, property: &str) -> bool {
        self.columns(entity, property).any(|(column, _)| {
            column.starts_with("= ")
                || !column.contains(' ') && self.selected.as_ref().is_none_or(|all| all.contains(column))
        })
    }

    /// The selected column that has a property of an entity in every row that has the entity: not one of
    /// an OPTIONAL, if the entity is also spoken of outside it.
    fn always(&self, entity: &str, property: &str) -> Option<String> {
        let about = self.patterns.iter().filter(|p| var(&p.subject) == Some(entity) || var(&p.object) == Some(entity));
        let own = about.map(|p| &p.when).min_by_key(|when| when.len())?;
        self.columns(entity, property)
            .filter(|(_, when)| when.iter().all(|group| own.contains(group)))
            .map(|(column, _)| column.to_string())
            .next()
    }

    /// The class of an entity, whether it has a declared key, and the keys still to select. Of several
    /// classes, the one whose keys the question has.
    fn asked(&self, entity: &str) -> Option<(String, bool, Vec<String>)> {
        let of = |class: String| {
            let keys = self.rule(&class).keys;
            let keyed = !keys.is_empty();
            (class, keyed, keys.into_iter().filter(|key| !self.selects(entity, key)).collect::<Vec<_>>())
        };
        self.classes(entity).into_iter().map(of).min_by_key(|(_, keyed, keys)| (!keyed, keys.len()))
    }

    /// The columns that hold a property of an entity, and when.
    fn columns<'s>(&'s self, entity: &'s str, property: &'s str) -> impl Iterator<Item = (&'s str, &'s Vec<Group>)> {
        self.patterns
            .iter()
            .filter(move |p| var(&p.subject) == Some(entity) && iri(&p.predicate) == Some(property))
            .filter_map(|p| Some((var(&p.object)?, &p.when)))
    }

    /// The rows that say which entity this is by its IRI, and not what its key is.
    fn without_key(&self, entity: &str, key: &str) -> Vec<&Row> {
        let has_key = |row: &Row| {
            let mut held = Held::default();
            self.columns(entity, key).any(|(c, when)| held.all(when, row) && bound(row, c).is_some())
        };
        self.rows.iter().filter(|row| bound(row, entity).is_some() && !has_key(row)).collect()
    }

    /// Names the entities whose column is missing or empty by their key, where the row has it.
    fn identify(&mut self) -> Vec<Unbound> {
        let mut unbound = Vec::new();
        for entity in self.entities() {
            let rules: Vec<(String, KeyRule)> =
                self.classes(&entity).into_iter().map(|class| (class.clone(), self.rule(&class))).collect();
            let keys = |rule: &KeyRule| -> Option<Vec<Vec<Column>>> {
                let columns = |key: &String| {
                    self.columns(&entity, key)
                        .map(|(column, when)| (column.to_string(), when.clone()))
                        .collect::<Vec<_>>()
                };
                let columns: Vec<_> = rule.keys.iter().map(columns).collect();
                (!columns.is_empty() && columns.iter().all(|c| !c.is_empty())).then_some(columns)
            };
            let known: Vec<(&KeyRule, _)> =
                rules.iter().filter_map(|(_, rule)| keys(rule).map(|columns| (rule, columns))).collect();
            // The rows that are about it: those of an OPTIONAL that matched nothing are not.
            let about: Vec<&Pattern> = self
                .patterns
                .iter()
                .filter(|p| {
                    var(&p.subject) == Some(&entity) || (self.is_relationship(p) && var(&p.object) == Some(&entity))
                })
                .collect();
            let mut found = false;
            let mut missing = 0;
            for row in &mut self.rows {
                if bound(row, &entity).is_some() {
                    found = true;
                    continue;
                }
                let mut held = Held::default();
                let name = known.iter().find_map(|(rule, columns)| {
                    let values = columns.iter().map(|columns| {
                        let mut held = columns.iter().filter(|(_, when)| held.all(when, row));
                        held.find_map(|(name, _)| self.rounded.key_text(bound(row, name)?))
                    });
                    let values = values.collect::<Option<Vec<String>>>()?;
                    // Not an id, and nothing that looks like one: it only tells entities apart.
                    Some(json!([rule.root, rule.keys, values]).to_string())
                });
                if let Some(name) = name {
                    row.insert(entity.clone(), Value::String(name));
                    found = true;
                } else if about.iter().any(|p| held.all(&p.when, row)) {
                    missing += 1;
                }
            }
            let asked = self.asked(&entity);
            let complete = asked.as_ref().is_some_and(|(_, keyed, keys)| *keyed && keys.is_empty());
            // A blank node is nobody's to select, and an empty answer lacks nothing.
            if (missing > 0 || !(found || complete)) && !self.rows.is_empty() && !entity.contains(' ') {
                let (class, keys) = asked.map_or((None, Vec::new()), |(class, _, keys)| (Some(class), keys));
                unbound.push(Unbound { variable: entity, class, keys, rows: missing });
            }
        }
        unbound
    }

    /// Whether the rows for which this holds all have the same value in a column.
    fn is_constant(&self, column: &str, when: &[Group]) -> bool {
        let values =
            self.rows.iter().filter(|row| holds(when, row)).map(|row| bound(row, column).map(Value::to_string));
        let values: BTreeSet<Option<String>> = values.collect();
        values.len() == 1 && !values.contains(&None)
    }

    /// `?b :shortestPath [ :from ?a ; :distance ?d ; :parent ?p ]`: an edge into `b`, from the entity
    /// before it if the answer says which, and otherwise from the start. It carries the distance,
    /// which is also the entity's own if there is only one start.
    ///
    /// The answer gives the entity before, and a start that the question fixes, by their key. They are
    /// drawn only if the others are known by theirs: one entity would be two nodes otherwise.
    fn paths(&mut self) -> Vec<Unbound> {
        let mut wanted = Vec::new();
        let [path, from, distance, parent] = ["shortestPath", "from", "distance", "parent"].map(computed);
        let is = |p: &Pattern, property: &str| iri(&p.predicate) == Some(property);
        let (found, rest): (Vec<Pattern>, Vec<Pattern>) = std::mem::take(&mut self.patterns)
            .into_iter()
            .partition(|p| [&path, &from, &distance, &parent].into_iter().any(|property| is(p, property)));
        self.patterns = rest;
        for (number, step) in found.iter().filter(|p| is(p, &path)).enumerate() {
            let said = |property: &str| {
                found.iter().find(|p| p.subject == step.object && is(p, property)).map(|p| p.object.clone())
            };
            let class = var(&step.subject).and_then(|b| self.classes(b).into_iter().next());
            let key = class.as_ref().map(|class| self.rule(class).keys);
            let lacking = |reader: &Self, end: &Term| match (var(end), key.as_deref()) {
                (Some(entity), Some([key])) => reader.without_key(entity, key).len(),
                _ => 0,
            };
            let end_lacks = lacking(self, &step.subject);
            let end_known = end_lacks == 0 || end_lacks < self.rows.len();
            // An entity of the same class, of which the answer gives only the key.
            let by_key = |reader: &mut Self, what: &str, value: Term| {
                let (Some(class), Some([key]), true) = (&class, key.as_deref(), end_known) else { return None };
                let entity = Term::Var(format!("{what} {number}"));
                let when = vec![Group::from([var(&value)?.to_string()])];
                let pattern = |predicate: &str, object: Term, kind: &str| Pattern {
                    subject: entity.clone(),
                    predicate: Term::Iri(predicate.to_string()),
                    object,
                    kind: Some(kind.to_string()),
                    when: when.clone(),
                    carries: Vec::new(),
                    readable: None,
                    answer: None,
                };
                reader.patterns.push(pattern(RDF_TYPE, Term::Iri(class.clone()), "type"));
                reader.patterns.push(pattern(key, value, "property"));
                Some(entity)
            };
            let distances = said(&distance);
            let from_key = said(&from).is_some_and(|start| var(&start).is_some_and(|name| name.starts_with("= ")));
            let start = said(&from).and_then(|start| match var(&start) {
                Some(name) if self.entities().contains(name) => Some(start),
                Some(name) if name.starts_with("= ") => by_key(self, "start", start),
                _ => None,
            });
            let before = said(&parent)
                .filter(|p| var(p).is_some_and(|name| self.rows.iter().any(|row| bound(row, name).is_some())));
            if let (true, Some(b), Some([key])) = (from_key || before.is_some(), var(&step.subject), key.as_deref()) {
                if end_lacks > 0 {
                    let keys = Some(key.clone()).filter(|key| !self.selects(b, key)).into_iter().collect();
                    wanted.push(Unbound { variable: b.to_string(), class: class.clone(), keys, rows: end_lacks });
                }
            }
            let start_lacks = !from_key && start.as_ref().is_some_and(|start| lacking(self, start) > 0);
            let before = match before {
                Some(_) if start_lacks => {
                    self.skipped.insert(parent.clone());
                    None
                }
                before => before.and_then(|p| by_key(self, "before", p)),
            };
            let one_start = from_key
                || start.as_ref().and_then(var).is_some_and(|name| {
                    self.identify();
                    self.is_constant(name, &step.when)
                });
            if let (true, Some(distances)) = (one_start, &distances) {
                self.terms.extend(var(distances).map(|name| (name.to_string(), Value::Null)));
                self.patterns.push(Pattern {
                    subject: step.subject.clone(),
                    predicate: Term::Iri(distance.clone()),
                    object: distances.clone(),
                    kind: Some("property".to_string()),
                    when: step.when.clone(),
                    carries: Vec::new(),
                    readable: None,
                    answer: None,
                });
            }
            // Paths from several starts can share this edge, each at another distance.
            let shared = before.is_some() && !one_start;
            if shared && distances.is_some() {
                self.skipped.insert(distance.clone());
            }
            let named_by_key = before.is_some() || from_key;
            let Some(source) = before.or(start) else {
                self.skipped.insert(path.clone());
                continue;
            };
            let carries = distances.as_ref().and_then(var).filter(|_| !shared);
            let carries = carries.map(|name| (distance.clone(), name.to_string()));
            let readable = match (named_by_key && end_lacks > 0, var(&step.subject), key.as_deref()) {
                (true, Some(b), Some([key])) => {
                    Some(self.columns(b, key).map(|(column, _)| column.to_string()).collect())
                }
                _ => None,
            };
            self.patterns.push(Pattern {
                subject: source,
                predicate: Term::Iri(path.clone()),
                object: step.subject.clone(),
                kind: Some("relationship".to_string()),
                when: step.when.clone(),
                carries: carries.into_iter().collect(),
                readable,
                answer: None,
            });
        }
        wanted
    }

    fn name(&self, name: &str) -> String {
        format!("{}{name}", self.catalog.concept_base)
    }

    fn is_a(&self, entity: &str, class: &str) -> bool {
        self.classes(entity).iter().any(|own| self.index.is_subclass_of(own, class))
    }

    /// Whether a source that holds such an entity declares the property as one to join on.
    fn is_join_key(&self, side: &Side) -> bool {
        self.catalog.sources.iter().any(|source| {
            source.join_keys.iter().any(|key| self.name(key) == side.property)
                && source
                    .concepts
                    .iter()
                    .any(|concept| side.classes.iter().any(|class| self.index.is_subclass_of(class, &concept.iri)))
        })
    }

    fn identifies(&self, side: &Side) -> bool {
        side.classes.iter().any(|class| self.rule(class).keys == [side.property])
    }

    fn root(&self, side: &Side) -> Option<String> {
        side.classes.iter().map(|class| self.rule(class).root).min()
    }

    fn links<'s>(&'s self, from: &'s Side, to: &'s Side) -> impl Iterator<Item = &'s Link> {
        let is_a =
            |side: &Side, class: &str| side.classes.iter().any(|own| self.index.is_subclass_of(own, &self.name(class)));
        self.catalog.links.iter().filter(move |link| {
            self.name(&link.from_property) == from.property
                && self.name(&link.to_property) == to.property
                && is_a(from, &link.from)
                && is_a(to, &link.to)
        })
    }

    /// Whether a declared join key makes one side refer to the other, where no link says what they are
    /// to each other. If the value identifies both, each is the other's: one edge, always the same way.
    fn refers(&self, from: &Side, to: &Side) -> bool {
        self.links(from, to).chain(self.links(to, from)).next().is_none()
            && self.identifies(to)
            && (!self.identifies(from) || self.root(from) < self.root(to))
            && self.is_join_key(from)
            && self.is_join_key(to)
    }

    /// Each variable that a condition makes the same as others, with those and when.
    fn equals(&self) -> Equals<'_> {
        let mut equals = Equals::new();
        for equal in &self.equal {
            for (name, other) in [(&equal.left, &equal.right), (&equal.right, &equal.left)] {
                equals.entry(name).or_default().push((other, &equal.when));
            }
        }
        equals
    }

    /// The variables that conditions make the same as this one, each with the least that must hold for
    /// it.
    fn same_as<'s>(equals: &Equals<'s>, name: &'s str) -> Same<'s> {
        let mut same = Same { steps: vec![(0, &[])], last: BTreeMap::from([(name, 0)]) };
        let mut open = BTreeSet::from([(0, name)]);
        let mut done = BTreeSet::new();
        while let Some((length, name)) = open.pop_first() {
            done.insert(name);
            let before = same.last[name];
            for (other, also) in equals.get(name).into_iter().flatten().filter(|(other, _)| !done.contains(other)) {
                let step = same.steps.len();
                same.steps.push((before, also));
                let length = length + also.len();
                if let Some(&known) = same.last.get(other) {
                    let least = same.when(known);
                    // Of two that are as long, the first by what they say.
                    if (least.len(), &least) <= (length, &same.when(step)) {
                        same.steps.pop();
                        continue;
                    }
                    open.remove(&(least.len(), *other));
                }
                same.last.insert(other, step);
                open.insert((length, *other));
            }
        }
        same
    }

    /// Two entities with the same value in the same row are related if the catalog declares it: by
    /// a link, or by a join key that identifies one of them. Two that only share the key of a third,
    /// as two documents of one account do, are not.
    fn joins(&mut self) {
        let equals = self.equals();
        let firsts = firsts(&equals);
        let mut ends: BTreeMap<&str, Vec<End>> = BTreeMap::new();
        for pattern in self.patterns.iter().filter(|p| p.kind.as_deref() == Some("property")) {
            let (Some(entity), Some(property), Some(value)) =
                (var(&pattern.subject), iri(&pattern.predicate), var(&pattern.object))
            else {
                continue;
            };
            // A computed number makes no relationship.
            if !property.starts_with(FUNCTIONS) {
                let first = firsts.get(value).copied().unwrap_or(value);
                ends.entry(first).or_default().push(End {
                    entity,
                    side: Side { classes: self.classes(entity), property },
                    value,
                    when: &pattern.when,
                });
            }
        }
        let mut found = Vec::new();
        let mut compared = BTreeSet::new();
        let mut undeclared = BTreeSet::new();
        for ends in ends.values() {
            let mut related = BTreeSet::new();
            for from in ends {
                // What must hold can be long, so it is worked out where it is asked for and not kept.
                let same = OnceCell::new();
                for to in ends.iter().filter(|to| to.entity != from.entity) {
                    let mut relate = |property: &str| {
                        let both = [from.entity, to.entity].map(|entity| Group::from([entity.to_string()]));
                        let same = same.get_or_init(|| Self::same_as(&equals, from.value));
                        let same = same.last.get(to.value).map(|last| same.when(*last)).unwrap_or_default();
                        let when = from.when.iter().chain(to.when).chain(same).cloned().chain(both);
                        found.push(Pattern {
                            subject: Term::Var(from.entity.to_string()),
                            predicate: Term::Iri(property.to_string()),
                            object: Term::Var(to.entity.to_string()),
                            kind: Some("relationship".to_string()),
                            when: distinct(when),
                            carries: Vec::new(),
                            readable: None,
                            answer: None,
                        });
                        related.extend([from.entity, to.entity]);
                    };
                    for link in self.links(&from.side, &to.side) {
                        relate(&link.iri);
                    }
                    if self.refers(&from.side, &to.side) {
                        relate(from.side.property);
                        compared.insert(from.side.property.to_string());
                    }
                    // The same key of the same kind of thing: two names for one entity.
                    let same_kind = || self.root(&from.side) == self.root(&to.side);
                    if self.identifies(&from.side) && self.identifies(&to.side) && same_kind() {
                        related.extend([from.entity, to.entity]);
                    }
                }
            }
            let apart: Vec<&End> = ends.iter().filter(|end| !related.contains(end.entity)).collect();
            let entities: BTreeSet<&str> = ends.iter().map(|end| end.entity).collect();
            // Two accounts in "EU" say nothing, unless it is a key that the question fixes.
            let matters =
                |end: &End| !end.value.starts_with("= ") || self.is_join_key(&end.side) || self.identifies(&end.side);
            if entities.len() > 1 && !apart.is_empty() && ends.iter().any(matters) {
                let properties: BTreeSet<&str> = ends.iter().map(|end| end.side.property).collect();
                undeclared.insert(properties.into_iter().map(str::to_string).collect::<Vec<_>>());
            }
        }
        self.patterns.extend(found);
        self.compared.extend(compared);
        self.undeclared.extend(undeclared);
    }
}

/// The parts of a citation that a detail panel shows, or only that it is withheld.
fn citation(given: &Value) -> Option<Value> {
    let given = given.as_object()?;
    let source = given.get("source_id").and_then(Value::as_str);
    if source == Some(WITHHELD) || is_withheld(given) {
        return Some(json!({ "withheld": true }));
    }
    source?;
    let kind = given.get("kind").and_then(Value::as_str);
    let names = [
        ("source_id", "sourceId"),
        ("kind", "kind"),
        ("sparql", "sparql"),
        ("native_query", "nativeQuery"),
        ("source_objects", "sourceObjects"),
        ("as_of", "asOf"),
        ("row_count", "rowCount"),
        ("copy_of", "copyOf"),
    ];
    let mut out: Map<String, Value> = names
        .into_iter()
        .filter_map(|(theirs, ours)| Some((ours.to_string(), given.get(theirs).filter(|v| !v.is_null())?.clone())))
        .collect();
    let language = match kind {
        Some("arango" | "arangodb") => Some("AQL"),
        Some("postgresql" | "snowflake" | "clickhouse") => Some("SQL"),
        _ => None,
    };
    if let (Some(language), true) = (language, out.contains_key("nativeQuery")) {
        out.insert("nativeLanguage".to_string(), json!(language));
    }
    Some(Value::Object(out))
}

/// The names of the sources that are withheld and that no citation gives openly. The rest of an answer
/// can still give them.
fn hidden(envelopes: &[Envelope]) -> BTreeSet<&str> {
    let mut withheld: BTreeSet<&str> = envelopes.iter().flat_map(|e| &e.withheld_sources).map(String::as_str).collect();
    let mut open = BTreeSet::new();
    for citation in envelopes.iter().flat_map(|e| &e.citations).filter_map(Value::as_object) {
        if let Some(name) = citation.get("source_id").and_then(Value::as_str) {
            if is_withheld(citation) { &mut withheld } else { &mut open }.insert(name);
        }
    }
    &withheld - &open
}

fn refusal(envelope: &Envelope) -> Value {
    let all = [
        &envelope.authorization_refusal,
        &envelope.admission_refusal,
        &envelope.resolution_refusal,
        &envelope.assembly_refusal,
        &envelope.concept_refusal,
    ];
    let reason = all.into_iter().flatten().next();
    let text = |own: Option<&String>, other: &Option<String>, default: &str| {
        own.or(other.as_ref()).filter(|text| !text.is_empty()).map_or(default, String::as_str).to_string()
    };
    json!({
        "code": text(reason.and_then(|r| r.code.as_ref()), &envelope.refusal_class, "REFUSED"),
        "message": text(envelope.refusal_reason.as_ref(), &reason.and_then(|r| r.message.clone()), "The question was refused."),
    })
}

/// What the sources did, as the view's `meta` says it.
fn describe_sources(envelopes: &[Envelope], hidden: &BTreeSet<&str>, meta: &mut Value) {
    let refused = |e: &Envelope| e.status == Status::Refused;
    let part = |e: &Envelope| e.status == Status::Partial || !e.failed_sources.is_empty();
    if envelopes.iter().any(part) || (envelopes.iter().any(refused) && !envelopes.iter().all(refused)) {
        meta["partial"] = json!(true);
    }
    let failed: BTreeSet<&str> = envelopes
        .iter()
        .flat_map(|e| &e.failed_sources)
        .map(String::as_str)
        .filter(|name| *name != WITHHELD && !hidden.contains(name))
        .collect();
    if !failed.is_empty() {
        meta["failedSources"] = json!(failed);
    }
    // They have no names, so of several answers the one that lacks the most counts.
    let withheld = envelopes.iter().map(|e| e.withheld_sources.len()).max().unwrap_or_default();
    if withheld > 0 {
        meta["withheldSources"] = json!(withheld);
    }
    let mut stale: BTreeMap<&str, Option<&String>> = BTreeMap::new();
    for step in envelopes.iter().flat_map(|e| &e.retrieval_path).filter(|step| step.stale == Some(true)) {
        // Of several reads of one source, the oldest. The times are in one format, so text order is time order.
        let source = Some(step.source_id.as_str()).filter(|name| !hidden.contains(name)).unwrap_or(WITHHELD);
        let oldest = stale.entry(source).or_insert(step.as_of.as_ref());
        *oldest = (*oldest).into_iter().chain(&step.as_of).min();
    }
    if !stale.is_empty() {
        let entry = |(source, as_of): (&&str, &Option<&String>)| match as_of {
            Some(as_of) => json!({ "source": source, "asOf": as_of }),
            None => json!({ "source": source }),
        };
        meta["staleSources"] = stale.iter().map(entry).collect();
    }
}

/// The class IRIs of a drawn node.
fn classes_of(node: &Value) -> Vec<&str> {
    let several = node.get("classes").and_then(Value::as_array).into_iter().flatten();
    node.get("class").into_iter().chain(several).filter_map(Value::as_str).collect()
}

/// The one source of the answer that holds a node's class. Several, or none that the reader may
/// know of, name none. With a source withheld, any other in the catalog may be the one.
fn source_of<'c>(
    index: &OntologyIndex,
    catalog: &'c Catalog,
    cited: &BTreeSet<&str>,
    withheld: bool,
    classes: &[&str],
) -> Option<&'c str> {
    let holds = |source: &&Source| {
        let concept = |c: &Concept| classes.iter().any(|class| index.is_subclass_of(class, &c.iri));
        (withheld || cited.contains(source.source_id.as_str())) && source.concepts.iter().any(concept)
    };
    let mut all = catalog.sources.iter().filter(holds);
    let first = all.next()?;
    (all.next().is_none() && cited.contains(first.source_id.as_str())).then_some(first.source_id.as_str())
}

/// A [`Projection`] with what each source did, and a report with what only a fabric leaves out.
#[derive(Debug, Serialize)]
pub struct Answer {
    nodes: Vec<Value>,
    edges: Vec<Value>,
    meta: Value,
    /// One per source and query. The `provenance.cites` of a node or edge are the places here of its own:
    /// what its source ran for the answers that it is in.
    citations: Vec<Value>,
    report: Value,
}

/// The variables whose values the selected columns tell: `(?k AS ?id)` tells `?k`.
fn told(query: &sparql::Query) -> Option<BTreeSet<String>> {
    let mut selected = query.selected.clone()?;
    let tells = |equal: &&Equal| {
        equal.when.iter().all(|group| [&equal.left, &equal.right].iter().all(|name| group.contains(name)))
    };
    let telling: Vec<&Equal> = query.equal.iter().filter(tells).collect();
    for _ in 0..telling.len() {
        let before = selected.len();
        for equal in &telling {
            if selected.contains(&equal.left) || selected.contains(&equal.right) {
                selected.extend([equal.left.clone(), equal.right.clone()]);
            }
        }
        if selected.len() == before {
            break;
        }
    }
    Some(selected)
}

fn patterns(triples: Vec<sparql::Triple>, constants: &mut BTreeMap<String, Value>) -> Vec<Pattern> {
    let pattern = |triple: sparql::Triple| Pattern {
        subject: term(triple.subject, constants),
        predicate: term(triple.predicate, constants),
        object: term(triple.object, constants),
        kind: None,
        when: triple.when,
        carries: Vec::new(),
        readable: None,
        answer: None,
    };
    triples.into_iter().map(pattern).collect()
}

/// What one answer says, ready to be drawn with others.
#[derive(Default)]
struct Part {
    patterns: Vec<Pattern>,
    rows: Vec<Row>,
    terms: BTreeMap<String, Value>,
    /// Relationships that the question itself names.
    stated: BTreeSet<String>,
    compared: BTreeSet<String>,
    skipped: BTreeSet<String>,
    undeclared: BTreeSet<Vec<String>>,
    masked: BTreeSet<String>,
    unbound: Vec<Unbound>,
    unreadable: Option<String>,
}

fn read(index: &OntologyIndex, catalog: &Catalog, envelope: &mut Envelope, rounded: &Rounded) -> Part {
    let mut rows = if envelope.status == Status::Refused { Vec::new() } else { std::mem::take(&mut envelope.bindings) };
    if rows.is_empty() {
        return Part::default();
    }
    let mut masked: BTreeSet<String> = BTreeSet::new();
    for row in &mut rows {
        for (column, value) in row.iter_mut().filter(|(_, value)| is_masked(value)) {
            // Its place stays, to say that there is a value.
            *value = project::withheld();
            if !masked.contains(column) {
                masked.insert(column.clone());
            }
        }
    }

    let mut unreadable = None;
    let mut query = match envelope.conceptual_sparql.as_deref() {
        None => {
            unreadable = Some("This answer does not say which query it is for.".to_string());
            sparql::Query::default()
        }
        Some(text) => sparql::read(text).unwrap_or_else(|what| {
            unreadable = Some(format!("This answer's query has {what}, which cannot be drawn."));
            sparql::Query::default()
        }),
    };
    for row in &mut rows {
        copy_equal(row, &query.equal, &masked);
    }
    query.selected = told(&query);
    // No row can tell whether an OPTIONAL holds if nothing that only it gives a value is selected.
    let shows = |name: &String| query.selected.as_ref().is_none_or(|all| all.contains(name));
    for triple in &query.triples {
        if let (true, Node::Iri(iri)) = (triple.when.iter().any(|group| !group.iter().any(shows)), &triple.predicate) {
            query.skipped.insert(iri.clone());
        }
    }
    let mut constants = BTreeMap::new();
    let patterns = patterns(query.triples, &mut constants);
    for row in &mut rows {
        row.extend(constants.iter().map(|(name, value)| (name.clone(), value.clone())));
    }
    let masked: BTreeSet<String> = masked
        .into_iter()
        .map(|column| {
            let of = patterns.iter().find(|p| var(&p.object) == Some(&column)).and_then(|p| iri(&p.predicate));
            of.map_or(column, str::to_string)
        })
        .collect();

    let mut reader = Reader {
        patterns,
        rows,
        terms: constants.into_keys().map(|name| (name, Value::Null)).collect(),
        skipped: query.skipped,
        selected: query.selected,
        equal: query.equal,
        rounded,
        ..Reader::new(index, catalog)
    };
    reader.sort();
    reader.type_ends();
    let stated = reader
        .patterns
        .iter()
        .filter(|p| reader.is_relationship(p))
        .filter_map(|p| iri(&p.predicate).map(str::to_string))
        .collect();
    let mut unbound = reader.paths();
    reader.joins();
    unbound.extend(reader.identify());
    let Reader { patterns, rows, terms, compared, skipped, undeclared, .. } = reader;
    Part { patterns, rows, terms, stated, compared, skipped, undeclared, masked, unbound, unreadable }
}

impl Part {
    /// Gives its columns names of its own: `?a` of another question is another entity.
    fn rename(&mut self, number: usize) {
        let own = |name: &str| format!("{number} {name}");
        let of = |term: &mut Term| {
            if let Term::Var(name) = term {
                *name = own(name);
            }
        };
        // Patterns that share a group still do afterwards. Each stands beside its new self: none is
        // freed on the way, so no address stands for two.
        let mut groups: BTreeMap<*const String, (Group, Group)> = BTreeMap::new();
        for pattern in &mut self.patterns {
            of(&mut pattern.subject);
            of(&mut pattern.predicate);
            of(&mut pattern.object);
            for group in &mut pattern.when {
                let (_, renamed) = groups
                    .entry(group.as_ptr())
                    .or_insert_with(|| (group.clone(), group.iter().map(|name| own(name)).collect()));
                *group = renamed.clone();
            }
            for (_, name) in &mut pattern.carries {
                *name = own(name);
            }
        }
        self.terms = std::mem::take(&mut self.terms).into_iter().map(|(name, v)| (own(&name), v)).collect();
        for row in &mut self.rows {
            *row = std::mem::take(row).into_iter().map(|(name, value)| (own(&name), value)).collect();
        }
    }

    fn add(&mut self, other: Part) {
        self.patterns.extend(other.patterns);
        self.rows.extend(other.rows);
        self.terms.extend(other.terms);
        self.stated.extend(other.stated);
        self.compared.extend(other.compared);
        self.skipped.extend(other.skipped);
        self.undeclared.extend(other.undeclared);
        self.masked.extend(other.masked);
        self.unbound.extend(other.unbound);
        self.unreadable = self.unreadable.take().or(other.unreadable);
    }
}

pub fn project(input: EnvelopeIn, rounded: &Rounded) -> Answer {
    let EnvelopeIn { ontology, mut envelopes, catalog, tenant_id } = input;
    let index = OntologyIndex::new(&ontology);
    let several = envelopes.len() > 1;
    let mut all = Part::default();
    for (number, envelope) in envelopes.iter_mut().enumerate() {
        let mut part = read(&index, &catalog, envelope, rounded);
        if several {
            part.rename(number);
        }
        part.patterns.iter_mut().for_each(|pattern| pattern.answer = Some(number));
        all.add(part);
    }
    let Part { patterns, rows, terms, stated, compared, skipped, undeclared, masked, mut unbound, unreadable } = all;
    unbound.sort();

    let Projection { mut nodes, mut edges, mut meta, report, answers } = project::project(
        ProjectIn {
            ontology: ontology.clone(),
            result: project::RunResult {
                bindings: rows,
                truncated: false,
                terms,
                graph: Some(project::Shape { patterns, widened: None }),
            },
            rows: None,
            tenant_id,
            source_id: None,
        },
        rounded,
    );

    let refused = envelopes.iter().filter(|envelope| envelope.status == Status::Refused);
    if let (Some(first), true) = (refused.clone().next(), refused.count() == envelopes.len()) {
        meta["refusal"] = refusal(first);
    } else if let (Some(message), true) = (&unreadable, nodes.is_empty()) {
        meta["refusal"] = json!({ "code": "NO_GRAPH", "message": message });
    } else if meta.get("refusal").is_some() && !unbound.is_empty() {
        meta["refusal"]["message"] = json!("This answer's rows do not identify the entities behind them.");
    }
    let hidden = hidden(&envelopes);
    describe_sources(&envelopes, &hidden, &mut meta);
    let unread = unreadable.filter(|_| !nodes.is_empty());
    if unread.is_some() {
        meta["partial"] = json!(true);
    }

    let (answered, mut citations): (Vec<usize>, Vec<Value>) = envelopes
        .iter()
        .enumerate()
        .flat_map(|(number, e)| e.citations.iter().filter_map(citation).map(move |one| (number, one)))
        .unzip();
    let withheld = envelopes.iter().any(|e| !e.withheld_sources.is_empty())
        || citations.iter().any(|c| c.get("withheld").is_some());
    if withheld {
        // The withheld one may have no name here, so a name that no open citation gives may be its own.
        let open: BTreeSet<String> =
            citations.iter().filter_map(|c| Some(c.get("sourceId")?.as_str()?.to_string())).collect();
        for one in citations.iter_mut().filter_map(Value::as_object_mut) {
            if one.get("copyOf").is_some_and(|name| !name.as_str().is_some_and(|name| open.contains(name))) {
                one.remove("copyOf");
            }
        }
    }
    let cited: BTreeSet<&str> = citations.iter().filter_map(|c| c.get("sourceId")?.as_str()).collect();
    let mut ran: BTreeMap<(&str, usize), Vec<usize>> = BTreeMap::new();
    for (place, one) in citations.iter().enumerate() {
        if let Some(source) = one.get("sourceId").and_then(Value::as_str) {
            ran.entry((source, answered[place])).or_default().push(place);
        }
    }
    // What another source ran, or this one for an answer without the element, says nothing of it.
    let provenance = |id: &Value, source: &str| {
        let own = id.as_str().and_then(|id| answers.get(id)).into_iter().flatten();
        let places = |number: &usize| ran.get(&(source, *number)).into_iter().flatten().copied();
        let told = own.flat_map(|(number, said)| {
            // Of an answer from several queries nobody says which gave what, and a link between two
            // sources is in none. What the fabric computes is in no query either.
            // Also not if one of those cannot be read.
            let alone = !withheld && envelopes[*number].citations.len() == 1;
            let said = if alone { said.without(FUNCTIONS) } else { Said::default() };
            places(number).map(move |place| (place, said.clone()))
        });
        project::cited(source, told)
    };
    for node in &mut nodes {
        let source = source_of(&index, &catalog, &cited, withheld, &classes_of(node));
        if let Some(source) = source {
            node["provenance"] = provenance(&node["id"], source);
            if node.get("locator").is_some() {
                node["locator"]["sourceId"] = json!(source);
            }
        }
    }
    let path = computed("shortestPath");
    edges.retain(|edge| edge["property"] != json!(path) || edge["source"] != edge["target"]);
    let by_id: BTreeMap<&str, &Value> = nodes.iter().filter_map(|node| Some((node["id"].as_str()?, node))).collect();
    for edge in &mut edges {
        let ends = ["source", "target"].map(|end| edge[end].as_str().and_then(|id| by_id.get(id).copied()));
        let property = edge["property"].as_str().unwrap_or_default().to_string();
        // An end of no known class, or of a wider one, may still be what the link says.
        let may_be = |end: Option<&Value>, concept: &str| {
            let concept = format!("{}{concept}", catalog.concept_base);
            let classes = end.map(classes_of).unwrap_or_default();
            let known: Vec<&str> = classes.into_iter().filter(|class| index.class(class).is_some()).collect();
            let fits = |class: &&str| index.is_subclass_of(class, &concept) || index.is_subclass_of(&concept, class);
            known.is_empty() || known.iter().any(fits)
        };
        let linked = catalog
            .links
            .iter()
            .any(|link| link.iri == property && may_be(ends[0], &link.from) && may_be(ends[1], &link.to));
        if property == path {
            edge["label"] = json!("Shortest path");
        }
        // A relationship in the question whose ends are one source's is stored there, linked or not: the
        // fabric compares values only from one source to another.
        let sources = ends.map(|end| end.and_then(|node| node["provenance"]["source"].as_str()));
        let one_source = sources[0].filter(|_| sources[0] == sources[1]);
        let stored = stated.contains(&property) && one_source.is_some();
        if property == path || compared.contains(&property) || (linked && !stored) {
            edge["synthetic"] = json!(true);
        } else if let Some(source) = one_source {
            edge["provenance"] = provenance(&edge["id"], source);
        }
    }
    // The fabric made these links, by comparing values. They are in no query of a source.
    let made: BTreeSet<(&str, &str)> = edges
        .iter()
        .filter(|edge| edge["synthetic"] == json!(true))
        .flat_map(|edge| ["source", "target"].map(|end| (edge[end].as_str(), edge["property"].as_str())))
        .filter_map(|(end, property)| Some((end?, property?)))
        .collect();
    for node in &mut nodes {
        let id = node["id"].as_str().unwrap_or_default().to_string();
        if let Some(provenance) = node.get_mut("provenance") {
            project::forget_links(provenance, |property| made.contains(&(id.as_str(), property)));
        }
    }

    let mut report = json!(report);
    report["unbound"] = json!(unbound);
    report["undeclaredJoins"] = json!(undeclared);
    report["masked"] = json!(masked);
    report["skipped"] = json!(skipped);
    if let Some(message) = unread {
        report["unreadable"] = json!(message);
    }
    // Rows that are not there are not an error, but a reader wants to know why.
    let empty = envelopes.iter().find_map(|e| e.empty_reason.as_ref()?.message.as_ref()).filter(|_| nodes.is_empty());
    if let Some(message) = empty {
        report["emptyReason"] = json!(message);
    }
    Answer { nodes, edges, meta, citations, report }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidenIn {
    ontology: Ontology,
    #[serde(default, deserialize_with = "or_default")]
    catalog: Catalog,
    sparql: String,
    /// For a question that starts from nodes: their variables. Each of its rows then stays one, also
    /// where an entity has no value for its key.
    #[serde(default)]
    nodes: Option<Vec<String>>,
}

/// A question that asks for everything its graph needs.
#[derive(Debug, Serialize)]
pub struct Widened {
    sparql: String,
    /// The columns that were added.
    added: Vec<String>,
    /// Why nothing can be drawn of its answer, however it is asked.
    refusal: Option<Value>,
}

/// Adds the keys of the entities that a question is about to what it selects, and the entity itself
/// where no key is declared. A question whose rows are groups or counts stays as it is: with one more
/// column they would be others.
pub fn widen(input: WidenIn) -> Widened {
    let WidenIn { ontology, catalog, sparql: text, nodes } = input;
    let mut query = match sparql::read(&text) {
        Ok(query) => query,
        Err(what) => {
            let message = format!("This question has {what}, which cannot be drawn.");
            return Widened {
                sparql: text,
                added: Vec::new(),
                refusal: Some(json!({ "code": "NO_GRAPH", "message": message })),
            };
        }
    };
    if query.grouped {
        return Widened { sparql: text, added: Vec::new(), refusal: None };
    }
    let index = OntologyIndex::new(&ontology);
    let mut reader = Reader {
        patterns: patterns(query.triples.clone(), &mut BTreeMap::new()),
        selected: told(&query),
        ..Reader::new(&index, &catalog)
    };
    reader.sort();
    reader.type_ends();
    let mut columns: Vec<String> = Vec::new();
    let mut triples: Vec<(String, String)> = Vec::new();
    let mut taken: BTreeSet<String> = query.names().into_iter().map(str::to_string).collect();
    // What the question does not select can differ in rows that are the same without it.
    let counted = nodes.as_ref().filter(|_| query.counts_rows());
    let counts = |entity: &String| {
        counted.is_none_or(|nodes| nodes.contains(entity))
            || reader.selected.as_ref().is_none_or(|all| all.contains(entity))
    };
    for entity in reader.entities().into_iter().filter(|entity| !entity.contains(' ') && counts(entity)) {
        let (keyed, keys) =
            reader.asked(&entity).map_or((false, Vec::new()), |(class, keyed, _)| (keyed, reader.rule(&class).keys));
        if !keyed {
            if reader.selected.as_ref().is_some_and(|all| !all.contains(&entity)) {
                columns.push(entity);
            }
            continue;
        }
        for key in keys {
            if let Some(column) = reader.always(&entity, &key) {
                let told = reader.selected.as_ref().is_none_or(|all| all.contains(&column));
                if !told && !column.contains(' ') {
                    columns.push(column);
                }
                continue;
            }
            let safe: String =
                project::local_name(&key).chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
            let mut column = format!("{entity}_{safe}");
            while !taken.insert(column.clone()) {
                column.push('_');
            }
            triples.push((entity.clone(), format!("?{entity} <{key}> ?{column} . ")));
            columns.push(column);
        }
    }
    let mut seen = BTreeSet::new();
    columns.retain(|column| seen.insert(column.clone()));
    query.triples.clear();
    let how = if nodes.is_some() { More::SameRows } else { More::AllRows };
    Widened { sparql: query.with(&text, &columns, &triples, how), added: columns, refusal: None }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinksIn {
    ontology: Ontology,
    #[serde(default, deserialize_with = "or_default")]
    catalog: Catalog,
}

/// Two classes whose instances are related where two properties have the same value.
#[derive(Debug, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub struct Relation {
    property: String,
    from: String,
    from_property: String,
    to: String,
    to_property: String,
}

/// Every relationship that a catalog declares, by a link or by a join key: what [`project`] draws
/// where the values are equal, so that a host knows what to ask for.
pub fn relations(input: &LinksIn) -> Vec<Relation> {
    let index = OntologyIndex::new(&input.ontology);
    let reader = Reader::new(&index, &input.catalog);
    let mut found = BTreeSet::new();
    for link in &input.catalog.links {
        let [from, to] = [&link.from, &link.to].map(|name| reader.name(name));
        if index.class(&from).is_some() && index.class(&to).is_some() {
            found.insert(Relation {
                property: link.iri.clone(),
                from,
                from_property: reader.name(&link.from_property),
                to,
                to_property: reader.name(&link.to_property),
            });
        }
    }
    let keys: BTreeSet<String> =
        input.catalog.sources.iter().flat_map(|source| &source.join_keys).map(|key| reader.name(key)).collect();
    for key in &keys {
        let Some(property) = input.ontology.properties.iter().find(|p| &p.iri == key) else { continue };
        let sides: Vec<(&str, Side)> = input
            .ontology
            .classes
            .iter()
            .filter(|class| property.domain.iter().any(|domain| index.is_subclass_of(&class.iri, domain)))
            .map(|class| (class.iri.as_str(), Side { classes: BTreeSet::from([class.iri.clone()]), property: key }))
            .collect();
        for (from_class, from) in &sides {
            for (to_class, to) in sides.iter().filter(|(other, _)| other != from_class) {
                if reader.refers(from, to) {
                    found.insert(Relation {
                        property: key.clone(),
                        from: from_class.to_string(),
                        from_property: key.clone(),
                        to: to_class.to_string(),
                        to_property: key.clone(),
                    });
                }
            }
        }
    }
    found.into_iter().collect()
}
