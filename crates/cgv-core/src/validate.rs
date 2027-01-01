//! DisplaySpec v1.0 validator: the published JSON Schema plus the semantic checks.
//!
//! One implementation of the rules that `packages/core/src/validate.ts` and
//! `services/backend/src/cgv_backend/validator.py` each implement separately today.
//! Where those two disagree, this takes the union: everything the schema rejects is rejected,
//! and every semantic check that either side has is applied.

use std::cell::{Cell, OnceCell};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

use serde::Serialize;
use serde_json::Value;

use crate::fabric::FUNCTIONS;
use crate::icons;
use crate::ontology::{Ontology, OntologyIndex, PropertyDef};
use crate::palette::{self, default_semantic, Theme};
use crate::project::RDF_TYPE;
use crate::resolve::needs_value;
use crate::schema::{Path, Schema};
use crate::summary::SUB_CLASS_OF;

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

/// A list of errors or of warnings ends here, so that a small spec cannot ask for an answer
/// thousands of times its size. The byte limit is on the text of all of them together.
const MAX_DIAGNOSTICS: usize = 1_000;
const MAX_DIAGNOSTIC_BYTES: usize = 1 << 20;
/// Domain classes to name in one message.
const MAX_LISTED: usize = 10;
/// How many pairs of characters to compare for all suggestions of one validation. Enough for
/// hundreds of misspelt names against an ontology of hundreds of classes.
const SUGGESTION_EFFORT: u64 = 50_000_000;

/// Errors, or warnings, up to the limits above.
#[derive(Default)]
struct Report {
    found: Vec<Diagnostic>,
    bytes: usize,
    cut: bool,
}

impl Report {
    fn is_full(&self) -> bool {
        self.found.len() >= MAX_DIAGNOSTICS || self.bytes >= MAX_DIAGNOSTIC_BYTES
    }

    /// Adds what `diagnostic` returns, which is not asked for when there is no room left.
    fn add(&mut self, diagnostic: impl FnOnce() -> Diagnostic) {
        if self.is_full() {
            self.cut = true;
            return;
        }
        let new = diagnostic();
        self.bytes += new.path.len() + new.message.len() + new.suggestion.as_ref().map_or(0, String::len);
        self.found.push(new);
    }

    /// Sorted, each once. If some were left out, the first says so, at the root.
    fn into_sorted(mut self) -> Vec<Diagnostic> {
        self.found.sort();
        self.found.dedup();
        if self.cut {
            let message = format!("Only the first {} found are listed.", self.found.len());
            self.found.insert(0, diag(String::new(), "DIAGNOSTICS_TRUNCATED", message, None));
        }
        self.found
    }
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

pub(crate) fn join(base: &str, token: &str) -> String {
    format!("{base}/{}", escape_token(token))
}

pub(crate) fn diag(path: String, code: &str, message: String, suggestion: Option<String>) -> Diagnostic {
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

/// Names to suggest from.
struct Names<'a> {
    names: Vec<&'a str>,
    lowered: OnceCell<Vec<Vec<char>>>,
    /// What is left of `SUGGESTION_EFFORT`, shared by all the lists of one validation.
    effort: &'a Cell<u64>,
}

impl<'a> Names<'a> {
    fn new(names: Vec<&'a str>, effort: &'a Cell<u64>) -> Self {
        Self { names, lowered: OnceCell::new(), effort }
    }

    /// Closest name by case-insensitive edit distance; first wins on a tie. None if nothing is
    /// close, or if it would take more effort than is left to say what is closest.
    fn nearest(&self, target: &str) -> Option<&'a str> {
        self.nearest_within(target, 4.max(target.chars().count() / 2))
    }

    fn nearest_within(&self, target: &str, limit: usize) -> Option<&'a str> {
        let target: Vec<char> = target.to_lowercase().chars().collect();
        let lowered =
            self.lowered.get_or_init(|| self.names.iter().map(|n| n.to_lowercase().chars().collect()).collect());
        let mut best: Option<(&str, usize)> = None;
        for (name, lower) in self.names.iter().zip(lowered) {
            // The distance is at least the difference in length. Only a closer name is of use.
            let farthest = best.map_or(limit, |(_, d)| d.saturating_sub(1));
            if best.is_some_and(|(_, d)| d == 0) || target.len().abs_diff(lower.len()) > farthest {
                self.spend(1)?;
                continue;
            }
            // What two names start and end with alike does not add to their distance.
            let start = target.iter().zip(lower).take_while(|(a, b)| a == b).count();
            let (a, b) = (&target[start..], &lower[start..]);
            let end = a.iter().rev().zip(b.iter().rev()).take_while(|(a, b)| a == b).count();
            let (a, b) = (&a[..a.len() - end], &b[..b.len() - end]);
            self.spend((start + end + 1) as u64 + a.len() as u64 * b.len() as u64)?;
            let d = levenshtein(a, b);
            if d <= farthest {
                best = Some((name, d));
            }
        }
        best.map(|(name, _)| name)
    }

    fn spend(&self, effort: u64) -> Option<()> {
        self.effort.set(self.effort.get().checked_sub(effort)?);
        Some(())
    }

    fn did_you_mean(&self, target: &str) -> Option<String> {
        self.nearest(target).map(did_you_mean)
    }
}

fn did_you_mean(name: &str) -> String {
    format!("Did you mean \"{name}\"?")
}

/// Whether `class`, or a class it inherits from, is one of `wanted`.
fn is_under_any(index: &OntologyIndex, class: &str, wanted: &[String]) -> bool {
    let wanted: BTreeSet<&str> = wanted.iter().map(String::as_str).collect();
    let mut visited: BTreeSet<&str> = BTreeSet::new();
    let mut left = vec![class];
    while let Some(current) = left.pop() {
        if wanted.contains(current) {
            return true;
        }
        if visited.insert(current) {
            left.extend(index.parent_edges(current).iter().map(|edge| edge.super_class.as_str()));
        }
    }
    false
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

fn scan(value: &Value, path: &Path, errors: &mut Report) {
    if errors.cut {
        return;
    }
    match value {
        Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                scan(item, &Path::Index(path, i), errors);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                let child = Path::Key(path, k);
                if PHYSICAL_KEYS.contains(&k.as_str()) {
                    errors.add(|| {
                        diag(
                            child.to_string(),
                            "PHYSICAL_LEAKAGE",
                            format!("Physical storage key \"{k}\" is forbidden in conceptual display specs."),
                            Some(
                                "Bind to conceptual class IRIs, relationships, and conceptual properties instead."
                                    .into(),
                            ),
                        )
                    });
                }
                if let Value::String(s) = v {
                    if k == "$ref" {
                        if let Some(id) = s.strip_prefix("#/controls/") {
                            errors.add(|| diag(
                                child.to_string(),
                                "NON_CANONICAL_CONTROL_REF",
                                format!("JSON Pointer control reference \"{s}\" is not allowed; use canonical {{ \"$control\": \"{id}\" }}."),
                                Some(format!("{{ \"$control\": \"{id}\" }}")),
                            ));
                        }
                    }
                    if k == "icon" {
                        if let Some(name) = s.strip_prefix("fa6-solid:") {
                            errors.add(|| {
                                diag(
                                    child.to_string(),
                                    "INVALID_ICON_PREFIX",
                                    "Icon names are written without the \"fa6-solid:\" prefix.".into(),
                                    Some(format!("Use unprefixed icon name \"{name}\" or standard role name.")),
                                )
                            });
                        }
                    }
                    if k == "where" {
                        if contains_word_start(s, "collection:") {
                            errors.add(|| {
                                diag(
                                    child.to_string(),
                                    "FORBIDDEN_COLLECTION_OPERATOR",
                                    "Expression uses non-portable \"collection:\" operator.".into(),
                                    Some("Use \"class:<ConceptualClass>\" instead.".into()),
                                )
                            });
                        }
                        if contains_word_start(s, "source.") || contains_word_start(s, "target.") {
                            errors.add(|| diag(
                                child.to_string(),
                                "DEFERRED_CROSS_SCOPE_QUALIFIER",
                                "Cross-scope \"source.\" / \"target.\" qualifiers in select.where are not part of spec version 1.0.".into(),
                                Some("Scope predicates to properties on the bound element in spec version 1.0.".into()),
                            ));
                        }
                        if s.contains("==") {
                            errors.add(|| {
                                diag(
                                    child.to_string(),
                                    "INVALID_OPERATOR",
                                    "Expression uses \"==\"; equality operator is single \"=\".".into(),
                                    Some(s.replace("==", "=")),
                                )
                            });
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

fn schema_errors(spec: &Value, errors: &mut Report) {
    let taken: BTreeSet<String> = errors.found.iter().map(|e| e.path.clone()).collect();
    // Those at a path already taken do not count.
    let most = MAX_DIAGNOSTICS + taken.len();
    let (found, cut) = spec_schema().errors_up_to(spec, most, 2 * MAX_DIAGNOSTIC_BYTES);
    let found = found.into_iter().map(|e| {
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
    for new in found.filter(|d| !taken.contains(&d.path)) {
        errors.add(|| new);
    }
    errors.cut |= cut;
}

fn semantic(spec: &Value, ontology: Option<&Ontology>, errors: &mut Report, warnings: &mut Report) {
    if spec.pointer("/ontologyRef/version").and_then(Value::as_str) == Some("working") {
        warnings.add(|| {
            diag(
                "/ontologyRef/version".into(),
                "UNPINNED_WORKING_VERSION",
                "ontologyRef.version is \"working\"; pin an immutable release name for reproducible specs.".into(),
                None,
            )
        });
    }

    let effort = Cell::new(SUGGESTION_EFFORT);
    let classes: Vec<&str> = ontology.map(|o| o.classes.iter().map(|c| c.iri.as_str()).collect()).unwrap_or_default();
    let class_set: BTreeSet<&str> = classes.iter().copied().collect();
    let class_names = Names::new(classes, &effort);
    let icon_names = Names::new(icons::names().chain([icons::NONE]).collect(), &effort);
    let check_icon = |icon: Option<&Value>, path: String, warnings: &mut Report| {
        // The prefix "fa6-solid:" is an error already.
        let Some(name) = icon.and_then(Value::as_str).filter(|n| !n.is_empty() && !n.starts_with("fa6-solid:")) else {
            return;
        };
        if !icons::is_known(name) {
            warnings.add(|| {
                let message = format!("There is no icon \"{name}\", so none is drawn.");
                // The names are short, so only a slip of the pen is close to one.
                let limit = if name.chars().count() > 4 { 2 } else { 1 };
                let meant = icons::meant_by(name).or_else(|| icon_names.nearest_within(name, limit));
                diag(path, "UNKNOWN_ICON", message, meant.map(did_you_mean))
            });
        }
    };
    let properties = ontology.map_or(&[][..], |o| o.properties.as_slice());
    let property_names = Names::new(properties.iter().map(|p| p.iri.as_str()).collect(), &effort);
    let relationships = properties.iter().filter(|p| p.kind.as_deref() != Some("datatype"));
    let relationship_names = Names::new(relationships.map(|p| p.iri.as_str()).collect(), &effort);
    let mut defined: BTreeMap<&str, &PropertyDef> = BTreeMap::new();
    for property in properties {
        defined.entry(&property.iri).or_insert(property);
    }
    let index = ontology.map(OntologyIndex::new);

    // A source can draw relationships that no ontology declares, so an unknown one is no error.
    let unknown_relationship = |iri: &str, path: String, what: &str, warnings: &mut Report| {
        if ontology.is_none() || defined.contains_key(iri) || is_drawn_by_the_core(iri) {
            return;
        }
        warnings.add(|| {
            let (message, suggestion) = if class_set.contains(iri) {
                (format!("\"{iri}\" is a class. {what} names a relationship."), None)
            } else {
                let message = format!("Relationship \"{iri}\" is not declared in the ontology.");
                (message, relationship_names.did_you_mean(iri))
            };
            diag(path, "UNKNOWN_RELATIONSHIP", message, suggestion)
        });
    };

    if let Some(Value::Object(styles)) = spec.pointer("/styles/relationships") {
        for iri in styles.keys() {
            unknown_relationship(iri, join("/styles/relationships", iri), "The key of a relationship style", warnings);
        }
    }

    if let Some(Value::Object(classes)) = spec.pointer("/styles/classes") {
        for (iri, style) in classes {
            let path = join("/styles/classes", iri);
            let lower = iri.to_ascii_lowercase();
            let is_iri = lower.starts_with("http:") || lower.starts_with("https:") || lower.starts_with("urn:");
            if iri.contains(':') && !is_iri {
                errors.add(|| {
                    diag(
                        path.clone(),
                        "PHYSICAL_LEAKAGE",
                        format!("Class key \"{iri}\" appears to use a physical collection:type prefix."),
                        Some(
                            "Use the conceptual class IRI or local conceptual class name without collection prefixes."
                                .into(),
                        ),
                    )
                });
            }
            if let Some(o) = ontology {
                if !class_set.contains(iri.as_str()) {
                    errors.add(|| {
                        diag(
                            path.clone(),
                            "UNKNOWN_CLASS",
                            format!("Class \"{iri}\" does not exist in ontology \"{}\".", o.reference.ontology_id),
                            class_names.did_you_mean(iri),
                        )
                    });
                }
            }
            if let Value::Object(s) = style {
                check_icon(s.get("icon"), join(&path, "icon"), warnings);
                let has_icon = s.get("icon").is_some_and(|icon| icon != icons::NONE);
                if s.contains_key("color") && !has_icon && !s.contains_key("shape") {
                    warnings.add(|| {
                        diag(
                            path,
                            "HUE_ONLY_ENCODING",
                            format!("Class \"{iri}\" sets color without icon or shape; fallback shape will be paired."),
                            None,
                        )
                    });
                }
            }
        }
    }

    if let Some(Value::Array(rules)) = spec.pointer("/styles/rules") {
        let mut seen_ids: BTreeSet<&str> = BTreeSet::new();
        for (idx, rule) in rules.iter().enumerate() {
            let rpath = format!("/styles/rules/{idx}");
            let Value::Object(rule) = rule else { continue };
            // An edge has no icon, which `settings_without_effect` says.
            if rule.get("scope").and_then(Value::as_str) != Some("edge") {
                let icon = rule.get("apply").and_then(|apply| apply.get("icon"));
                check_icon(icon, format!("{rpath}/apply/icon"), warnings);
            }

            if let Some(id) = rule.get("id").and_then(Value::as_str) {
                if !seen_ids.insert(id) {
                    errors.add(|| {
                        diag(format!("{rpath}/id"), "DUPLICATE_RULE_ID", format!("Duplicate rule id \"{id}\"."), None)
                    });
                }
            }

            // The class of an edge rule is the relationship that the edge stands for.
            let of_edge = rule.get("scope").and_then(Value::as_str) == Some("edge");
            let rule_class = rule.get("class").and_then(Value::as_str);
            if let (Some(cls), Some(_)) = (rule_class, ontology) {
                if of_edge {
                    if !cls.is_empty() {
                        unknown_relationship(cls, format!("{rpath}/class"), "The class of an edge rule", warnings);
                    }
                } else if !class_set.contains(cls) {
                    errors.add(|| {
                        diag(
                            format!("{rpath}/class"),
                            "UNKNOWN_CLASS",
                            format!("Rule class \"{cls}\" does not exist in ontology."),
                            class_names.did_you_mean(cls),
                        )
                    });
                }
            }

            let Some(Value::Object(when)) = rule.get("when") else { continue };
            let Some(property) = when.get("property").and_then(Value::as_str) else { continue };
            let ppath = format!("{rpath}/when/property");

            if is_cross_scope(property) {
                errors.add(|| {
                    diag(
                        ppath,
                        "DEFERRED_CROSS_SCOPE_QUALIFIER",
                        format!("Cross-scope qualifier in \"{property}\" is not part of spec version 1.0."),
                        Some("Scope predicates to properties on the bound element in spec version 1.0.".into()),
                    )
                });
                continue;
            }
            if ontology.is_none() {
                continue;
            }
            let Some(def) = defined.get(property) else {
                errors.add(|| {
                    diag(
                        ppath,
                        "UNKNOWN_PROPERTY",
                        format!("Property \"{property}\" is not declared in the ontology."),
                        property_names.did_you_mean(property),
                    )
                });
                continue;
            };
            if let Some(cls) = rule_class.filter(|_| !of_edge) {
                if class_set.contains(cls)
                    && !def.domain.is_empty()
                    && !index.as_ref().is_some_and(|i| is_under_any(i, cls, &def.domain))
                {
                    errors.add(|| {
                        let mut domain = def.domain.iter().take(MAX_LISTED).cloned().collect::<Vec<_>>().join(", ");
                        if def.domain.len() > MAX_LISTED {
                            domain += &format!(", and {} more", def.domain.len() - MAX_LISTED);
                        }
                        diag(
                            ppath,
                            "DOMAIN_MISMATCH",
                            format!("Property \"{property}\" has domain [{domain}], which does not include class \"{cls}\"."),
                            None,
                        )
                    });
                }
            }
            let op = when.get("op").and_then(Value::as_str);
            if def.nullable == Some(true)
                && op != Some("isNull")
                && op != Some("notNull")
                && !when.contains_key("missing")
            {
                errors.add(|| {
                    diag(
                        format!("{rpath}/when/missing"),
                        "MISSING_NULL_POLICY",
                        format!("Property \"{property}\" is nullable; explicit when.missing policy is required."),
                        Some(
                            "Add \"missing\": { \"policy\": \"notEvaluated\" } or \"hide\" | \"show\" | \"treatAs\"."
                                .into(),
                        ),
                    )
                });
            }
        }
    }

    if let Some(o) = ontology {
        for cls in &o.classes {
            let n = index.as_ref().map_or(0, |i| i.parent_edges(&cls.iri).len());
            if n > 1 {
                warnings.add(|| diag(
                    "/ontologyRef".into(),
                    "DAG_MULTIPLE_INHERITANCE",
                    format!("Class \"{}\" has {n} parents; deterministic tie-break (specificity -> confidence -> IRI) will apply.", cls.iri),
                    None,
                ));
            }
        }
    }
}

/// Relationships between classes, from instances to them and along computed paths. No ontology needs to declare them.
fn is_drawn_by_the_core(relationship: &str) -> bool {
    [SUB_CLASS_OF, RDF_TYPE].contains(&relationship) || relationship.strip_prefix(FUNCTIONS) == Some("shortestPath")
}

/// Warns of colours that not everything which draws can read. A canvas, a legend and the mixing of
/// colours each do something else with them.
fn unreadable_colors(spec: &Value, warnings: &mut Report) {
    let named = |path: &str| spec.pointer(path).and_then(Value::as_object).into_iter().flatten();
    let own: BTreeSet<&str> = named("/palette/semantic").map(|(role, _)| role.as_str()).collect();
    let is_role =
        |name: &str| own.contains(name) || default_semantic(Theme::Dark).iter().any(|(role, _)| *role == name);

    // A role's own colour cannot be another role.
    let mut check = |path: String, color: Option<&Value>, may_be_role: bool| {
        let Some(color) = color.and_then(Value::as_str) else { return };
        let role = color.strip_prefix("semantic.").filter(|_| may_be_role);
        if role.is_some_and(is_role) || palette::readable(color).is_some() {
            return;
        }
        warnings.add(|| {
            let (message, suggestion) = if let Some(role) = role {
                let message = format!("There is no semantic color \"{role}\". The neutral one is used.");
                (message, Some("Declare it in palette.semantic.".to_string()))
            } else {
                let suggestion = if may_be_role && is_role(color) {
                    Some(format!("Did you mean \"semantic.{color}\"?"))
                } else {
                    palette::readable(&format!("#{color}")).map(|hex| format!("Did you mean \"{hex}\"?"))
                };
                (format!("Color \"{color}\" may be drawn as another, or not at all. Write it as \"#rrggbb\" or \"#rgb\"."), suggestion)
            };
            diag(path, "UNREADABLE_COLOR", message, suggestion)
        });
    };
    // An empty one of these is as good as none.
    let set = |value: &&Value| value.as_str() != Some("");

    for (role, color) in named("/palette/semantic") {
        check(join("/palette/semantic", role), Some(color), false);
    }
    for (field, color) in named("/styles/defaults").filter(|(field, _)| field.ends_with("Color")) {
        check(join("/styles/defaults", field), Some(color).filter(set), true);
    }
    for styles in ["/styles/classes", "/styles/relationships"] {
        for (iri, style) in named(styles) {
            for field in ["color", "borderColor"] {
                check(join(styles, iri) + "/" + field, style.get(field).filter(set), true);
            }
        }
    }
    for (i, rule) in spec.pointer("/styles/rules").and_then(Value::as_array).into_iter().flatten().enumerate() {
        let Some(apply) = rule.get("apply") else { continue };
        for field in ["color", "borderColor"] {
            check(format!("/styles/rules/{i}/apply/{field}"), apply.get(field).filter(set), true);
        }
        check(format!("/styles/rules/{i}/apply/modulate/mix"), apply.pointer("/modulate/mix"), true);
    }
}

/// What spec 1.0 keeps for later versions (`CGV-CC-6`).
const SLOTS: [&str; 5] = ["bindings", "analytics", "composition", "layers", "describe"];

/// Settings that nothing acts on: at any value, or at the one named here. What to say of them.
const IGNORED: [(&str, Option<&str>, &str); 6] = [
    (
        "/palette/mode",
        Some("categorical"),
        "\"categorical\" is not available in this version. Classes get tree colors.",
    ),
    (
        "/styles/defaults/nodeColor",
        None,
        "Classes get tree colors, and \"unknownClassColor\" is for nodes without a class. Only a class in a cycle of subclasses gets this one.",
    ),
    ("/styles/defaults/partialAttributeStyle", None, NO_EFFECT),
    ("/layout/policy", Some("reflow"), "\"reflow\" is not available in this version. Nodes keep their places."),
    ("/legend/generated", Some("false"), "The legend is always generated in this version."),
    ("/legend/position", None, NO_EFFECT),
];
const NO_EFFECT: &str = "This setting has no effect in this version.";

fn is_empty(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::Array(items) => items.is_empty(),
        Value::Object(map) => map.is_empty(),
        _ => false,
    }
}

/// The code of the warning that a rule compares with a value of a kind that its operator cannot take.
pub(crate) const CONDITION_VALUE: &str = "CONDITION_VALUE";

/// Warns of what a spec may say and `resolve` does not act on, so that no setting is dropped in silence.
fn without_effect(spec: &Value, warnings: &mut Report) {
    for slot in SLOTS {
        if spec.get(slot).is_some_and(|value| !is_empty(value)) {
            let message = format!("\"{slot}\" is kept for a later version. Nothing in this one acts on it.");
            warnings.add(|| diag(format!("/{slot}"), "UNEXECUTED_SLOT", message, None));
        }
    }

    let mut unfit = Vec::new();
    let mut ignored = |path: String, message: String, suggestion: Option<&str>| {
        warnings.add(|| diag(path, "SETTING_WITHOUT_EFFECT", message, suggestion.map(str::to_string)));
    };
    for (path, at, message) in IGNORED {
        let Some(value) = spec.pointer(path) else { continue };
        let value = value.as_str().map_or_else(|| value.to_string(), str::to_string);
        if at.is_none_or(|at| at == value) {
            ignored(path.into(), message.into(), None);
        }
    }
    let seed = |path: &str| spec.pointer(path).and_then(Value::as_f64).filter(|seed| seed.fract() == 0.0);
    if seed("/palette/seed").is_some_and(|palette| seed("/layout/seed").is_some_and(|layout| layout != palette)) {
        ignored("/palette/seed".into(), "\"layout.seed\" is used instead of this one.".into(), None);
    }
    if let Some(Value::Object(styles)) = spec.pointer("/styles/relationships") {
        for (iri, style) in styles {
            if style.get("hoverInfoAttributes").is_some_and(|value| !is_empty(value)) {
                let path = join("/styles/relationships", iri) + "/hoverInfoAttributes";
                ignored(path, "Hover information is shown for nodes only.".into(), None);
            }
        }
    }

    for (i, rule) in spec.pointer("/styles/rules").and_then(Value::as_array).into_iter().flatten().enumerate() {
        let text = |path: &str| rule.pointer(path).and_then(Value::as_str);
        let elsewhere: &[&str] = match text("/scope") {
            Some("node") => &["width", "lineStyle"],
            Some("edge") => &["borderColor", "icon", "shape", "size"],
            _ => &[],
        };
        for field in elsewhere.iter().filter(|field| rule.pointer(&format!("/apply/{field}")).is_some()) {
            let message = format!("\"{field}\" has no effect on {}s.", text("/scope").unwrap_or_default());
            ignored(format!("/styles/rules/{i}/apply/{field}"), message, None);
        }
        let mode = text("/apply/mode").unwrap_or("set");
        match rule.pointer("/apply/modulate") {
            Some(_) if mode == "set" => {
                let message = "\"modulate\" has no effect unless \"mode\" is \"modulate\".";
                ignored(
                    format!("/styles/rules/{i}/apply/modulate"),
                    message.into(),
                    Some("Add \"mode\": \"modulate\"."),
                );
            }
            None if mode == "modulate" => {
                let message = "Mode \"modulate\" has no effect without \"modulate\".";
                ignored(format!("/styles/rules/{i}/apply/mode"), message.into(), None);
            }
            Some(_) if mode == "modulate" && rule.pointer("/apply/color").is_some() => {
                let message = "\"color\" has no effect in a rule that mixes colors.";
                ignored(format!("/styles/rules/{i}/apply/color"), message.into(), None);
            }
            _ => {}
        }
        if text("/when/op").is_some_and(needs_value) && rule.pointer("/when/value").is_none_or(Value::is_null) {
            let message = "The condition has no value to compare with. The rule does nothing.";
            let hint = "Give a \"value\", or use \"isNull\" or \"notNull\".";
            ignored(format!("/styles/rules/{i}/when/value"), message.into(), Some(hint));
        }
        if let (Some(op), Some(value)) =
            (text("/when/op"), rule.pointer("/when/value").filter(|value| !value.is_null()))
        {
            let message = match value {
                Value::Array(_) if op == "in" => None,
                _ if op == "in" => Some("\"in\" needs a list of values. The rule does nothing.".to_string()),
                Value::Array(_) | Value::Object(_) if needs_value(op) => {
                    Some(format!("\"{op}\" compares with one value, and this is not one."))
                }
                _ if matches!(op, ">" | ">=" | "<" | "<=") && !value.is_number() => {
                    Some(format!("\"{op}\" compares numbers only. The rule does nothing."))
                }
                _ => None,
            };
            if let Some(message) = message {
                unfit.push(diag(format!("/styles/rules/{i}/when/value"), CONDITION_VALUE, message, None));
            }
        }
        let missing = format!("/styles/rules/{i}/when/missing");
        match text("/when/missing/policy") {
            Some("hideAboveZero") => {
                let message =
                    "Policy \"hideAboveZero\" is not available in this version. The rule skips missing values.";
                ignored(missing.clone() + "/policy", message.into(), None);
            }
            Some("treatAs") if rule.pointer("/when/missing/value").is_none() => {
                let message = "Policy \"treatAs\" has no effect without a \"value\". The rule skips missing values.";
                ignored(missing.clone() + "/policy", message.into(), None);
            }
            _ => {}
        }
        if rule.pointer("/when/missing/style").is_some() {
            ignored(missing.clone() + "/style", NO_EFFECT.into(), None);
        }
        if rule.pointer("/when/missing/report") == Some(&Value::Bool(false)) {
            ignored(missing + "/report", "Missing values are always counted in this version.".into(), None);
        }
    }
    for each in unfit {
        warnings.add(|| each);
    }
}

/// Validates a display spec against the schema and, when an ontology is given, against it.
/// Diagnostics come back sorted by (path, code, message) so every caller sees the same order. A
/// list that was cut short starts with `DIAGNOSTICS_TRUNCATED`.
pub fn validate_spec(spec: &Value, ontology: Option<&Ontology>) -> ValidationResult {
    if !spec.is_object() {
        let error = diag(String::new(), "INVALID_ROOT", "Spec must be a JSON object.".into(), None);
        return ValidationResult { valid: false, errors: vec![error], warnings: Vec::new() };
    }

    let mut errors = Report::default();
    let mut warnings = Report::default();
    scan(spec, &Path::Root, &mut errors);
    schema_errors(spec, &mut errors);
    // First, so that no other warnings leave these out.
    without_effect(spec, &mut warnings);
    unreadable_colors(spec, &mut warnings);
    semantic(spec, ontology, &mut errors, &mut warnings);

    let errors = errors.into_sorted();
    ValidationResult { valid: errors.is_empty(), errors, warnings: warnings.into_sorted() }
}
