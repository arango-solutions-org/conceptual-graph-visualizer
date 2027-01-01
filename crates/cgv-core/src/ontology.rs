//! The ontology model and class precedence.
//!
//! Wherever the TypeScript orders class IRIs with `localeCompare`, this orders by code point,
//! the same rule as canonical graph order.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Number, Value};

/// The parts of the ontology model the core reads. Unknown fields are ignored.
#[derive(Debug, Clone, Deserialize)]
pub struct Ontology {
    #[serde(rename = "ref")]
    pub reference: OntologyRef,
    /// What the ontology calls itself.
    #[serde(default)]
    pub iri: Option<String>,
    #[serde(default)]
    pub classes: Vec<ClassDef>,
    #[serde(default, rename = "subClassEdges")]
    pub sub_class_edges: Vec<SubClassEdge>,
    #[serde(default)]
    pub properties: Vec<PropertyDef>,
    /// How the ontology says that its classes and relationships look, as it says it. `ontology_look` checks it.
    #[serde(default)]
    pub styles: Value,
}

#[derive(Debug, Clone, Deserialize)]
pub struct OntologyRef {
    pub ontology_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassDef {
    pub iri: String,
    #[serde(default, deserialize_with = "text_or_none")]
    pub label: Option<String>,
    #[serde(default)]
    pub confidence: Option<f64>,
    #[serde(default)]
    pub synthesized: Option<bool>,
    #[serde(default)]
    pub label_property: Option<String>,
    /// The properties that identify an instance (`owl:hasKey`).
    #[serde(default, deserialize_with = "none_as_empty")]
    pub key_fields: Vec<String>,
    /// How many instances there are, if somebody counted. Like the label, only shown.
    #[serde(default, deserialize_with = "number_or_none")]
    pub instance_count: Option<Number>,
    #[serde(default, deserialize_with = "number_or_none")]
    pub uncovered_fraction: Option<Number>,
}

/// A label only names things on screen: one that is not text must not stop a graph from opening.
fn text_or_none<'de, D: Deserializer<'de>>(from: D) -> Result<Option<String>, D::Error> {
    Ok(match Value::deserialize(from)? {
        Value::String(text) => Some(text),
        _ => None,
    })
}

fn number_or_none<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Number>, D::Error> {
    Ok(match Value::deserialize(from)? {
        Value::Number(number) => Some(number),
        _ => None,
    })
}

fn none_as_empty<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<String>, D::Error> {
    Ok(Option::deserialize(from)?.unwrap_or_default())
}

/// A mark that is there in any form counts, and one that is not a boolean must not stop a graph from opening.
fn set<'de, D: Deserializer<'de>>(from: D) -> Result<bool, D::Error> {
    Ok(!matches!(Value::deserialize(from)?, Value::Null | Value::Bool(false)))
}

fn one() -> f64 {
    1.0
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubClassEdge {
    pub sub_class: String,
    pub super_class: String,
    #[serde(default = "one")]
    pub confidence: f64,
    #[serde(default)]
    pub proposed: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PropertyDef {
    pub iri: String,
    #[serde(default, deserialize_with = "text_or_none")]
    pub label: Option<String>,
    /// `object` for a relationship, `datatype` for a value.
    #[serde(default, deserialize_with = "text_or_none")]
    pub kind: Option<String>,
    #[serde(default)]
    pub domain: Vec<String>,
    #[serde(default, deserialize_with = "none_as_empty")]
    pub range: Vec<String>,
    #[serde(default, rename = "inverseOf", deserialize_with = "text_or_none")]
    pub inverse_of: Option<String>,
    #[serde(default)]
    pub nullable: Option<bool>,
    /// What the values are, where that is known better than from the range: `number`, `boolean`.
    #[serde(default, rename = "semanticType", deserialize_with = "text_or_none")]
    pub semantic_type: Option<String>,
    /// A relationship that is not stored as an edge, which cannot be followed yet, and why.
    #[serde(default, rename = "unsupportedInMvp", deserialize_with = "set")]
    pub unsupported_in_mvp: bool,
    #[serde(default, rename = "unsupportedReason", deserialize_with = "text_or_none")]
    pub unsupported_reason: Option<String>,
}

/// The name of a datatype property's range: `decimal` for `xsd:decimal`, however that is written.
pub fn datatype(range: &str) -> &str {
    range.strip_prefix("http://www.w3.org/2001/XMLSchema#").or(range.strip_prefix("xsd:")).unwrap_or(range)
}

/// Whether a datatype by this name, as `datatype` gives it, is one of numbers.
pub(crate) fn is_number(name: &str) -> bool {
    matches!(
        name,
        "number"
            | "decimal"
            | "double"
            | "float"
            | "integer"
            | "long"
            | "int"
            | "short"
            | "byte"
            | "nonNegativeInteger"
            | "positiveInteger"
            | "nonPositiveInteger"
            | "negativeInteger"
            | "unsignedLong"
            | "unsignedInt"
            | "unsignedShort"
            | "unsignedByte"
    )
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClassResolution {
    /// The winning class, or `None` when no asserted class is in the ontology.
    pub primary_class: Option<String>,
    /// The winner and its ancestors, most specific first.
    pub chain: Vec<String>,
    /// True when a tie-break was needed between classes or parents that do not subsume each other.
    pub ambiguous: bool,
    /// Lowest confidence on the winning path; 1.0 when everything is asserted.
    pub min_confidence: f64,
    pub is_proposed: bool,
}

/// An ontology with its lookups built once.
pub struct OntologyIndex<'a> {
    pub ontology: &'a Ontology,
    classes: BTreeMap<&'a str, &'a ClassDef>,
    /// Parent edges per class, in the order the ontology lists them.
    parents: BTreeMap<&'a str, Vec<&'a SubClassEdge>>,
    depths: BTreeMap<&'a str, i64>,
}

impl<'a> OntologyIndex<'a> {
    pub fn new(ontology: &'a Ontology) -> Self {
        // A later duplicate of a class IRI replaces an earlier one, as in a JavaScript Map.
        let classes: BTreeMap<&str, &ClassDef> = ontology.classes.iter().map(|c| (c.iri.as_str(), c)).collect();
        let mut parents: BTreeMap<&str, Vec<&SubClassEdge>> = BTreeMap::new();
        for e in &ontology.sub_class_edges {
            parents.entry(e.sub_class.as_str()).or_default().push(e);
        }
        let mut index = Self { ontology, classes, parents, depths: BTreeMap::new() };
        index.depths = index.compute_depths();
        index
    }

    pub fn class(&self, iri: &str) -> Option<&'a ClassDef> {
        self.classes.get(iri).copied()
    }

    pub fn parent_edges(&self, iri: &str) -> &[&'a SubClassEdge] {
        self.parents.get(iri).map_or(&[], Vec::as_slice)
    }

    /// Longest path to a root; 0 for a root and for a class the ontology does not list.
    pub fn depth(&self, iri: &str) -> i64 {
        self.depths.get(iri).copied().unwrap_or(0)
    }

    /// A class reached again while still being visited, on a cycle, counts as depth 0 there. The
    /// walk keeps its own stack, so a long chain of classes cannot overflow the thread's.
    fn compute_depths(&self) -> BTreeMap<&'a str, i64> {
        let mut memo: BTreeMap<&'a str, i64> = BTreeMap::new();
        let mut visiting: BTreeSet<&'a str> = BTreeSet::new();
        // (class, its next parent edge to follow, its depth by the parents seen so far)
        let mut stack: Vec<(&'a str, usize, i64)> = Vec::new();
        for cls in &self.ontology.classes {
            if memo.contains_key(cls.iri.as_str()) {
                continue;
            }
            visiting.insert(cls.iri.as_str());
            stack.push((cls.iri.as_str(), 0, 0));
            while let Some(top) = stack.last_mut() {
                let (iri, next, best) = *top;
                if let Some(edge) = self.parents.get(iri).and_then(|edges| edges.get(next)) {
                    let parent = edge.super_class.as_str();
                    top.1 += 1;
                    if let Some(depth) = memo.get(parent) {
                        top.2 = best.max(depth + 1);
                    } else if visiting.insert(parent) {
                        stack.push((parent, 0, 0));
                    } else {
                        top.2 = best.max(1);
                    }
                } else {
                    stack.pop();
                    visiting.remove(iri);
                    memo.insert(iri, best);
                    if let Some(child) = stack.last_mut() {
                        child.2 = child.2.max(best + 1);
                    }
                }
            }
        }
        memo
    }

    /// True when `candidate` is `ancestor` or inherits from it.
    pub fn is_subclass_of(&self, candidate: &str, ancestor: &str) -> bool {
        if candidate == ancestor {
            return true;
        }
        let mut visited: BTreeSet<&str> = BTreeSet::new();
        let mut stack = vec![candidate];
        while let Some(cur) = stack.pop() {
            if !visited.insert(cur) {
                continue;
            }
            for edge in self.parent_edges(cur) {
                if edge.super_class == ancestor {
                    return true;
                }
                stack.push(edge.super_class.as_str());
            }
        }
        false
    }

    /// The classes that say the most of what an entity is: those that the ontology has, without any that is an
    /// ancestor of another. Of a circle of subclasses, the first.
    pub fn most_specific<'b>(&self, asserted: &[&'b str]) -> Vec<&'b str> {
        let known: Vec<&str> = asserted.iter().copied().filter(|iri| self.classes.contains_key(iri)).collect();
        let is_above = |c: &str| known.iter().any(|other| *other != c && self.is_subclass_of(other, c));
        let found: Vec<&str> = known.iter().copied().filter(|c| !is_above(c)).collect();
        if found.is_empty() {
            return known.into_iter().take(1).collect();
        }
        found
    }

    /// Picks the class an entity is styled as, and the ancestor chain its style inherits along.
    ///
    /// Tie-break: most specific (deepest), then highest confidence, then smallest IRI.
    pub fn resolve_effective_class(&self, asserted: &[&str]) -> ClassResolution {
        let mut candidates = self.most_specific(asserted);
        if candidates.is_empty() {
            return ClassResolution {
                primary_class: None,
                chain: Vec::new(),
                ambiguous: false,
                min_confidence: 1.0,
                is_proposed: false,
            };
        }

        let class_confidence = |iri: &str| self.class(iri).and_then(|c| c.confidence).unwrap_or(1.0);
        candidates.sort_by(|a, b| {
            self.depth(b)
                .cmp(&self.depth(a))
                .then_with(|| class_confidence(b).partial_cmp(&class_confidence(a)).unwrap_or(Ordering::Equal))
                .then_with(|| a.cmp(b))
        });

        let mut ambiguous = candidates.len() > 1;
        let primary = candidates[0];

        let mut chain: Vec<String> = Vec::new();
        let mut seen: BTreeSet<&str> = BTreeSet::new();
        let mut min_confidence = class_confidence(primary);
        let mut is_proposed = self.class(primary).and_then(|c| c.synthesized).unwrap_or(false);

        let mut queue: std::collections::VecDeque<&str> = std::collections::VecDeque::from([primary]);
        while let Some(cur) = queue.pop_front() {
            if !seen.insert(cur) {
                continue;
            }
            chain.push(cur.to_string());

            let edges = self.parent_edges(cur);
            if edges.len() > 1 {
                let maximal = edges
                    .iter()
                    .filter(|pe| {
                        !edges.iter().any(|other| {
                            other.super_class != pe.super_class
                                && self.is_subclass_of(&other.super_class, &pe.super_class)
                        })
                    })
                    .count();
                if maximal > 1 {
                    ambiguous = true;
                }
            }

            let mut ordered: Vec<&SubClassEdge> = edges.to_vec();
            ordered.sort_by(|a, b| {
                self.depth(&b.super_class)
                    .cmp(&self.depth(&a.super_class))
                    .then_with(|| b.confidence.partial_cmp(&a.confidence).unwrap_or(Ordering::Equal))
                    .then_with(|| a.super_class.cmp(&b.super_class))
            });
            for pe in ordered {
                if pe.confidence < min_confidence {
                    min_confidence = pe.confidence;
                }
                if pe.proposed == Some(true) || pe.confidence < 1.0 {
                    is_proposed = true;
                }
                if !seen.contains(pe.super_class.as_str()) {
                    queue.push_back(pe.super_class.as_str());
                }
            }
        }

        ClassResolution { primary_class: Some(primary.to_string()), chain, ambiguous, min_confidence, is_proposed }
    }
}
