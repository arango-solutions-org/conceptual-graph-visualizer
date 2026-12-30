//! Themes, the look that an ontology carries, and the layers of a look (`CGV-FR-15`, `CGV-FR-16`).
//!
//! A look is made of layers: what the host sets, what the ontology carries, the theme, and unsaved
//! edits. `layer_specs` folds them into one display spec that draws the same picture, so that the
//! resolver, the validator and every host go on with an ordinary spec. A saved theme is folded in
//! the same way.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::ontology::{Ontology, OntologyIndex};
use crate::resolve::run_order;
use crate::validate::{diag, join, validate_spec, Diagnostic, CONDITION_VALUE};

const THEME_VERSION: &str = "1.0";

/// What a layer calls the ids of the earlier rules that it takes out.
const WITHOUT_RULES: &str = "withoutRules";
/// What a layer calls the ids of rules, its own and earlier ones, in the order they are to run.
const RULE_ORDER: &str = "ruleOrder";

type Object = Map<String, Value>;

// ---------------------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------------------

/// One spec that looks as the layers do, the first of which lies at the bottom.
///
/// For each setting of a class the last layer that has it wins, on the class or on one above it. How
/// specific the class is decides only within a layer. Rules run layer by layer, and one with the id
/// of an earlier rule replaces it in its place. A layer can take earlier rules out, whose ids `withoutRules`
/// lists. With `ruleOrder`, a list of ids, its rules can run among the earlier ones: those listed run in that
/// order, any other after the one that it came after, and a new one comes last.
/// Neither is part of the result. Of anything else, the last layer that has it wins.
pub fn layer_specs(layers: &[Value], ontology: &Ontology) -> Result<Value, String> {
    let index = OntologyIndex::new(ontology);
    let mut specs = layers.iter().enumerate().map(|(i, layer)| {
        layer.as_object().ok_or_else(|| format!("layer {i} is not an object")).and_then(|spec| {
            for path in ["/palette", "/palette/semantic", "/styles", "/styles/defaults", "/styles/relationships"] {
                object_at(layer, path).map_err(|e| format!("layer {i}: {e}"))?;
            }
            for (iri, style) in object_at(layer, "/styles/classes")?.into_iter().flatten() {
                style.as_object().ok_or_else(|| format!("layer {i}: the style of class \"{iri}\" is not an object"))?;
            }
            for path in ["/styles/rules", "/withoutRules", "/ruleOrder"] {
                if !matches!(layer.pointer(path), None | Some(Value::Null | Value::Array(_))) {
                    return Err(format!("layer {i}: {path} is not a list"));
                }
            }
            Ok(spec)
        })
    });
    let mut spec = specs.next().ok_or("there are no layers")??.clone();
    for name in [WITHOUT_RULES, RULE_ORDER] {
        spec.remove(name);
    }
    for later in specs {
        spec = fold(&spec, later?, &index);
    }
    Ok(Value::Object(spec))
}

fn object_at<'a>(value: &'a Value, path: &str) -> Result<Option<&'a Object>, String> {
    match value.pointer(path) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Object(map)) => Ok(Some(map)),
        Some(_) => Err(format!("{path} is not an object")),
    }
}

fn part(of: &Object, name: &str) -> Object {
    of.get(name).and_then(Value::as_object).cloned().unwrap_or_default()
}

fn fold(earlier: &Object, later: &Object, index: &OntologyIndex) -> Object {
    let mut spec = earlier.clone();
    let (under, over) = (part(earlier, "styles"), part(later, "styles"));
    lay(&mut spec, later, &|name| !["palette", "styles", WITHOUT_RULES, RULE_ORDER].contains(&name), false);
    let mut palette = part(earlier, "palette");
    lay(&mut palette, &part(later, "palette"), &|_| true, true);
    let mut styles = under.clone();
    let put = |into: &mut Object, name: &str, value: Value, said: bool| {
        if said {
            into.insert(name.to_string(), value);
        }
    };
    let said = |name: &str| under.contains_key(name) || over.contains_key(name);
    for (name, each) in [("defaults", false), ("relationships", true)] {
        let mut merged = part(&under, name);
        lay(&mut merged, &part(&over, name), &|_| true, each);
        put(&mut styles, name, merged.into(), said(name));
    }
    let classes = fold_classes(&part(&under, "classes"), &part(&over, "classes"), index);
    put(&mut styles, "classes", classes.into(), said("classes"));
    put(&mut styles, "rules", fold_rules(under.get("rules"), later), said("rules"));
    let had = |name: &str| earlier.contains_key(name) || later.contains_key(name);
    put(&mut spec, "palette", palette.into(), had("palette"));
    put(&mut spec, "styles", styles.into(), had("styles"));
    spec
}

/// Puts the settings of `from` over those of `into`. With `each`, two objects of one name are laid
/// over each other, and do not replace each other.
fn lay(into: &mut Object, from: &Object, which: &dyn Fn(&str) -> bool, each: bool) {
    for (name, value) in from.iter().filter(|(name, value)| which(name) && !value.is_null()) {
        match (into.get_mut(name), value) {
            (Some(Value::Object(under)), Value::Object(over)) if each => lay(under, over, &|_| true, false),
            _ => {
                into.insert(name.clone(), value.clone());
            }
        }
    }
}

/// Whether a class style has this setting, as `inherited_style` sees it.
fn is_set(field: &str, value: &Value) -> bool {
    !(value.is_null() || field == "icon" && value.as_str() == Some(""))
}

/// The setting that a class gets from the styles, and the class that has it: its own, or that of the
/// nearest class above.
pub(crate) fn inherited<'a, 'b>(styles: &'a Object, chain: &'b [String], field: &str) -> Option<(&'b str, &'a Value)> {
    chain.iter().find_map(|iri| {
        styles.get(iri)?.get(field).filter(|value| is_set(field, value)).map(|value| (iri.as_str(), value))
    })
}

fn inherited_value<'a>(styles: &'a Object, chain: &[String], field: &str) -> Option<&'a Value> {
    inherited(styles, chain, field).map(|(_, value)| value)
}

fn fold_classes(earlier: &Object, later: &Object, index: &OntologyIndex) -> Object {
    let chain = |iri: &str| index.resolve_effective_class(&[iri]).chain;
    let mut styles = Object::new();
    let mut fields: BTreeSet<&str> = BTreeSet::new();
    let settings = |style: &'_ Value| style.as_object().cloned().unwrap_or_default();
    for (iri, style) in earlier {
        // What a later layer sets on the class or above it wins over this.
        let above = chain(iri);
        let mut kept = settings(style);
        kept.retain(|field, value| is_set(field, value) && inherited(later, &above, field).is_none());
        styles.insert(iri.clone(), kept.into());
    }
    for (iri, style) in later {
        let mut over = settings(style);
        over.retain(|field, value| is_set(field, value));
        match styles.get_mut(iri) {
            Some(Value::Object(under)) => under.extend(over),
            _ => {
                styles.insert(iri.clone(), over.into());
            }
        }
    }
    for style in earlier.values().chain(later.values()).filter_map(Value::as_object) {
        fields.extend(style.keys().map(String::as_str));
    }

    // Below a class with several parents, one parent's style from an earlier layer can be nearer than
    // another's from a later one. Such a class is told outright what it gets.
    if !earlier.is_empty() && !later.is_empty() {
        for iri in below_several_parents(index) {
            let above = chain(iri);
            for field in &fields {
                let wanted = inherited_value(later, &above, field).or_else(|| inherited_value(earlier, &above, field));
                if inherited_value(&styles, &above, field) == wanted {
                    continue;
                }
                if let (Some(value), Some(own)) =
                    (wanted, styles.entry(iri).or_insert_with(|| json!({})).as_object_mut())
                {
                    own.insert((*field).to_string(), value.clone());
                }
            }
        }
    }
    styles.retain(|_, style| style.as_object().is_some_and(|style| !style.is_empty()));
    styles
}

/// The classes with several parents, themselves or somewhere above, each after those above it.
fn below_several_parents<'a>(index: &OntologyIndex<'a>) -> Vec<&'a str> {
    let mut all: Vec<&str> = index.ontology.classes.iter().map(|class| class.iri.as_str()).collect();
    all.sort_by_key(|iri| (index.depth(iri), *iri));
    all.dedup();
    let mut found: BTreeSet<&str> = BTreeSet::new();
    all.retain(|iri| {
        let parents = index.parent_edges(iri);
        let is = parents.len() > 1 || parents.iter().any(|edge| found.contains(edge.super_class.as_str()));
        is && found.insert(iri)
    });
    all
}

fn fold_rules(earlier: Option<&Value>, layer: &Object) -> Value {
    fn id(rule: &Value) -> &str {
        rule.get("id").and_then(Value::as_str).unwrap_or("")
    }
    fn key(rule: &Value) -> (f64, &str) {
        (rule.get("priority").and_then(Value::as_f64).unwrap_or(crate::resolve::DEFAULT_PRIORITY), id(rule))
    }
    fn number(mut rules: Vec<Value>) -> Value {
        for (i, rule) in rules.iter_mut().enumerate() {
            if let Some(rule) = rule.as_object_mut() {
                rule.insert("priority".into(), (i + 1).into());
            }
        }
        rules.into()
    }
    let list = |rules: Option<&Value>| rules.and_then(Value::as_array).cloned().unwrap_or_default();
    let ids = |name: &str| layer.get(name).and_then(Value::as_array).map(|ids| ids.iter().filter_map(Value::as_str));
    let order = |a: &Value, b: &Value| run_order(key(a), key(b));
    let (mut earlier, mut later) = (list(earlier), list(layer.get("styles").and_then(|styles| styles.get("rules"))));
    let gone: BTreeSet<&str> = ids(WITHOUT_RULES).into_iter().flatten().collect();
    earlier.retain(|rule| id(rule).is_empty() || !gone.contains(id(rule)));

    if let Some(wanted) = ids(RULE_ORDER) {
        earlier.sort_by(order);
        later.sort_by(order);
        // A changed rule stays where it was, and a new one comes last, unless the order says otherwise.
        for rule in later {
            match earlier.iter_mut().find(|each| !id(&rule).is_empty() && id(each) == id(&rule)) {
                Some(place) => *place = rule,
                None => earlier.push(rule),
            }
        }
        let mut places: BTreeMap<&str, usize> = BTreeMap::new();
        for (i, id) in wanted.enumerate() {
            places.entry(id).or_insert(i + 1);
        }
        // One that the order does not name goes with the rule before it.
        let mut place = 0;
        let mut placed: Vec<(usize, Value)> = Vec::new();
        for rule in earlier {
            place = places.get(id(&rule)).copied().unwrap_or(place);
            placed.push((place, rule));
        }
        placed.sort_by_key(|(place, _)| *place);
        return number(placed.into_iter().map(|(_, rule)| rule).collect());
    }

    // Were it to run with the rules of this layer, a rule that is changed in a theme would win over
    // others that it did not win over before.
    later.retain(|rule| {
        let place = earlier.iter_mut().find(|each| !id(rule).is_empty() && id(each) == id(rule));
        let Some(place) = place else { return true };
        let priority = place.get("priority").cloned();
        *place = rule.clone();
        if let Some(rule) = place.as_object_mut() {
            rule.remove("priority");
            rule.extend(priority.map(|priority| ("priority".to_string(), priority)));
        }
        false
    });
    let last = earlier.iter().max_by(|a, b| order(a, b));
    let first = later.iter().min_by(|a, b| order(a, b));
    let in_turn = match (last, first) {
        (Some(last), Some(first)) => order(last, first) != Ordering::Greater,
        _ => true,
    };
    if in_turn {
        earlier.append(&mut later);
        return earlier.into();
    }
    // Their priorities would mix the layers, so number them in the order they run.
    earlier.sort_by(order);
    later.sort_by(order);
    earlier.append(&mut later);
    number(earlier)
}

// ---------------------------------------------------------------------------------------
// Opening a theme
// ---------------------------------------------------------------------------------------

/// A saved query as it is kept (`CGV-FR-13`): the IRI of an ontology query template, and its Turtle.
#[derive(Debug, Serialize)]
pub struct ThemeQuery {
    pub iri: String,
    pub turtle: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedTheme {
    /// What to draw with, or none if there are errors.
    pub spec: Option<Value>,
    /// The saved queries of a theme that can be used. What is in their Turtle is not looked at here.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub queries: Vec<ThemeQuery>,
    /// Parts that this ontology has no place for. The rest is in `spec`, and the theme still has all.
    pub set_aside: Vec<Diagnostic>,
    pub errors: Vec<Diagnostic>,
    pub warnings: Vec<Diagnostic>,
}

/// The validator's errors that come from the ontology and not from the spec itself.
const MISFITS: [&str; 4] = ["UNKNOWN_CLASS", "UNKNOWN_PROPERTY", "DOMAIN_MISMATCH", "MISSING_NULL_POLICY"];
/// The validator lists so many errors at a time. A theme with more misfits than these is for
/// something else.
const ROUNDS: usize = 5;

/// The first names of a path: `/styles/rules/2` for three of `/styles/rules/2/when/property`.
fn first(names: usize, path: &str) -> &str {
    path.match_indices('/').nth(names).map_or(path, |(end, _)| &path[..end])
}

/// The class style or the rule that a path of a spec leads into: `/styles/rules/2` of
/// `/styles/rules/2/when/property`. Another path is a part by itself.
fn part_of(path: &str) -> &str {
    if !path.starts_with("/styles/rules/") && !path.starts_with("/styles/classes/") {
        return path;
    }
    first(3, path)
}

/// Where a path of the spec that is left leads to in the theme. `places` are its rules' in there.
fn place_in_theme(path: &str, places: &[usize]) -> String {
    let part = part_of(path);
    let place = part.strip_prefix("/styles/rules/").and_then(|at| places.get(at.parse::<usize>().ok()?));
    match place {
        Some(place) => format!("/spec/styles/rules/{place}{}", &path[part.len()..]),
        None => format!("/spec{path}"),
    }
}

/// Takes out the properties to show that the ontology lacks. A label would be empty, or an id, while
/// the ontology may name a property of its own for it. What relationships have is often not in the
/// ontology at all, so theirs are left.
fn take_unknown_names(spec: &mut Value, ontology: &Ontology, places: &[usize]) -> Vec<Diagnostic> {
    let of_classes = ontology
        .classes
        .iter()
        .flat_map(|class| class.label_property.iter().chain(&class.key_fields))
        .map(String::as_str);
    let known: BTreeSet<&str> = ontology.properties.iter().map(|p| p.iri.as_str()).chain(of_classes).collect();
    let mut gone = Vec::new();
    let mut is_gone = |value: &Value, path: String| {
        let Some(name) = value.as_str().filter(|name| !name.is_empty() && !known.contains(name)) else { return false };
        let message = format!("Property \"{name}\" is not declared in the ontology.");
        gone.push(diag(place_in_theme(&path, places), "UNKNOWN_PROPERTY", message, None));
        true
    };
    let mut check = |style: &mut Object, path: &str| {
        if style.get("labelAttribute").is_some_and(|value| is_gone(value, join(path, "labelAttribute"))) {
            style.remove("labelAttribute");
        }
        if let Some(Value::Array(shown)) = style.get_mut("hoverInfoAttributes") {
            let path = join(path, "hoverInfoAttributes");
            let mut at = 0..;
            let all = shown.len();
            shown.retain(|value| !is_gone(value, format!("{path}/{}", at.next().unwrap_or(0))));
            // An empty list would hide what the class above shows.
            if shown.is_empty() && all > 0 {
                style.remove("hoverInfoAttributes");
            }
        }
    };
    if let Some(Value::Object(styles)) = spec.pointer_mut("/styles/classes") {
        for (iri, style) in styles.iter_mut() {
            if let Some(style) = style.as_object_mut() {
                check(style, &join("/styles/classes", iri));
            }
        }
    }
    if let Some(Value::Array(rules)) = spec.pointer_mut("/styles/rules") {
        for (i, rule) in rules.iter_mut().enumerate() {
            if rule.get("scope").and_then(Value::as_str) != Some("edge") {
                if let Some(apply) = rule.get_mut("apply").and_then(Value::as_object_mut) {
                    check(apply, &format!("/styles/rules/{i}/apply"));
                }
            }
        }
    }
    gone
}

/// The saved queries in a theme. One that is none, or that has the IRI of an earlier one, is set aside.
fn take_queries(queries: Option<&Value>, set_aside: &mut Vec<Diagnostic>) -> Vec<ThemeQuery> {
    let mut found: Vec<ThemeQuery> = Vec::new();
    let mut aside = |path: String, message: &str| {
        set_aside.push(diag(path, "THEME_QUERY", message.into(), None));
    };
    let all = match queries {
        None | Some(Value::Null) => return found,
        Some(Value::Array(all)) => all,
        Some(_) => {
            aside("/queries".into(), "The saved queries of this theme are not a list.");
            return found;
        }
    };
    for (i, query) in all.iter().enumerate() {
        let text = |name: &str| query.get(name).and_then(Value::as_str).filter(|text| !text.is_empty());
        match (text("iri"), text("turtle")) {
            (Some(iri), Some(_)) if found.iter().any(|each| each.iri == iri) => {
                aside(format!("/queries/{i}"), "Another saved query of this theme has the same \"iri\".");
            }
            (Some(iri), Some(turtle)) => found.push(ThemeQuery { iri: iri.into(), turtle: turtle.into() }),
            _ => aside(format!("/queries/{i}"), "A saved query has an \"iri\" and a \"turtle\"."),
        }
    }
    found
}

/// Turns off what the ontology now has under these ids. A theme has a copy of a rule that it turns off. When
/// the ontology changes the rule, the copy may not fit any more, and the rule is still to be off.
fn turn_off(spec: &mut Value, ids: &BTreeSet<String>, ontology: &Ontology) {
    if ids.is_empty() {
        return;
    }
    let Some(Value::Array(rules)) = spec.pointer_mut("/styles/rules") else { return };
    let carried = ontology_look(ontology).layer;
    for rule in carried.pointer("/styles/rules").and_then(Value::as_array).into_iter().flatten() {
        if let (Some(id), Some(own)) = (rule["id"].as_str(), rule.as_object()) {
            if ids.contains(id) && rules.iter().all(|each| each["id"] != id) {
                let mut own = own.clone();
                own.insert("enabled".into(), false.into());
                rules.push(own.into());
            }
        }
    }
}

/// Checks a theme against an ontology that need not be the version it was made for.
pub fn open_theme(theme: &Value, ontology: &Ontology) -> OpenedTheme {
    let mut opened = OpenedTheme {
        spec: None,
        queries: Vec::new(),
        set_aside: Vec::new(),
        errors: Vec::new(),
        warnings: Vec::new(),
    };
    let Some(parts) = theme.as_object() else {
        opened.errors.push(diag(String::new(), "INVALID_ROOT", "A theme must be a JSON object.".into(), None));
        return opened;
    };
    if theme.get("themeVersion").and_then(Value::as_str) != Some(THEME_VERSION) {
        let message = if parts.contains_key("themeVersion") {
            "This version of a theme cannot be read."
        } else {
            "This is not a theme. It does not say its \"themeVersion\"."
        };
        let suggestion = format!("Set \"themeVersion\": \"{THEME_VERSION}\".");
        opened.errors.push(diag("/themeVersion".into(), "INVALID_VERSION", message.into(), Some(suggestion)));
        return opened;
    }
    for name in parts.keys().filter(|name| !["themeVersion", "spec", "queries"].contains(&name.as_str())) {
        let message = format!("\"{name}\" is not known to this version. Nothing in it acts on it.");
        opened.warnings.push(diag(join("", name), "UNKNOWN_THEME_PART", message, None));
    }

    let mut spec = parts.get("spec").cloned().unwrap_or(Value::Null);
    if spec.as_object_mut().and_then(|spec| spec.remove("layout")).is_some() {
        let message = "A theme has no layout. Nodes keep their places.";
        opened.set_aside.push(diag("/spec/layout".into(), "THEME_LAYOUT", message.into(), None));
    }
    let made_for = spec.pointer("/ontologyRef/ontology_id").and_then(Value::as_str);
    if let Some(other) = made_for.filter(|id| *id != ontology.reference.ontology_id) {
        let message = format!("This theme was made for the ontology \"{other}\".");
        opened.warnings.push(diag("/spec/ontologyRef".into(), "OTHER_ONTOLOGY", message, None));
    }

    // The place that each remaining rule has in the theme.
    let mut places: Vec<usize> =
        (0..spec.pointer("/styles/rules").and_then(Value::as_array).map_or(0, Vec::len)).collect();
    let mut result = validate_spec(&spec, Some(ontology));
    // The rules that the theme turns off and that do not fit.
    let mut off: BTreeSet<String> = BTreeSet::new();
    for _ in 0..ROUNDS {
        let mut gone: BTreeSet<String> = BTreeSet::new();
        let (misfits, wrong): (Vec<_>, Vec<_>) =
            result.errors.iter().partition(|error| MISFITS.contains(&error.code.as_str()));
        // A part with another error as well is an error, or that one would go unseen.
        let wrong: BTreeSet<&str> = wrong.iter().map(|error| part_of(&error.path)).collect();
        for error in misfits.into_iter().filter(|error| !wrong.contains(part_of(&error.path))) {
            let rule = spec.pointer(part_of(&error.path)).filter(|_| error.path.starts_with("/styles/rules/"));
            if let Some(id) = rule.filter(|rule| rule["enabled"] == false).and_then(|rule| rule["id"].as_str()) {
                off.insert(id.to_string());
            }
            gone.insert(part_of(&error.path).to_string());
            opened.set_aside.push(Diagnostic { path: place_in_theme(&error.path, &places), ..error.clone() });
        }
        if gone.is_empty() {
            break;
        }
        remove_parts(&mut spec, &gone, &mut places);
        result = validate_spec(&spec, Some(ontology));
    }
    opened.set_aside.extend(take_unknown_names(&mut spec, ontology, &places));
    turn_off(&mut spec, &off, ontology);
    opened.queries = take_queries(parts.get("queries"), &mut opened.set_aside);
    opened.set_aside.sort();

    let of_theme = |found: Vec<Diagnostic>| {
        found.into_iter().map(|each| Diagnostic { path: place_in_theme(&each.path, &places), ..each })
    };
    opened.errors.extend(of_theme(result.errors));
    opened.warnings.extend(of_theme(result.warnings));
    opened.spec = opened.errors.is_empty().then_some(spec);
    if opened.spec.is_none() {
        opened.queries.clear();
    }
    opened
}

// ---------------------------------------------------------------------------------------
// What the ontology carries
// ---------------------------------------------------------------------------------------

/// The parts of a look that an ontology can carry (`CGV-FR-15`).
const CARRIED: [&str; 3] = ["classes", "relationships", "rules"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OntologyLook {
    /// The layer below the theme.
    pub layer: Value,
    /// What cannot be used, by its place in the ontology model. The rest is in `layer`.
    pub set_aside: Vec<Diagnostic>,
    pub warnings: Vec<Diagnostic>,
}

/// The look that an ontology carries, as a layer. Whoever reads a graph can seldom mend its ontology, so
/// nothing in it is an error: a rule or a setting that cannot be used is set aside, and the rest is used.
pub fn ontology_look(ontology: &Ontology) -> OntologyLook {
    let mut set_aside = Vec::new();
    let mut styles = Object::new();
    match &ontology.styles {
        Value::Null => {}
        Value::Object(all) => {
            for (name, part) in all.iter().filter(|(_, part)| !part.is_null()) {
                if CARRIED.contains(&name.as_str()) {
                    styles.insert(name.clone(), part.clone());
                } else {
                    let message = format!("An ontology carries no \"{name}\".");
                    set_aside.push(diag(join("/styles", name), "ONTOLOGY_STYLE", message, None));
                }
            }
        }
        _ => set_aside.push(diag("/styles".into(), "ONTOLOGY_STYLE", "The styles are not an object.".into(), None)),
    }
    let mut places: Vec<usize> = (0..styles.get("rules").and_then(Value::as_array).map_or(0, Vec::len)).collect();
    // The validator takes whole specs only. Which ontology this one is for says nothing here.
    let mut spec = json!({
        "specVersion": "1.0",
        "id": "ontology",
        "ontologyRef": { "system": "external", "ontology_id": "ontology", "version": "1" },
        "styles": styles,
    });
    let mut result = validate_spec(&spec, Some(ontology));
    for _ in 0..ROUNDS {
        let mut gone: BTreeSet<String> = BTreeSet::new();
        // A theme is drawn with such a rule, as someone can mend it there.
        let unfit = result.warnings.iter().filter(|warning| warning.code == CONDITION_VALUE);
        for error in result.errors.iter().chain(unfit) {
            // Of a rule nothing can be left out, but a class can do without one of its settings.
            let part = first(if error.path.starts_with("/styles/rules/") { 3 } else { 4 }, &error.path);
            if part.starts_with("/styles/") {
                gone.insert(part.to_string());
                set_aside.push(carried(error, &spec, ontology, &places));
            }
        }
        if gone.is_empty() {
            break;
        }
        remove_parts(&mut spec, &gone, &mut places);
        result = validate_spec(&spec, Some(ontology));
    }
    if !result.errors.is_empty() {
        let message = "Too much of the look that this ontology carries cannot be used, so none of it is.";
        set_aside.push(diag("/styles".into(), "ONTOLOGY_STYLE", message.into(), None));
        spec["styles"] = json!({});
        result.warnings.clear();
    }
    let unnamed = spec.clone();
    for mut each in take_unknown_names(&mut spec, ontology, &[]) {
        each.path = each.path.strip_prefix("/spec").unwrap_or(&each.path).to_string();
        set_aside.push(carried(&each, &unnamed, ontology, &places));
    }
    set_aside.sort();
    for part in ["classes", "relationships"] {
        if let Some(Value::Object(all)) = spec["styles"].get_mut(part) {
            all.retain(|_, style| style.as_object().is_none_or(|style| !style.is_empty()));
        }
    }
    let mut warnings: Vec<_> = result.warnings.iter().map(|each| carried(each, &spec, ontology, &places)).collect();
    warnings.sort();
    OntologyLook { layer: json!({ "styles": spec["styles"] }), set_aside, warnings }
}

/// A finding with its place in the ontology model, which says in words what it is about.
fn carried(found: &Diagnostic, spec: &Value, ontology: &Ontology, places: &[usize]) -> Diagnostic {
    let part = first(3, &found.path);
    let told = |about: String| format!("{about}: {}", found.message);
    let (mut path, mut message) = (found.path.clone(), found.message.clone());
    if let Some(at) = part.strip_prefix("/styles/rules/").and_then(|at| at.parse::<usize>().ok()) {
        let place = places.get(at).copied().unwrap_or(at);
        path = format!("/styles/rules/{place}{}", &found.path[part.len()..]);
        let rule = spec.pointer(part);
        let name = ["label", "id"].iter().find_map(|name| rule?.get(name)?.as_str().filter(|name| !name.is_empty()));
        message = told(name.map_or_else(|| format!("Rule {}", place + 1), |name| format!("Rule \"{name}\"")));
    } else if let Some(iri) = part.strip_prefix("/styles/classes/").or(part.strip_prefix("/styles/relationships/")) {
        let iri = iri.replace("~1", "/").replace("~0", "~");
        // Some findings name the class already.
        if !found.message.contains(&format!("\"{iri}\"")) {
            let class = ontology.classes.iter().find(|class| class.iri == iri).map(|class| &class.label);
            let label =
                class.or_else(|| ontology.properties.iter().find(|each| each.iri == iri).map(|each| &each.label));
            message = told(label.and_then(Clone::clone).filter(|label| !label.is_empty()).unwrap_or(iri));
        }
    }
    Diagnostic { path, message, ..found.clone() }
}

/// Takes out the parts that these paths lead to.
fn remove_parts(spec: &mut Value, gone: &BTreeSet<String>, places: &mut Vec<usize>) {
    if let Some(Value::Array(rules)) = spec.pointer_mut("/styles/rules") {
        let is_kept = |at: usize| !gone.contains(&format!("/styles/rules/{at}"));
        let (mut rule, mut place) = (0.., 0..);
        rules.retain(|_| rule.next().is_some_and(is_kept));
        places.retain(|_| place.next().is_some_and(is_kept));
    }
    for path in gone.iter().filter(|path| !path.starts_with("/styles/rules/")) {
        if let Some((parent, name)) = path.rsplit_once('/') {
            if let Some(parent) = spec.pointer_mut(parent).and_then(Value::as_object_mut) {
                parent.remove(&name.replace("~1", "/").replace("~0", "~"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ontology(classes: &[&str], edges: &[(&str, &str)]) -> Ontology {
        serde_json::from_value(json!({
            "ref": { "ontology_id": "o" },
            "classes": classes.iter().map(|iri| json!({ "iri": iri })).collect::<Vec<_>>(),
            "subClassEdges": edges.iter().map(|(a, b)| json!({ "subClass": a, "superClass": b })).collect::<Vec<_>>(),
        }))
        .unwrap()
    }

    fn classes(styles: Value) -> Value {
        json!({ "styles": { "classes": styles } })
    }

    #[test]
    fn a_later_layer_wins_over_a_more_specific_class() {
        let ontology = ontology(&["Account", "CustomerAccount"], &[("CustomerAccount", "Account")]);
        let own = classes(json!({ "CustomerAccount": { "color": "#0000ff", "size": 9 } }));
        let theme = classes(json!({ "Account": { "color": "#ff0000" } }));
        let both = layer_specs(&[own.clone(), theme.clone()], &ontology).unwrap();
        assert_eq!(both, classes(json!({ "Account": { "color": "#ff0000" }, "CustomerAccount": { "size": 9 } })));
        let other_way = layer_specs(&[theme, own], &ontology).unwrap();
        assert_eq!(other_way.pointer("/styles/classes/CustomerAccount/color"), Some(&json!("#0000ff")));
        assert_eq!(other_way.pointer("/styles/classes/Account/color"), Some(&json!("#ff0000")));
    }

    #[test]
    fn a_class_with_two_parents_gets_the_later_ones_style() {
        let ontology = ontology(&["A", "B", "X", "Y"], &[("X", "A"), ("X", "B"), ("Y", "X")]);
        let both =
            layer_specs(&[classes(json!({ "A": { "size": 1 } })), classes(json!({ "B": { "size": 2 } }))], &ontology);
        // Y has it from X.
        assert_eq!(both.unwrap(), classes(json!({ "A": { "size": 1 }, "B": { "size": 2 }, "X": { "size": 2 } })));
    }

    /// Whatever the classes and the layers, each class ends up with the setting of the last layer
    /// that has one for it.
    #[test]
    fn folding_keeps_the_picture() {
        let mut state = 7u64;
        let mut roll = |below: usize| {
            state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (state >> 33) as usize % below
        };
        let names: Vec<String> = (0..9).map(|i| format!("C{i}")).collect();
        let fields = ["color", "icon", "size", "labelAttribute"];
        for round in 0..400 {
            let mut edges = Vec::new();
            for child in 1..names.len() {
                for _ in 0..roll(4) {
                    // Now and then upwards, which makes a cycle.
                    let parent = if roll(20) == 0 { roll(names.len()) } else { roll(child) };
                    edges.push((names[child].as_str(), names[parent].as_str()));
                }
            }
            let has_cycle = edges.iter().any(|(a, b)| a <= b);
            let ontology = ontology(&names.iter().map(String::as_str).collect::<Vec<_>>(), &edges);
            let layers: Vec<Value> = (0..2 + roll(3))
                .map(|layer| {
                    let mut styles = Object::new();
                    for name in &names {
                        let mut style = Object::new();
                        for field in fields {
                            if roll(4) > 0 {
                                continue;
                            }
                            let value = if roll(5) == 0 { String::new() } else { format!("{layer}{name}") };
                            style.insert(field.to_string(), value.into());
                        }
                        styles.insert(name.clone(), style.into());
                    }
                    classes(styles.into())
                })
                .collect();
            let folded = layer_specs(&layers, &ontology).unwrap();
            let index = OntologyIndex::new(&ontology);
            for name in &names {
                let chain = index.resolve_effective_class(&[name]).chain;
                for field in fields {
                    let of = |spec: &Value| {
                        inherited_value(&part(&part(spec.as_object().unwrap(), "styles"), "classes"), &chain, field)
                            .cloned()
                    };
                    let wanted = layers.iter().rev().find_map(of);
                    // In a cycle, classes that are above each other cannot all be told apart.
                    assert!(has_cycle || of(&folded) == wanted, "round {round}, {name}.{field}: {folded}");
                }
            }
        }
    }

    #[test]
    fn rules_run_layer_by_layer_and_one_id_replaces_another() {
        let ontology = ontology(&[], &[]);
        let rules = |rules: Value| json!({ "styles": { "rules": rules } });
        let ran = |spec: &Value| -> Vec<(String, Option<i64>)> {
            let mut all = spec.pointer("/styles/rules").unwrap().as_array().unwrap().clone();
            all.sort_by_key(|r| (r["priority"].as_i64().unwrap_or(10), r["id"].to_string()));
            all.iter().map(|r| (r["id"].as_str().unwrap().into(), r["priority"].as_i64())).collect()
        };
        let mixed = layer_specs(
            &[
                rules(json!([{ "id": "b", "priority": 50 }, { "id": "a" }])),
                rules(json!([{ "id": "c", "priority": 1 }])),
            ],
            &ontology,
        );
        assert_eq!(ran(&mixed.unwrap()), [("a".into(), Some(1)), ("b".into(), Some(2)), ("c".into(), Some(3))]);
        let in_turn = layer_specs(&[rules(json!([{ "id": "a" }])), rules(json!([{ "id": "b" }]))], &ontology);
        assert_eq!(ran(&in_turn.unwrap()), [("a".into(), None), ("b".into(), None)]);
        let replaced = layer_specs(
            &[rules(json!([{ "id": "a", "priority": 99 }])), rules(json!([{ "id": "a", "label": "new" }]))],
            &ontology,
        );
        // It runs where the first one did.
        assert_eq!(replaced.unwrap(), rules(json!([{ "id": "a", "priority": 99, "label": "new" }])));
    }

    #[test]
    fn layers_that_are_no_specs_are_refused() {
        let ontology = ontology(&[], &[]);
        for (layers, why) in [
            (vec![], "there are no layers"),
            (vec![json!(1)], "layer 0 is not an object"),
            (vec![json!({}), json!({ "styles": [] })], "layer 1: /styles is not an object"),
            (vec![json!({}), classes(json!({ "A": 1 }))], "layer 1: the style of class \"A\" is not an object"),
            (vec![json!({ "styles": { "rules": {} } })], "layer 0: /styles/rules is not a list"),
        ] {
            assert_eq!(layer_specs(&layers, &ontology).unwrap_err(), why);
        }
    }
}
