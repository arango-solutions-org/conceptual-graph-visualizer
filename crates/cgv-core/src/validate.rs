//! DisplaySpec v1.0 validator: the published JSON Schema plus the semantic checks.
//!
//! One implementation of the rules that `packages/core/src/validate.ts` and
//! `services/backend/src/cgv_backend/validator.py` each implement separately today.
//! Where those two disagree, this takes the union: everything the schema rejects is rejected,
//! and every semantic check that either side has is applied.

use std::collections::BTreeSet;
use std::sync::OnceLock;

use serde::Serialize;
use serde_json::Value;

use crate::ontology::{Ontology, OntologyIndex};
use crate::schema::Schema;

/// The schema file the TypeScript package publishes, compiled into the binary.
pub const SPEC_SCHEMA_JSON: &str = include_str!("../../../packages/core/schema/spec-1.0.schema.json");

const PHYSICAL_KEYS: [&str; 10] = [
    "collection",
    "collections",
    "collectionName",
    "nodeConfigMap",
    "edgeConfigMap",
    "_id",
    "_key",
    "_rev",
    "_from",
    "_to",
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq, PartialOrd, Ord)]
pub struct Diagnostic {
    /// RFC 6901 JSON Pointer to the offending value.
    pub path: String,
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ValidationResult {
    pub valid: bool,
    pub errors: Vec<Diagnostic>,
    pub warnings: Vec<Diagnostic>,
}

fn spec_schema() -> &'static Schema {
    static SCHEMA: OnceLock<Schema> = OnceLock::new();
    SCHEMA.get_or_init(|| {
        let root: Value = serde_json::from_str(SPEC_SCHEMA_JSON).expect("embedded spec schema is valid JSON");
        Schema::compile(root).expect("embedded spec schema uses only supported keywords")
    })
}

fn escape_token(token: &str) -> String {
    token.replace('~', "~0").replace('/', "~1")
}

fn join(base: &str, token: &str) -> String {
    format!("{base}/{}", escape_token(token))
}

fn diag(path: String, code: &str, message: String, suggestion: Option<String>) -> Diagnostic {
    Diagnostic { path, code: code.to_string(), message, suggestion }
}

fn levenshtein(a: &[char], b: &[char]) -> usize {
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut prev = row[0];
        row[0] = i;
        for j in 1..=b.len() {
            let tmp = row[j];
            let cost = usize::from(a[i - 1] != b[j - 1]);
            row[j] = (row[j] + 1).min(row[j - 1] + 1).min(prev + cost);
            prev = tmp;
        }
    }
    row[b.len()]
}

/// Closest candidate by case-insensitive edit distance; first wins on a tie.
fn nearest<'a>(target: &str, candidates: &'a [String]) -> Option<&'a str> {
    let t: Vec<char> = target.to_lowercase().chars().collect();
    let mut best: Option<(&str, usize)> = None;
    for c in candidates {
        let cl: Vec<char> = c.to_lowercase().chars().collect();
        let d = levenshtein(&t, &cl);
        if best.is_none_or(|(_, bd)| d < bd) {
            best = Some((c, d));
        }
    }
    let limit = 4.max(target.chars().count() / 2);
    best.filter(|(_, d)| *d <= limit).map(|(c, _)| c)
}

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// True when `needle` (ASCII, lower case) occurs in `haystack` at a word boundary, ignoring case.
fn contains_word_start(haystack: &str, needle: &str) -> bool {
    let lower = haystack.to_ascii_lowercase();
    let mut from = 0;
    while let Some(pos) = lower[from..].find(needle) {
        let at = from + pos;
        let before = lower[..at].chars().next_back();
        if before.is_none_or(|c| !is_word_char(c)) {
            return true;
        }
        from = at + needle.len();
    }
    false
}

fn is_cross_scope(property: &str) -> bool {
    let lower = property.to_ascii_lowercase();
    lower.starts_with("source.") || lower.starts_with("target.")
}

fn scan(value: &Value, path: &str, errors: &mut Vec<Diagnostic>) {
    match value {
        Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                scan(item, &join(path, &i.to_string()), errors);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                let child = join(path, k);
                if PHYSICAL_KEYS.contains(&k.as_str()) {
                    errors.push(diag(
                        child.clone(),
                        "PHYSICAL_LEAKAGE",
                        format!("Physical storage key \"{k}\" is forbidden in conceptual display specs."),
                        Some("Bind to conceptual class IRIs, relationships, and conceptual properties instead.".into()),
                    ));
                }
                if let Value::String(s) = v {
                    if k == "$ref" {
                        if let Some(id) = s.strip_prefix("#/controls/") {
                            errors.push(diag(
                                child.clone(),
                                "NON_CANONICAL_CONTROL_REF",
                                format!("JSON Pointer control reference \"{s}\" is not allowed; use canonical {{ \"$control\": \"{id}\" }}."),
                                Some(format!("{{ \"$control\": \"{id}\" }}")),
                            ));
                        }
                    }
                    if k == "icon" {
                        if let Some(name) = s.strip_prefix("fa6-solid:") {
                            errors.push(diag(
                                child.clone(),
                                "INVALID_ICON_PREFIX",
                                "Icon names are written without the \"fa6-solid:\" prefix.".into(),
                                Some(format!("Use unprefixed icon name \"{name}\" or standard role name.")),
                            ));
                        }
                    }
                    if k == "where" {
                        if contains_word_start(s, "collection:") {
                            errors.push(diag(
                                child.clone(),
                                "FORBIDDEN_COLLECTION_OPERATOR",
                                "Expression uses non-portable \"collection:\" operator.".into(),
                                Some("Use \"class:<ConceptualClass>\" instead.".into()),
                            ));
                        }
                        if contains_word_start(s, "source.") || contains_word_start(s, "target.") {
                            errors.push(diag(
                                child.clone(),
                                "DEFERRED_CROSS_SCOPE_QUALIFIER",
                                "Cross-scope \"source.\" / \"target.\" qualifiers in select.where are not part of spec version 1.0.".into(),
                                Some("Scope predicates to properties on the bound element in spec version 1.0.".into()),
                            ));
                        }
                        if s.contains("==") {
                            errors.push(diag(
                                child.clone(),
                                "INVALID_OPERATOR",
                                "Expression uses \"==\"; equality operator is single \"=\".".into(),
                                Some(s.replace("==", "=")),
                            ));
                        }
                    }
                }
                scan(v, &child, errors);
            }
        }
        _ => {}
    }
}

/// `exclusiveMinimum` -> `EXCLUSIVE_MINIMUM`
fn screaming_snake(keyword: &str) -> String {
    let mut out = String::new();
    for c in keyword.chars() {
        if c.is_ascii_uppercase() && !out.is_empty() {
            out.push('_');
        }
        out.push(c.to_ascii_uppercase());
    }
    out
}

fn schema_errors(spec: &Value, errors: &mut Vec<Diagnostic>) {
    let taken: BTreeSet<String> = errors.iter().map(|e| e.path.clone()).collect();
    let found = spec_schema().errors(spec).into_iter().map(|e| {
        // Missing and unexpected properties are reported at the property, not its parent.
        let path = match &e.property {
            Some(name) => join(&e.path, name),
            None => e.path.clone(),
        };
        match e.keyword {
            "additionalProperties" => diag(path, "SCHEMA_ADDITIONAL_PROPERTY", e.message, None),
            "enum" if path.ends_with("/when/op") => {
                let suggestion = (spec.pointer(&path).and_then(Value::as_str) == Some("=="))
                    .then(|| "Did you mean \"=\"?".to_string());
                diag(path, "INVALID_OPERATOR", e.message, suggestion)
            }
            "const" if path == "/specVersion" => {
                diag(path, "INVALID_VERSION", e.message, Some("Set \"specVersion\": \"1.0\".".into()))
            }
            keyword => diag(path, &format!("SCHEMA_{}", screaming_snake(keyword)), e.message, None),
        }
    });
    // A specific finding at a path (e.g. PHYSICAL_LEAKAGE) replaces the generic schema one.
    errors.extend(found.filter(|d| !taken.contains(&d.path)));
}

fn semantic(spec: &Value, ontology: Option<&Ontology>, errors: &mut Vec<Diagnostic>, warnings: &mut Vec<Diagnostic>) {
    if spec.pointer("/ontologyRef/version").and_then(Value::as_str) == Some("working") {
        warnings.push(diag(
            "/ontologyRef/version".into(),
            "UNPINNED_WORKING_VERSION",
            "ontologyRef.version is \"working\"; pin an immutable release name for reproducible specs.".into(),
            None,
        ));
    }

    let class_iris: Vec<String> =
        ontology.map(|o| o.classes.iter().map(|c| c.iri.clone()).collect()).unwrap_or_default();
    let class_set: BTreeSet<&str> = class_iris.iter().map(String::as_str).collect();
    let prop_iris: Vec<String> =
        ontology.map(|o| o.properties.iter().map(|p| p.iri.clone()).collect()).unwrap_or_default();
    let index = ontology.map(OntologyIndex::new);

    if let Some(Value::Object(classes)) = spec.pointer("/styles/classes") {
        for (iri, style) in classes {
            let path = join("/styles/classes", iri);
            let lower = iri.to_ascii_lowercase();
            let is_iri = lower.starts_with("http:") || lower.starts_with("https:") || lower.starts_with("urn:");
            if iri.contains(':') && !is_iri {
                errors.push(diag(
                    path.clone(),
                    "PHYSICAL_LEAKAGE",
                    format!("Class key \"{iri}\" appears to use a physical collection:type prefix."),
                    Some(
                        "Use the conceptual class IRI or local conceptual class name without collection prefixes."
                            .into(),
                    ),
                ));
            }
            if let Some(o) = ontology {
                if !class_set.contains(iri.as_str()) {
                    errors.push(diag(
                        path.clone(),
                        "UNKNOWN_CLASS",
                        format!("Class \"{iri}\" does not exist in ontology \"{}\".", o.reference.ontology_id),
                        nearest(iri, &class_iris).map(|h| format!("Did you mean \"{h}\"?")),
                    ));
                }
            }
            if let Value::Object(s) = style {
                if s.contains_key("color") && !s.contains_key("icon") && !s.contains_key("shape") {
                    warnings.push(diag(
                        path,
                        "HUE_ONLY_ENCODING",
                        format!("Class \"{iri}\" sets color without icon or shape; fallback shape will be paired."),
                        None,
                    ));
                }
            }
        }
    }

    if let Some(Value::Array(rules)) = spec.pointer("/styles/rules") {
        let mut seen_ids: BTreeSet<&str> = BTreeSet::new();
        for (idx, rule) in rules.iter().enumerate() {
            let rpath = format!("/styles/rules/{idx}");
            let Value::Object(rule) = rule else { continue };

            if let Some(id) = rule.get("id").and_then(Value::as_str) {
                if !seen_ids.insert(id) {
                    errors.push(diag(
                        format!("{rpath}/id"),
                        "DUPLICATE_RULE_ID",
                        format!("Duplicate rule id \"{id}\"."),
                        None,
                    ));
                }
            }

            let rule_class = rule.get("class").and_then(Value::as_str);
            if let (Some(cls), Some(_)) = (rule_class, ontology) {
                if !class_set.contains(cls) {
                    errors.push(diag(
                        format!("{rpath}/class"),
                        "UNKNOWN_CLASS",
                        format!("Rule class \"{cls}\" does not exist in ontology."),
                        nearest(cls, &class_iris).map(|h| format!("Did you mean \"{h}\"?")),
                    ));
                }
            }

            let Some(Value::Object(when)) = rule.get("when") else { continue };
            let Some(property) = when.get("property").and_then(Value::as_str) else { continue };
            let ppath = format!("{rpath}/when/property");

            if is_cross_scope(property) {
                errors.push(diag(
                    ppath,
                    "DEFERRED_CROSS_SCOPE_QUALIFIER",
                    format!("Cross-scope qualifier in \"{property}\" is not part of spec version 1.0."),
                    Some("Scope predicates to properties on the bound element in spec version 1.0.".into()),
                ));
                continue;
            }
            let Some(o) = ontology else { continue };
            let Some(def) = o.properties.iter().find(|p| p.iri == property) else {
                errors.push(diag(
                    ppath,
                    "UNKNOWN_PROPERTY",
                    format!("Property \"{property}\" is not declared in the ontology."),
                    nearest(property, &prop_iris).map(|h| format!("Did you mean \"{h}\"?")),
                ));
                continue;
            };
            if let Some(cls) = rule_class {
                if class_set.contains(cls)
                    && !def.domain.is_empty()
                    && !def.domain.iter().any(|d| index.as_ref().is_some_and(|i| i.is_subclass_of(cls, d)))
                {
                    errors.push(diag(
                        ppath,
                        "DOMAIN_MISMATCH",
                        format!(
                            "Property \"{property}\" has domain [{}], which does not include class \"{cls}\".",
                            def.domain.join(", ")
                        ),
                        None,
                    ));
                }
            }
            let op = when.get("op").and_then(Value::as_str);
            if def.nullable == Some(true)
                && op != Some("isNull")
                && op != Some("notNull")
                && !when.contains_key("missing")
            {
                errors.push(diag(
                    format!("{rpath}/when/missing"),
                    "MISSING_NULL_POLICY",
                    format!("Property \"{property}\" is nullable; explicit when.missing policy is required."),
                    Some(
                        "Add \"missing\": { \"policy\": \"notEvaluated\" } or \"hide\" | \"show\" | \"treatAs\"."
                            .into(),
                    ),
                ));
            }
        }
    }

    if let Some(o) = ontology {
        for cls in &o.classes {
            let n = index.as_ref().map_or(0, |i| i.parent_edges(&cls.iri).len());
            if n > 1 {
                warnings.push(diag(
                    "/ontologyRef".into(),
                    "DAG_MULTIPLE_INHERITANCE",
                    format!("Class \"{}\" has {n} parents; deterministic tie-break (specificity -> confidence -> IRI) will apply.", cls.iri),
                    None,
                ));
            }
        }
    }
}

/// Validates a display spec against the schema and, when an ontology is given, against it.
/// Diagnostics come back sorted by (path, code, message) so every caller sees the same order.
pub fn validate_spec(spec: &Value, ontology: Option<&Ontology>) -> ValidationResult {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();

    if !spec.is_object() {
        errors.push(diag(String::new(), "INVALID_ROOT", "Spec must be a JSON object.".into(), None));
        return ValidationResult { valid: false, errors, warnings };
    }

    scan(spec, "", &mut errors);
    schema_errors(spec, &mut errors);
    semantic(spec, ontology, &mut errors, &mut warnings);

    errors.sort();
    errors.dedup();
    warnings.sort();
    warnings.dedup();
    ValidationResult { valid: errors.is_empty(), errors, warnings }
}
