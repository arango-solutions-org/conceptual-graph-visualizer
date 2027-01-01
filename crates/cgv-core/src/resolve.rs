//! The effect core: spec + graph + ontology in, the complete
//! resolved look of every node and edge out. Port of `packages/core/src/resolve.ts`, with
//! `evalCondition3VL` from `spec.ts` and the two helpers from `view.ts`.
//!
//! Renderers paint this output and never re-implement any of it.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use crate::icons;
use crate::ontology::{ClassResolution, Ontology, OntologyIndex};
use crate::order::{self, Algorithm};
use crate::palette::{self, round_half_up, Theme};

// ---------------------------------------------------------------------------------------
// Input: the parts of a display spec and a graph view the resolver reads.
// ---------------------------------------------------------------------------------------

/// Keeps "key absent" (`None`) apart from "key present and null" (`Some(Null)`).
fn present<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

#[derive(Debug, Deserialize)]
pub struct Spec {
    pub id: String,
    #[serde(default)]
    pub palette: Option<PaletteSpec>,
    pub styles: Styles,
    #[serde(default)]
    pub layout: Option<LayoutSpec>,
}

#[derive(Debug, Deserialize)]
pub struct PaletteSpec {
    #[serde(default)]
    pub theme: Option<String>,
    #[serde(default)]
    pub seed: Option<f64>,
    #[serde(default)]
    pub semantic: Option<BTreeMap<String, String>>,
}

#[derive(Debug, Deserialize)]
pub struct LayoutSpec {
    #[serde(default)]
    pub algorithm: Option<String>,
    #[serde(default)]
    pub seed: Option<f64>,
}

#[derive(Debug, Default, Deserialize)]
pub struct Styles {
    #[serde(default)]
    pub classes: Option<BTreeMap<String, ClassStyle>>,
    #[serde(default)]
    pub relationships: Option<BTreeMap<String, RelationshipStyle>>,
    #[serde(default)]
    pub rules: Option<Vec<Rule>>,
    #[serde(default)]
    pub defaults: Option<Defaults>,
}

#[derive(Debug, Default, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassStyle {
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub border_color: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub shape: Option<String>,
    #[serde(default)]
    pub size: Option<f64>,
    #[serde(default)]
    pub label_attribute: Option<String>,
    #[serde(default)]
    pub label_missing: Option<String>,
    #[serde(default)]
    pub hover_info_attributes: Option<Vec<String>>,
    #[serde(default)]
    pub opacity: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationshipStyle {
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub width: Option<f64>,
    #[serde(default)]
    pub line_style: Option<String>,
    #[serde(default)]
    pub arrow: Option<String>,
    #[serde(default)]
    pub label_attribute: Option<String>,
    #[serde(default)]
    pub opacity: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Defaults {
    #[serde(default)]
    pub node_color: Option<String>,
    #[serde(default)]
    pub node_size: Option<f64>,
    #[serde(default)]
    pub edge_color: Option<String>,
    #[serde(default)]
    pub edge_width: Option<f64>,
    #[serde(default)]
    pub unknown_class_color: Option<String>,
    #[serde(default)]
    pub node_size_by_degree: Option<SizeByDegree>,
}

/// Draws a node larger the more edges it has: its size times `1 + factor * sqrt(degree)`, and
/// at most times `max`. A node's size depends on its own edges alone, so adding nodes
/// elsewhere in the graph does not resize it.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct SizeByDegree {
    #[serde(default)]
    pub factor: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
}

impl SizeByDegree {
    fn scale(self, degree: u32) -> f64 {
        (1.0 + self.factor.unwrap_or(0.25) * f64::from(degree).sqrt()).min(self.max.unwrap_or(3.0))
    }
}

#[derive(Debug, Deserialize)]
pub struct Rule {
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    pub scope: String,
    /// A class, with those below it, for a node. The relationship itself for an edge.
    #[serde(default)]
    pub class: Option<String>,
    #[serde(default)]
    pub priority: Option<f64>,
    /// `false` turns the rule off, and leaves it in the spec.
    #[serde(default)]
    pub enabled: Option<bool>,
    pub when: Condition,
    pub apply: Apply,
}

#[derive(Debug, Deserialize)]
pub struct Condition {
    pub property: String,
    pub op: String,
    #[serde(default, deserialize_with = "present")]
    pub value: Option<Value>,
    #[serde(default)]
    pub missing: Option<MissingPolicy>,
}

#[derive(Debug, Deserialize)]
pub struct MissingPolicy {
    pub policy: String,
    #[serde(default, deserialize_with = "present")]
    pub value: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Apply {
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub border_color: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub shape: Option<String>,
    #[serde(default)]
    pub size: Option<f64>,
    #[serde(default)]
    pub width: Option<f64>,
    #[serde(default)]
    pub line_style: Option<String>,
    #[serde(default)]
    pub opacity: Option<f64>,
    #[serde(default)]
    pub label_attribute: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub modulate: Option<Modulate>,
}

impl Rule {
    /// It is on, and its condition is whole. One without a value to compare with is still being written.
    fn runs(&self) -> bool {
        self.enabled != Some(false)
            && (self.when.value.as_ref().is_some_and(|value| !value.is_null()) || !needs_value(&self.when.op))
    }
}

/// Whether a condition with this operator compares with a value.
pub(crate) fn needs_value(op: &str) -> bool {
    !matches!(op, "isNull" | "notNull")
}

impl Apply {
    /// The colour to mix in, if the rule mixes colours and does not set one.
    fn mixes(&self) -> Option<&Modulate> {
        self.modulate.as_ref().filter(|_| self.mode.as_deref() == Some("modulate"))
    }

    /// The colour that the rule sets or mixes in, to show for it.
    pub(crate) fn shown_color(&self, colors: &Colors) -> Option<String> {
        match self.mixes() {
            Some(m) => Some(colors.resolve(&m.mix)),
            None => filled(&self.color).map(|c| colors.resolve(c)),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct Modulate {
    pub mix: String,
    pub amount: f64,
}

#[derive(Debug, Deserialize)]
pub struct View {
    pub nodes: Vec<Node>,
    #[serde(default)]
    pub edges: Vec<Edge>,
    #[serde(default)]
    pub meta: Option<Meta>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    #[serde(default)]
    pub abstraction_level: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub class: Option<String>,
    #[serde(default)]
    pub classes: Option<Vec<String>>,
    #[serde(default)]
    pub attributes: Option<Map<String, Value>>,
    #[serde(default)]
    pub attribute_state: Option<BTreeMap<String, String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    pub id: String,
    pub source: String,
    pub target: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub property: Option<String>,
    #[serde(default)]
    pub attributes: Option<Map<String, Value>>,
    #[serde(default)]
    pub attribute_state: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub synthetic: Option<bool>,
}

/// The farthest from the origin that a caller may put a node, on either axis. No layout comes near
/// it, and the sums and squares that layouts take of such numbers are still finite.
pub const FARTHEST: f64 = 1.0e12;

/// A coordinate from a caller. One beyond `FARTHEST` is refused.
pub(crate) fn coordinate<'de, D: serde::Deserializer<'de>>(from: D) -> Result<f64, D::Error> {
    let at = f64::deserialize(from)?;
    if at.abs() <= FARTHEST {
        Ok(at)
    } else {
        Err(serde::de::Error::custom(format!(
            "a coordinate must be between -{FARTHEST:e} and {FARTHEST:e}, not {at:e}"
        )))
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Point {
    #[serde(deserialize_with = "coordinate")]
    pub x: f64,
    #[serde(deserialize_with = "coordinate")]
    pub y: f64,
}

#[derive(Debug, Default)]
pub struct Options {
    /// Overrides the spec's theme.
    pub theme: Option<String>,
    /// Coordinates to keep, so a repaint never moves anything.
    pub frozen_positions: Option<BTreeMap<String, Point>>,
}

// ---------------------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------------------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedNode {
    pub id: String,
    pub color: String,
    pub border_color: String,
    pub shape: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub size: f64,
    pub opacity: f64,
    pub hidden: bool,
    pub label: String,
    /// In the order of the setting.
    pub hover_info: Vec<HoverRow>,
    pub resolved_class: Option<String>,
    pub status: String,
    pub is_proposed: bool,
    pub confidence: f64,
    pub x: f64,
    pub y: f64,
}

/// A property that the node's class shows on hover, and its value there.
#[derive(Debug, Serialize)]
pub struct HoverRow {
    pub property: String,
    pub value: Value,
    /// "partial" for a value that was not read in full.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<&'static str>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedEdge {
    pub id: String,
    pub source: String,
    pub target: String,
    pub color: String,
    pub width: f64,
    pub line_style: String,
    /// The ends that have a head: "source", "both" or "none". Left out for the target, as an edge has it by itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arrow: Option<String>,
    pub opacity: f64,
    pub hidden: bool,
    pub label: String,
    pub status: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    pub unknown_class_node_count: u32,
    pub partial_attribute_node_count: u32,
    pub ambiguous_precedence_node_count: u32,
    pub missing_policy_affected_count: u32,
}

/// What the picture means: the classes, relationships and rules that are on screen. A class
/// or relationship is listed with the look it has before any rule runs. A renderer shows
/// this; it never works it out from the nodes.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Legend {
    /// By class IRI, in code-point order.
    pub classes: Vec<LegendClass>,
    /// Nodes that assert only classes the ontology does not have.
    pub unknown_class: LegendUnknown,
    /// Nodes that assert no class.
    pub no_class: LegendCount,
    /// By property, in code-point order. Edges without a property come first, as `null`.
    pub relationships: Vec<LegendRelationship>,
    /// The rules that changed at least one node or edge, in the order they run.
    pub rules: Vec<LegendRule>,
}

/// `count` is how many are shown and `hidden_count` how many a rule hid. Neither counts the node that stands for
/// the class itself, as in a class summary.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegendClass {
    pub class: String,
    pub color: String,
    pub border_color: String,
    pub shape: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub opacity: f64,
    pub is_proposed: bool,
    pub confidence: f64,
    pub count: u32,
    pub hidden_count: u32,
    /// `shown` or `hidden` if such a node is there.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class_node: Option<&'static str>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegendUnknown {
    pub color: String,
    pub count: u32,
    pub hidden_count: u32,
    /// The class IRIs those nodes assert, in code-point order.
    pub classes: Vec<String>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegendCount {
    pub color: String,
    pub count: u32,
    pub hidden_count: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegendRelationship {
    pub property: Option<String>,
    pub color: String,
    pub width: f64,
    pub line_style: String,
    /// As for an edge.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arrow: Option<String>,
    pub opacity: f64,
    pub count: u32,
    pub hidden_count: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegendRule {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub scope: String,
    /// How many nodes or edges the rule changed.
    pub count: u32,
    /// The colour the rule sets or mixes in, when it changes colour.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// The icon the rule gives, when it gives one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedVisualState {
    pub spec_id: String,
    pub theme: &'static str,
    pub abstraction_level: String,
    /// Keyed by conceptual id; the map keeps them in canonical order.
    pub nodes: BTreeMap<String, ResolvedNode>,
    pub edges: BTreeMap<String, ResolvedEdge>,
    pub diagnostics: Diagnostics,
    pub legend: Legend,
}

// ---------------------------------------------------------------------------------------
// Three-valued predicates
// ---------------------------------------------------------------------------------------

/// How an attribute's state says that a policy withholds the value.
pub(crate) const MASKED: &str = "masked";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum State {
    Present,
    Null,
    Partial,
    /// A policy withholds the value. There is one, and nobody here may know more.
    Masked,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Verdict {
    True,
    False,
    Unknown,
}

/// An explicit state wins; otherwise a missing or null value is `Null`.
pub(crate) fn attribute_state(
    attributes: Option<&Map<String, Value>>,
    states: Option<&BTreeMap<String, String>>,
    property: &str,
) -> State {
    match states.and_then(|s| s.get(property)).map(String::as_str) {
        Some("present") => return State::Present,
        Some("null") => return State::Null,
        Some("partial") => return State::Partial,
        Some(MASKED) => return State::Masked,
        _ => {}
    }
    match attributes.and_then(|a| a.get(property)) {
        None | Some(Value::Null) => State::Null,
        Some(_) => State::Present,
    }
}

/// Equality for rule values. Scalars compare by value, numbers numerically. A list or an
/// object never equals anything, which is what the TypeScript's `===` does after JSON parsing.
fn same_value(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(Value::Null), Some(Value::Null)) => true,
        (Some(Value::Bool(x)), Some(Value::Bool(y))) => x == y,
        (Some(Value::String(x)), Some(Value::String(y))) => x == y,
        (Some(Value::Number(x)), Some(Value::Number(y))) => x.as_f64() == y.as_f64(),
        _ => false,
    }
}

fn compare(a: Option<&Value>, b: Option<&Value>, test: impl Fn(f64, f64) -> bool) -> Verdict {
    match (a.and_then(Value::as_f64), b.and_then(Value::as_f64)) {
        (Some(x), Some(y)) if test(x, y) => Verdict::True,
        (Some(_), Some(_)) => Verdict::False,
        _ => Verdict::Unknown,
    }
}

fn truth(b: bool) -> Verdict {
    if b {
        Verdict::True
    } else {
        Verdict::False
    }
}

/// A partial or withheld value is never judged. A null is judged only by `isNull`/`notNull`, or through
/// a declared `treatAs` value; otherwise the answer is unknown, never false.
fn eval_condition(raw: Option<&Value>, state: State, condition: &Condition) -> Verdict {
    if [State::Partial, State::Masked].contains(&state) {
        return Verdict::Unknown;
    }
    match condition.op.as_str() {
        "isNull" => return truth(state == State::Null),
        "notNull" => return truth(state == State::Present),
        _ => {}
    }
    let mut value = raw;
    if state == State::Null {
        match &condition.missing {
            Some(m) if m.policy == "treatAs" && m.value.is_some() => value = m.value.as_ref(),
            _ => return Verdict::Unknown,
        }
    }
    let target = condition.value.as_ref();
    match condition.op.as_str() {
        "=" => truth(same_value(value, target)),
        "!=" => truth(!same_value(value, target)),
        ">" => compare(value, target, |x, y| x > y),
        ">=" => compare(value, target, |x, y| x >= y),
        "<" => compare(value, target, |x, y| x < y),
        "<=" => compare(value, target, |x, y| x <= y),
        "in" => match target {
            Some(Value::Array(items)) => truth(items.iter().any(|item| same_value(value, Some(item)))),
            _ => Verdict::Unknown,
        },
        _ => Verdict::Unknown,
    }
}

// ---------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------

/// A number as JavaScript prints it, so a numeric caption reads the same from every host.
fn number_text(f: f64) -> String {
    if f == 0.0 {
        return "0".into();
    }
    let magnitude = f.abs();
    if (1e-6..1e21).contains(&magnitude) {
        return format!("{f}");
    }
    let scientific = format!("{f:e}");
    match scientific.split_once('e') {
        Some((mantissa, exponent)) if !exponent.starts_with('-') => format!("{mantissa}e+{exponent}"),
        _ => scientific,
    }
}

/// Caption text for an attribute value. Lists and objects have no agreed text form (the
/// TypeScript prints `[object Object]`); they are shown as compact JSON.
fn caption_text(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.as_f64().map_or_else(|| n.to_string(), number_text),
        Value::Bool(b) => b.to_string(),
        other => other.to_string(),
    }
}

fn caption(
    fallback: &str,
    attributes: Option<&Map<String, Value>>,
    states: Option<&BTreeMap<String, String>>,
    label_attribute: Option<&str>,
    fallback_to_id: bool,
    id: &str,
) -> String {
    let Some(attr) = label_attribute.filter(|a| !a.is_empty()) else { return fallback.to_string() };
    if attribute_state(attributes, states, attr) == State::Present {
        return match attributes.and_then(|a| a.get(attr)) {
            Some(v) if !v.is_null() => caption_text(v),
            _ => fallback.to_string(),
        };
    }
    // A missing caption is never filled with 0 or "null".
    if fallback_to_id {
        id.to_string()
    } else {
        fallback.to_string()
    }
}

/// The priority of a rule that names none.
pub(crate) const DEFAULT_PRIORITY: f64 = 10.0;

/// Which of two rules runs first, by priority and id. A later one wins over it.
pub(crate) fn run_order(a: (f64, &str), b: (f64, &str)) -> std::cmp::Ordering {
    a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.1.cmp(b.1))
}

/// The rules of a spec in the order they run, with those that are off.
pub(crate) fn rules_in_order(spec: &Spec) -> Vec<&Rule> {
    let mut rules: Vec<&Rule> = spec.styles.rules.iter().flatten().collect();
    rules.sort_by(|a, b| {
        run_order((a.priority.unwrap_or(DEFAULT_PRIORITY), &a.id), (b.priority.unwrap_or(DEFAULT_PRIORITY), &b.id))
    });
    rules
}

pub(crate) fn theme_of(spec: &Spec, theme_override: Option<&str>) -> Result<Theme, String> {
    let name = theme_override.or_else(|| spec.palette.as_ref().and_then(|p| p.theme.as_deref())).unwrap_or("dark");
    Theme::parse(name).ok_or_else(|| format!("unknown theme \"{name}\""))
}

fn filled(text: &Option<String>) -> Option<&str> {
    text.as_deref().filter(|t| !t.is_empty())
}

pub(crate) struct Colors {
    semantic: BTreeMap<String, String>,
}

impl Colors {
    pub(crate) fn new(theme: Theme, spec: &Spec) -> Self {
        let mut semantic: BTreeMap<String, String> =
            palette::default_semantic(theme).iter().map(|(k, v)| ((*k).to_string(), (*v).to_string())).collect();
        if let Some(overrides) = spec.palette.as_ref().and_then(|p| p.semantic.as_ref()) {
            semantic.extend(overrides.iter().map(|(k, v)| (k.clone(), v.clone())));
        }
        Self { semantic }
    }

    fn role(&self, name: &str) -> &str {
        self.semantic.get(name).or_else(|| self.semantic.get("neutral")).map_or("", String::as_str)
    }

    /// `semantic.<role>` becomes that role's colour; anything else is taken as a colour. One that is not
    /// readable stays as it is, and the validator says so.
    pub(crate) fn resolve(&self, color_or_role: &str) -> String {
        let color = color_or_role.strip_prefix("semantic.").map_or(color_or_role, |role| self.role(role));
        palette::readable(color).unwrap_or_else(|| color.to_string())
    }
}

/// The property that the ontology names nodes of a class by.
pub(crate) fn label_property<'a>(index: &OntologyIndex<'a>, chain: &[String]) -> Option<&'a str> {
    chain
        .iter()
        .filter_map(|iri| index.class(iri))
        .find_map(|class| class.label_property.as_deref().filter(|property| !property.is_empty()))
}

/// The node's asserted classes: `classes` first, then `class`, without repeats or blanks.
fn node_classes(node: &Node) -> Vec<&str> {
    asserted_classes(node.classes.as_deref(), node.class.as_deref())
}

pub(crate) fn asserted_classes<'a>(classes: Option<&'a [String]>, class: Option<&'a str>) -> Vec<&'a str> {
    let mut out: Vec<&str> = Vec::new();
    for c in classes.into_iter().flatten().map(String::as_str).chain(class) {
        if !c.is_empty() && !out.contains(&c) {
            out.push(c);
        }
    }
    out
}

/// Style along the ancestor chain: each field comes from the most specific class that sets it.
fn inherited_style(chain: &[String], classes: Option<&BTreeMap<String, ClassStyle>>) -> ClassStyle {
    let mut merged = ClassStyle::default();
    let Some(classes) = classes else { return merged };
    for style in chain.iter().rev().filter_map(|iri| classes.get(iri)) {
        macro_rules! take {
            ($($field:ident),*) => { $( if style.$field.is_some() { merged.$field = style.$field.clone(); } )* };
        }
        // An empty icon sets none, and leaves the one from above.
        if filled(&style.icon).is_some() {
            merged.icon = style.icon.clone();
        }
        take!(color, border_color, shape, size, label_attribute, label_missing, hover_info_attributes, opacity);
    }
    merged
}

// ---------------------------------------------------------------------------------------
// The resolver
// ---------------------------------------------------------------------------------------

/// Everything about a graph that does not depend on the display spec, worked out once:
/// canonical order, where each edge's ends are, and which class each node resolves to.
/// A session keeps this between repaints; a one-off call builds it and throws it away.
pub struct Prepared {
    /// Canonical position -> index into `view.nodes`.
    pub node_order: Vec<u32>,
    /// Canonical position -> index into `view.edges`, dangling edges left out.
    pub edge_order: Vec<u32>,
    pub dropped_edges: u32,
    /// For each surviving edge, the canonical positions of its source and target nodes.
    edge_ends: Vec<(u32, u32)>,
    /// For each node, which entry of `resolutions` applies.
    class_set_of: Vec<u32>,
    /// One class resolution per distinct set of asserted classes.
    resolutions: Vec<ClassResolution>,
}

impl Prepared {
    pub fn new(view: &View, ontology: &Ontology) -> Self {
        let ids: Vec<&str> = view.nodes.iter().map(|n| n.id.as_str()).collect();
        let edge_ids: Vec<(&str, &str, &str)> =
            view.edges.iter().map(|e| (e.id.as_str(), e.source.as_str(), e.target.as_str())).collect();
        let canonical = order::canonical_order(&ids, &edge_ids);

        // If an id repeats, the last node with it is the one edges attach to.
        let row_of: BTreeMap<&str, u32> =
            canonical.node_order.iter().enumerate().map(|(row, i)| (ids[*i as usize], row as u32)).collect();
        let edge_ends = canonical
            .edge_order
            .iter()
            .map(|i| {
                let (_, source, target) = edge_ids[*i as usize];
                (row_of[source], row_of[target])
            })
            .collect();

        let index = OntologyIndex::new(ontology);
        let mut set_ids: BTreeMap<Vec<&str>, u32> = BTreeMap::new();
        let mut resolutions = Vec::new();
        let class_set_of = canonical
            .node_order
            .iter()
            .map(|i| {
                let asserted = node_classes(&view.nodes[*i as usize]);
                *set_ids.entry(asserted).or_insert_with_key(|classes| {
                    resolutions.push(index.resolve_effective_class(classes));
                    resolutions.len() as u32 - 1
                })
            })
            .collect();

        Self {
            node_order: canonical.node_order,
            edge_order: canonical.edge_order,
            dropped_edges: canonical.dropped_edges,
            edge_ends,
            class_set_of,
            resolutions,
        }
    }

    /// Lines positions keyed by id up with the canonical node order; a node without one sits at 0,0.
    pub fn positions_from(&self, view: &View, by_id: &BTreeMap<String, Point>) -> Vec<Point> {
        self.node_order
            .iter()
            .map(|i| by_id.get(&view.nodes[*i as usize].id).copied().unwrap_or(Point { x: 0.0, y: 0.0 }))
            .collect()
    }

    /// Runs the seeded layout the spec asks for.
    pub fn layout(&self, view: &View, algorithm: Algorithm, seed: u32) -> Vec<Point> {
        let ids: Vec<&str> = view.nodes.iter().map(|n| n.id.as_str()).collect();
        let edge_ids: Vec<(&str, &str, &str)> =
            view.edges.iter().map(|e| (e.id.as_str(), e.source.as_str(), e.target.as_str())).collect();
        let by_id: BTreeMap<String, Point> = order::layout(&ids, &edge_ids, algorithm, seed)
            .into_iter()
            .map(|(id, x, y)| (id, Point { x, y }))
            .collect();
        self.positions_from(view, &by_id)
    }
}

/// The layout a spec asks for: algorithm and seed, with the defaults filled in.
pub fn layout_choice(spec: &Spec) -> Result<(Algorithm, u32), String> {
    let name = spec.layout.as_ref().and_then(|l| l.algorithm.as_deref()).unwrap_or("forceAtlas2");
    let algorithm = Algorithm::parse(name).ok_or_else(|| format!("unknown layout algorithm \"{name}\""))?;
    let seed = spec
        .layout
        .as_ref()
        .and_then(|l| l.seed)
        .or_else(|| spec.palette.as_ref().and_then(|p| p.seed))
        .unwrap_or(42.0);
    Ok((algorithm, seed as i64 as u32))
}

/// Each distinct string once; rows refer to strings by number.
#[derive(Default)]
struct Strings {
    table: Vec<String>,
    index: HashMap<String, u32>,
}

impl Strings {
    fn id(&mut self, text: &str) -> u32 {
        if let Some(id) = self.index.get(text) {
            return *id;
        }
        let id = self.table.len() as u32;
        self.table.push(text.to_string());
        self.index.insert(text.to_string(), id);
        id
    }
}

/// The colour of a node or an edge after a rule: mixed with another, set, or as it was.
fn recolor(apply: &Apply, color: u32, colors: &Colors, strings: &mut Strings) -> u32 {
    if let Some(m) = apply.mixes() {
        let mixed = palette::mix_hex(&strings.table[color as usize], &colors.resolve(&m.mix), m.amount);
        return strings.id(&mixed);
    }
    filled(&apply.color).map_or(color, |c| strings.id(&colors.resolve(c)))
}

/// One node's resolved look. Text fields are numbers into `Rows::strings`.
pub struct NodeRow {
    color: u32,
    border_color: u32,
    shape: u32,
    icon: Option<u32>,
    size: f64,
    opacity: f64,
    hidden: bool,
    label: u32,
    hover_info: Vec<HoverRow>,
    resolved_class: Option<u32>,
    status: u32,
    is_proposed: bool,
    confidence: f64,
    x: f64,
    y: f64,
}

pub struct EdgeRow {
    color: u32,
    width: f64,
    line_style: u32,
    arrow: Option<u32>,
    opacity: f64,
    hidden: bool,
    label: u32,
    status: u32,
}

/// The resolver's answer before it is given a shape: one row per node and per surviving edge,
/// in canonical order. `into_state` and `into_columns` are the two shapes.
pub struct Rows {
    spec_id: String,
    theme: &'static str,
    abstraction_level: String,
    strings: Vec<String>,
    nodes: Vec<NodeRow>,
    edges: Vec<EdgeRow>,
    diagnostics: Diagnostics,
    legend: Legend,
}

/// The look of every node asserting one particular set of classes, before any rule runs.
struct Base {
    status: u32,
    color: u32,
    border_color: u32,
    shape: u32,
    icon: Option<u32>,
    size: f64,
    opacity: f64,
    label_attribute: Option<String>,
    fallback_to_id: bool,
    hover_attributes: Option<Vec<String>>,
    resolved_class: Option<u32>,
    /// For each node rule, whether its class condition admits these nodes.
    rule_applies: Vec<bool>,
}

/// The resolver. `positions` holds one point per node in canonical order.
pub fn resolve_rows(
    spec: &Spec,
    view: &View,
    ontology: &Ontology,
    prepared: &Prepared,
    positions: &[Point],
    theme_override: Option<&str>,
) -> Result<Rows, String> {
    let theme = theme_of(spec, theme_override)?;
    let colors = Colors::new(theme, spec);
    let index = OntologyIndex::new(ontology);
    let mut strings = Strings::default();

    let abstraction_level =
        view.meta.as_ref().and_then(|m| m.abstraction_level.as_deref()).unwrap_or("instance").to_string();

    let tree_palette = palette::tree_colors_palette(&index, theme);
    let defaults = spec.styles.defaults.as_ref();
    let default_node_size =
        defaults.and_then(|d| d.node_size).unwrap_or(if abstraction_level == "classSummary" { 18.0 } else { 10.0 });
    let default_node_color =
        strings.id(&colors.resolve(defaults.and_then(|d| filled(&d.node_color)).unwrap_or("semantic.neutral")));
    let default_edge_color =
        strings.id(&colors.resolve(defaults.and_then(|d| filled(&d.edge_color)).unwrap_or("semantic.edge")));
    let default_edge_width = defaults.and_then(|d| d.edge_width).unwrap_or(1.5);
    let unknown_class_color = strings
        .id(&colors.resolve(defaults.and_then(|d| filled(&d.unknown_class_color)).unwrap_or("semantic.notEvaluated")));
    let neutral = strings.id(&colors.resolve("semantic.neutral"));
    let evaluated = strings.id("evaluated");
    let not_evaluated = strings.id("not-evaluated");
    let partial = strings.id("partial");
    let circle = strings.id("circle");
    let solid = strings.id("solid");
    let dashed = strings.id("dashed");

    let mut rules = rules_in_order(spec);
    rules.retain(|rule| rule.runs());
    let node_rules: Vec<&Rule> = rules.iter().copied().filter(|r| r.scope == "node").collect();
    let edge_rules: Vec<&Rule> = rules.iter().copied().filter(|r| r.scope == "edge").collect();

    // Classes share their superclasses; look at each name once.
    let mut icon_of: BTreeMap<&str, Option<&'static str>> = BTreeMap::new();
    // Many nodes assert the same classes; work out each distinct set's look once.
    let bases: Vec<Base> = prepared
        .resolutions
        .iter()
        .map(|resolution| {
            let mut base = Base {
                status: evaluated,
                color: default_node_color,
                border_color: neutral,
                shape: circle,
                icon: None,
                size: default_node_size,
                opacity: 1.0,
                label_attribute: None,
                fallback_to_id: false,
                hover_attributes: None,
                resolved_class: None,
                rule_applies: Vec::new(),
            };
            match resolution.primary_class.as_deref() {
                None => {
                    // Unknown or unclassed: say so; never guess a class from the data.
                    base.status = not_evaluated;
                    base.color = unknown_class_color;
                    base.border_color = unknown_class_color;
                }
                Some(primary) => {
                    base.resolved_class = Some(strings.id(primary));
                    if let Some(derived) = tree_palette.get(primary) {
                        base.color = strings.id(&derived.color);
                        base.border_color = strings.id(&derived.border_color);
                        base.shape = strings.id(derived.shape);
                    }
                    let inherited = inherited_style(&resolution.chain, spec.styles.classes.as_ref());
                    if let Some(c) = filled(&inherited.color) {
                        base.color = strings.id(&colors.resolve(c));
                    }
                    if let Some(c) = filled(&inherited.border_color) {
                        base.border_color = strings.id(&colors.resolve(c));
                    } else if filled(&inherited.color).is_some() {
                        // The automatic border is a shade of the automatic color.
                        base.border_color = strings.id(&palette::border_of(&strings.table[base.color as usize], theme));
                    }
                    if let Some(s) = filled(&inherited.shape) {
                        base.shape = strings.id(s);
                    }
                    let icon = match filled(&inherited.icon) {
                        Some(icon) => Some(icon).filter(|i| *i != icons::NONE),
                        None => resolution.chain.iter().find_map(|iri| {
                            *icon_of.entry(iri).or_insert_with(|| {
                                let class = index.class(iri)?;
                                icons::for_class(class.label.as_deref().unwrap_or(""), &class.iri)
                            })
                        }),
                    };
                    base.icon = icon.map(|i| strings.id(i));
                    if let Some(s) = inherited.size {
                        base.size = s;
                    }
                    if let Some(o) = inherited.opacity {
                        base.opacity = o;
                    }
                    base.label_attribute = inherited
                        .label_attribute
                        .clone()
                        .or_else(|| label_property(&index, &resolution.chain).map(str::to_string));
                    base.fallback_to_id = inherited.label_missing.as_deref() == Some("fallbackId");
                    base.hover_attributes = inherited.hover_info_attributes.clone();

                    // A proposed class is drawn fainter, so uncertainty is visible.
                    if resolution.is_proposed && resolution.min_confidence < 1.0 {
                        let floor = (round_half_up(resolution.min_confidence * 100.0) / 100.0).max(0.45);
                        base.opacity = base.opacity.min(floor);
                    }
                }
            }
            base.rule_applies = node_rules
                .iter()
                .map(|rule| match (filled(&rule.class), resolution.primary_class.as_deref()) {
                    (None, _) => true,
                    (Some(rule_class), Some(primary)) => index.is_subclass_of(primary, rule_class),
                    (Some(_), None) => false,
                })
                .collect();
            base
        })
        .collect();

    // Every edge between two nodes of the view counts at both of its ends, hidden or not.
    let size_by_degree = defaults.and_then(|d| d.node_size_by_degree);
    let mut degrees = vec![0u32; prepared.node_order.len()];
    if size_by_degree.is_some() {
        for (source, target) in &prepared.edge_ends {
            degrees[*source as usize] += 1;
            degrees[*target as usize] += 1;
        }
    }

    let mut diagnostics = Diagnostics::default();
    let mut nodes: Vec<NodeRow> = Vec::with_capacity(prepared.node_order.len());
    // For the legend: per class set, how many nodes are shown and hidden; per rule, how many it changed.
    let mut shown_of_set = vec![0u32; bases.len()];
    let mut hidden_of_set = vec![0u32; bases.len()];
    let mut class_node_of_set = vec![None; bases.len()];
    let mut node_rule_hits = vec![0u32; node_rules.len()];
    let mut edge_rule_hits = vec![0u32; edge_rules.len()];
    let mut legend = Legend::default();
    let mut unknown_classes: std::collections::BTreeSet<&str> = std::collections::BTreeSet::new();

    for (row, input_index) in prepared.node_order.iter().enumerate() {
        let node = &view.nodes[*input_index as usize];
        let set = prepared.class_set_of[row] as usize;
        let (base, resolution) = (&bases[set], &prepared.resolutions[set]);
        if resolution.ambiguous {
            diagnostics.ambiguous_precedence_node_count += 1;
        }
        if resolution.primary_class.is_none() {
            diagnostics.unknown_class_node_count += 1;
        }

        let mut status = base.status;
        let mut color = base.color;
        let mut border_color = base.border_color;
        let mut shape = base.shape;
        let mut icon = base.icon;
        let mut size = base.size;
        let mut opacity = base.opacity;
        let mut hidden = false;
        let mut label_attribute = base.label_attribute.as_deref();

        let mut saw_partial = false;
        for (rule_index, (rule, applies)) in node_rules.iter().zip(&base.rule_applies).enumerate() {
            if !applies {
                continue;
            }
            let property = rule.when.property.as_str();
            let state = attribute_state(node.attributes.as_ref(), node.attribute_state.as_ref(), property);
            if state == State::Partial {
                // Not yet loaded is not the same as absent or false.
                saw_partial = true;
                continue;
            }
            if state == State::Masked {
                // No rule judges it: what it would say of the value is withheld too.
                status = not_evaluated;
                continue;
            }
            if state == State::Null {
                if let Some(missing) = &rule.when.missing {
                    diagnostics.missing_policy_affected_count += 1;
                    match missing.policy.as_str() {
                        "hide" => {
                            hidden = true;
                            continue;
                        }
                        "notEvaluated" => {
                            status = not_evaluated;
                            continue;
                        }
                        _ => {}
                    }
                }
            }
            let raw = node.attributes.as_ref().and_then(|a| a.get(property));
            if eval_condition(raw, state, &rule.when) != Verdict::True {
                continue;
            }
            node_rule_hits[rule_index] += 1;

            let apply = &rule.apply;
            color = recolor(apply, color, &colors, &mut strings);
            if let Some(c) = filled(&apply.border_color) {
                border_color = strings.id(&colors.resolve(c));
            }
            if let Some(s) = filled(&apply.shape) {
                shape = strings.id(s);
            }
            if let Some(i) = filled(&apply.icon) {
                icon = Some(i).filter(|i| *i != icons::NONE).map(|i| strings.id(i));
            }
            if let Some(s) = apply.size {
                size = s;
            }
            if let Some(o) = apply.opacity {
                opacity = o;
            }
            if let Some(l) = filled(&apply.label_attribute) {
                label_attribute = Some(l);
            }
        }

        if let Some(by_degree) = size_by_degree {
            size *= by_degree.scale(degrees[row]);
        }

        if saw_partial {
            status = partial;
            diagnostics.partial_attribute_node_count += 1;
            opacity = opacity.min(0.7);
        }

        let label = caption(
            &node.label,
            node.attributes.as_ref(),
            node.attribute_state.as_ref(),
            label_attribute,
            base.fallback_to_id,
            &node.id,
        );

        let mut hover_info: Vec<HoverRow> = Vec::new();
        for property in base.hover_attributes.iter().flatten() {
            let value = node.attributes.as_ref().and_then(|a| a.get(property)).filter(|value| !value.is_null());
            let state = attribute_state(node.attributes.as_ref(), node.attribute_state.as_ref(), property);
            if let (Some(value), true) = (value, ![State::Null, State::Masked].contains(&state)) {
                if hover_info.iter().all(|row| row.property != *property) {
                    let state = (state == State::Partial).then_some("partial");
                    hover_info.push(HoverRow { property: property.clone(), value: value.clone(), state });
                }
            }
        }

        if resolution.primary_class.as_deref() == Some(node.id.as_str()) {
            class_node_of_set[set] = Some(if hidden { "hidden" } else { "shown" });
        } else if resolution.primary_class.is_some() {
            let tally = if hidden { &mut hidden_of_set } else { &mut shown_of_set };
            tally[set] += 1;
        } else {
            let asserted = node_classes(node);
            let entry = if asserted.is_empty() {
                (&mut legend.no_class.count, &mut legend.no_class.hidden_count)
            } else {
                unknown_classes.extend(asserted);
                (&mut legend.unknown_class.count, &mut legend.unknown_class.hidden_count)
            };
            *(if hidden { entry.1 } else { entry.0 }) += 1;
        }

        let point = positions.get(row).copied().unwrap_or(Point { x: 0.0, y: 0.0 });
        nodes.push(NodeRow {
            color,
            border_color,
            shape,
            icon,
            size,
            opacity,
            hidden,
            label: strings.id(&label),
            hover_info,
            resolved_class: base.resolved_class,
            status,
            is_proposed: resolution.is_proposed,
            confidence: resolution.min_confidence,
            x: point.x,
            y: point.y,
        });
    }

    let mut relationships: BTreeMap<Option<&str>, LegendRelationship> = BTreeMap::new();
    let mut edges: Vec<EdgeRow> = Vec::with_capacity(prepared.edge_order.len());
    for (row, input_index) in prepared.edge_order.iter().enumerate() {
        let edge = &view.edges[*input_index as usize];
        let (source, target) = prepared.edge_ends[row];
        let mut hidden = nodes[source as usize].hidden || nodes[target as usize].hidden;
        let mut color = default_edge_color;
        let mut width = default_edge_width;
        let mut line_style = if edge.synthetic == Some(true) { dashed } else { solid };
        let mut opacity = 1.0f64;
        let mut status = evaluated;
        let mut saw_partial = false;
        let mut label_attribute: Option<&str> = None;
        let property = filled(&edge.property);

        let relationship = property.and_then(|p| spec.styles.relationships.as_ref().and_then(|r| r.get(p)));
        let arrow = relationship.and_then(|style| filled(&style.arrow)).filter(|arrow| *arrow != "target");
        if let Some(style) = relationship {
            if let Some(c) = filled(&style.color) {
                color = strings.id(&colors.resolve(c));
            }
            if let Some(w) = style.width {
                width = w;
            }
            if let Some(l) = filled(&style.line_style) {
                line_style = strings.id(l);
            }
            if let Some(o) = style.opacity {
                opacity = o;
            }
            label_attribute = style.label_attribute.as_deref();
        }
        // The relationship's look before any rule, and before a synthetic edge is dashed.
        let in_legend = relationships.entry(property).or_insert_with(|| LegendRelationship {
            property: property.map(str::to_string),
            color: strings.table[color as usize].clone(),
            width,
            line_style: relationship.and_then(|s| filled(&s.line_style)).unwrap_or("solid").to_string(),
            arrow: arrow.map(str::to_string),
            opacity,
            count: 0,
            hidden_count: 0,
        });

        for (rule_index, rule) in edge_rules.iter().enumerate() {
            if let Some(rule_class) = filled(&rule.class) {
                if edge.property.as_deref() != Some(rule_class) {
                    continue;
                }
            }
            let name = rule.when.property.as_str();
            let state = attribute_state(edge.attributes.as_ref(), edge.attribute_state.as_ref(), name);
            if state == State::Partial {
                saw_partial = true;
                opacity = opacity.min(0.65);
                continue;
            }
            if state == State::Masked {
                status = not_evaluated;
                continue;
            }
            if state == State::Null {
                if let Some(missing) = &rule.when.missing {
                    diagnostics.missing_policy_affected_count += 1;
                    match missing.policy.as_str() {
                        "hide" => {
                            hidden = true;
                            continue;
                        }
                        "notEvaluated" => {
                            status = not_evaluated;
                            continue;
                        }
                        _ => {}
                    }
                }
            }
            let raw = edge.attributes.as_ref().and_then(|a| a.get(name));
            if eval_condition(raw, state, &rule.when) != Verdict::True {
                continue;
            }
            edge_rule_hits[rule_index] += 1;
            let apply = &rule.apply;
            color = recolor(apply, color, &colors, &mut strings);
            if let Some(w) = apply.width {
                width = w;
            }
            if let Some(l) = filled(&apply.line_style) {
                line_style = strings.id(l);
            }
            if let Some(o) = apply.opacity {
                opacity = o;
            }
            if let Some(l) = filled(&apply.label_attribute) {
                label_attribute = Some(l);
            }
        }

        if saw_partial {
            status = partial;
        }

        let fallback = edge.label.as_deref().or(edge.property.as_deref()).unwrap_or("");
        let label = caption(
            fallback,
            edge.attributes.as_ref(),
            edge.attribute_state.as_ref(),
            label_attribute,
            false,
            &edge.id,
        );
        *(if hidden { &mut in_legend.hidden_count } else { &mut in_legend.count }) += 1;
        let arrow = arrow.map(|arrow| strings.id(arrow));
        edges.push(EdgeRow { color, width, line_style, arrow, opacity, hidden, label: strings.id(&label), status });
    }

    // Several class sets can share a primary class; they share its look too, so add them up.
    let mut classes: BTreeMap<&str, LegendClass> = BTreeMap::new();
    for (set, (base, resolution)) in bases.iter().zip(&prepared.resolutions).enumerate() {
        let Some(primary) = resolution.primary_class.as_deref() else { continue };
        if shown_of_set[set] + hidden_of_set[set] == 0 && class_node_of_set[set].is_none() {
            continue;
        }
        let entry = classes.entry(primary).or_insert_with(|| LegendClass {
            class: primary.to_string(),
            color: strings.table[base.color as usize].clone(),
            border_color: strings.table[base.border_color as usize].clone(),
            shape: strings.table[base.shape as usize].clone(),
            icon: base.icon.map(|i| strings.table[i as usize].clone()),
            opacity: base.opacity,
            is_proposed: resolution.is_proposed,
            confidence: resolution.min_confidence,
            count: 0,
            hidden_count: 0,
            class_node: None,
        });
        entry.count += shown_of_set[set];
        entry.hidden_count += hidden_of_set[set];
        entry.class_node = entry.class_node.or(class_node_of_set[set]);
    }
    legend.classes = classes.into_values().collect();
    legend.unknown_class.color = strings.table[unknown_class_color as usize].clone();
    legend.unknown_class.classes = unknown_classes.into_iter().map(str::to_string).collect();
    legend.no_class.color = legend.unknown_class.color.clone();
    legend.relationships = relationships.into_values().collect();
    let applied = |rule: &Rule, hits: u32| {
        let color = rule.apply.shown_color(&colors);
        let icon = filled(&rule.apply.icon).filter(|i| *i != icons::NONE && rule.scope == "node").map(str::to_string);
        LegendRule {
            id: rule.id.clone(),
            label: rule.label.clone(),
            scope: rule.scope.clone(),
            count: hits,
            color,
            icon,
        }
    };
    legend.rules = node_rules
        .iter()
        .zip(&node_rule_hits)
        .chain(edge_rules.iter().zip(&edge_rule_hits))
        .filter(|(_, hits)| **hits > 0)
        .map(|(rule, hits)| applied(rule, *hits))
        .collect();

    Ok(Rows {
        spec_id: spec.id.clone(),
        theme: theme.name(),
        abstraction_level,
        strings: strings.table,
        nodes,
        edges,
        diagnostics,
        legend,
    })
}

// ---------------------------------------------------------------------------------------
// The two shapes of the answer
// ---------------------------------------------------------------------------------------

/// The answer as columns: one array per field, each as long as the node (or edge) list and in
/// canonical order. Text fields are numbers into `strings`; -1 means none. Ids are not
/// repeated: `nodeOrder` and `edgeOrder` say which input node or edge each position is.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Columns {
    pub spec_id: String,
    pub theme: &'static str,
    pub abstraction_level: String,
    pub diagnostics: Diagnostics,
    pub strings: Vec<String>,
    /// Left out when the caller already holds the order (a session returns it on open).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_order: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edge_order: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dropped_edges: Option<u32>,
    pub nodes: NodeColumns,
    pub edges: EdgeColumns,
    pub legend: Legend,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeColumns {
    pub color: Vec<u32>,
    pub border_color: Vec<u32>,
    pub shape: Vec<u32>,
    pub icon: Vec<i64>,
    pub size: Vec<f64>,
    pub opacity: Vec<f64>,
    pub hidden: Vec<u8>,
    pub label: Vec<u32>,
    /// Left out when no node has any hover information.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hover_info: Option<Vec<Vec<HoverRow>>>,
    pub resolved_class: Vec<i64>,
    pub status: Vec<u32>,
    pub is_proposed: Vec<u8>,
    pub confidence: Vec<f64>,
    pub x: Vec<f64>,
    pub y: Vec<f64>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeColumns {
    pub color: Vec<u32>,
    pub width: Vec<f64>,
    pub line_style: Vec<u32>,
    /// -1 for a head at the target. Left out when every edge has that.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arrow: Option<Vec<i64>>,
    pub opacity: Vec<f64>,
    pub hidden: Vec<u8>,
    pub label: Vec<u32>,
    pub status: Vec<u32>,
}

impl Rows {
    /// One object per node and per edge, keyed by id: the shape `@cgv/core` returns today.
    pub fn into_state(self, view: &View, prepared: &Prepared) -> ResolvedVisualState {
        let text = |id: u32| self.strings[id as usize].clone();
        let mut nodes = BTreeMap::new();
        for (row, input_index) in self.nodes.into_iter().zip(&prepared.node_order) {
            let id = &view.nodes[*input_index as usize].id;
            nodes.insert(
                id.clone(),
                ResolvedNode {
                    id: id.clone(),
                    color: text(row.color),
                    border_color: text(row.border_color),
                    shape: text(row.shape),
                    icon: row.icon.map(text),
                    size: row.size,
                    opacity: row.opacity,
                    hidden: row.hidden,
                    label: text(row.label),
                    hover_info: row.hover_info,
                    resolved_class: row.resolved_class.map(text),
                    status: text(row.status),
                    is_proposed: row.is_proposed,
                    confidence: row.confidence,
                    x: row.x,
                    y: row.y,
                },
            );
        }
        let mut edges = BTreeMap::new();
        for (row, input_index) in self.edges.into_iter().zip(&prepared.edge_order) {
            let edge = &view.edges[*input_index as usize];
            edges.insert(
                edge.id.clone(),
                ResolvedEdge {
                    id: edge.id.clone(),
                    source: edge.source.clone(),
                    target: edge.target.clone(),
                    color: text(row.color),
                    width: row.width,
                    line_style: text(row.line_style),
                    arrow: row.arrow.map(text),
                    opacity: row.opacity,
                    hidden: row.hidden,
                    label: text(row.label),
                    status: text(row.status),
                },
            );
        }
        ResolvedVisualState {
            spec_id: self.spec_id,
            theme: self.theme,
            abstraction_level: self.abstraction_level,
            nodes,
            edges,
            diagnostics: self.diagnostics,
            legend: self.legend,
        }
    }

    /// Pass `order` to include which input node and edge each position is.
    pub fn into_columns(self, order: Option<&Prepared>) -> Columns {
        let none = |id: Option<u32>| id.map_or(-1, i64::from);
        let mut nodes = NodeColumns::default();
        let any_hover = self.nodes.iter().any(|n| !n.hover_info.is_empty());
        let mut hover = Vec::new();
        for n in self.nodes {
            nodes.color.push(n.color);
            nodes.border_color.push(n.border_color);
            nodes.shape.push(n.shape);
            nodes.icon.push(none(n.icon));
            nodes.size.push(n.size);
            nodes.opacity.push(n.opacity);
            nodes.hidden.push(u8::from(n.hidden));
            nodes.label.push(n.label);
            if any_hover {
                hover.push(n.hover_info);
            }
            nodes.resolved_class.push(none(n.resolved_class));
            nodes.status.push(n.status);
            nodes.is_proposed.push(u8::from(n.is_proposed));
            nodes.confidence.push(n.confidence);
            nodes.x.push(n.x);
            nodes.y.push(n.y);
        }
        nodes.hover_info = any_hover.then_some(hover);

        let mut edges = EdgeColumns::default();
        edges.arrow =
            self.edges.iter().any(|e| e.arrow.is_some()).then(|| self.edges.iter().map(|e| none(e.arrow)).collect());
        for e in self.edges {
            edges.color.push(e.color);
            edges.width.push(e.width);
            edges.line_style.push(e.line_style);
            edges.opacity.push(e.opacity);
            edges.hidden.push(u8::from(e.hidden));
            edges.label.push(e.label);
            edges.status.push(e.status);
        }
        Columns {
            spec_id: self.spec_id,
            theme: self.theme,
            abstraction_level: self.abstraction_level,
            diagnostics: self.diagnostics,
            strings: self.strings,
            node_order: order.map(|p| p.node_order.clone()),
            edge_order: order.map(|p| p.edge_order.clone()),
            dropped_edges: order.map(|p| p.dropped_edges),
            nodes,
            edges,
            legend: self.legend,
        }
    }
}

/// Resolves a graph in one call, with nothing kept afterwards.
pub fn resolve_once(
    spec: &Spec,
    view: &View,
    ontology: &Ontology,
    options: &Options,
) -> Result<(Rows, Prepared), String> {
    let prepared = Prepared::new(view, ontology);
    let positions = match &options.frozen_positions {
        Some(frozen) => prepared.positions_from(view, frozen),
        None => {
            let (algorithm, seed) = layout_choice(spec)?;
            prepared.layout(view, algorithm, seed)
        }
    };
    let rows = resolve_rows(spec, view, ontology, &prepared, &positions, options.theme.as_deref())?;
    Ok((rows, prepared))
}

pub fn resolve_visual_state(
    spec: &Spec,
    view: &View,
    ontology: &Ontology,
    options: &Options,
) -> Result<ResolvedVisualState, String> {
    let (rows, prepared) = resolve_once(spec, view, ontology, options)?;
    Ok(rows.into_state(view, &prepared))
}
