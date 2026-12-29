//! What a rule of a display spec can test (`CGV-FR-12`), for an editor to offer.

use serde::Serialize;

use crate::menu::legal_properties;
use crate::ontology::{datatype, OntologyIndex, PropertyDef};

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TermKind {
    Number,
    Boolean,
    /// Dates too: the resolver has no order for them.
    Text,
    /// The ontology does not say, or allows numbers and other values.
    Any,
}

/// A property that a rule's condition can name, and how it can compare it.
#[derive(Debug, Serialize)]
pub struct Term<'a> {
    pub property: &'a str,
    pub label: &'a str,
    pub kind: TermKind,
    /// The condition has to say what a node without a value gets.
    pub nullable: bool,
    pub ops: &'static [&'static str],
}

fn kind_of(property: &PropertyDef) -> TermKind {
    match property.semantic_type.as_deref() {
        Some("number") => return TermKind::Number,
        Some("boolean") => return TermKind::Boolean,
        _ => {}
    }
    let mut kinds = property.range.iter().map(|range| match datatype(range) {
        "boolean" => TermKind::Boolean,
        "number" | "decimal" | "double" | "float" | "integer" | "int" | "long" | "nonNegativeInteger" | "short" => {
            TermKind::Number
        }
        "anySimpleType" | "rdfs:Literal" | "http://www.w3.org/2000/01/rdf-schema#Literal" => TermKind::Any,
        _ => TermKind::Text,
    });
    let Some(first) = kinds.next() else { return TermKind::Any };
    if kinds.all(|kind| kind == first) {
        first
    } else {
        TermKind::Any
    }
}

/// The properties that a rule for nodes of a class can test, or one for any node or edge, by IRI. No
/// ontology says which properties a relationship's edges have.
pub fn rule_terms<'a>(index: &OntologyIndex<'a>, class: Option<&str>) -> Vec<Term<'a>> {
    let properties = &index.ontology.properties;
    let mut places = match class {
        Some(class) => legal_properties(index, class),
        None => (0..properties.len()).collect(),
    };
    places.sort_by(|a, b| properties[*a].iri.cmp(&properties[*b].iri));
    places
        .into_iter()
        .map(|i| &properties[i])
        .filter(|property| property.kind.as_deref() == Some("datatype"))
        .map(|property| {
            let kind = kind_of(property);
            Term {
                property: &property.iri,
                label: property.label.as_deref().filter(|label| !label.is_empty()).unwrap_or(&property.iri),
                kind,
                nullable: property.nullable == Some(true),
                ops: match kind {
                    TermKind::Number | TermKind::Any => &["=", "!=", ">", ">=", "<", "<=", "in", "isNull", "notNull"],
                    TermKind::Boolean => &["=", "!=", "isNull", "notNull"],
                    TermKind::Text => &["=", "!=", "in", "isNull", "notNull"],
                },
            }
        })
        .collect()
}
