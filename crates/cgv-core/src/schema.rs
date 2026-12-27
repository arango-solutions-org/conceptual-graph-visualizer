//! A JSON Schema checker for exactly the keywords `spec-1.0.schema.json` uses.
//!
//! The general-purpose `jsonschema` crate works, but on `wasm32-unknown-unknown` it brings
//! 85 crates, a 2.9 MB module and JavaScript glue for a random-number import. This is ~200
//! lines with no imports. Two guards keep it honest:
//!   - `unsupported_keywords` lists any keyword in the schema this file does not implement,
//!     and compiling a schema that has one is an error, never a silent pass;
//!   - with the `reference` feature, tests compare every verdict here against `jsonschema`.

use regex_lite::Regex;
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct SchemaError {
    /// JSON Pointer to the value that failed.
    pub path: String,
    /// The schema keyword that failed, e.g. `enum`.
    pub keyword: &'static str,
    pub message: String,
    /// For `required` and `additionalProperties`: the property name concerned.
    pub property: Option<String>,
}

const ANNOTATIONS: [&str; 6] = ["$schema", "$id", "title", "description", "default", "format"];
const ASSERTIONS: [&str; 15] = [
    "$ref",
    "type",
    "const",
    "enum",
    "required",
    "properties",
    "additionalProperties",
    "items",
    "minItems",
    "minLength",
    "pattern",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "oneOf",
];

fn token(t: &str) -> String {
    t.replace('~', "~0").replace('/', "~1")
}

/// Where a value is in a document. Written out only for a finding: a key can be long, and
/// copying it for every value below it would take time and memory quadratic in the input.
#[derive(Clone, Copy)]
pub(crate) enum Path<'a> {
    Root,
    Key(&'a Path<'a>, &'a str),
    Index(&'a Path<'a>, usize),
}

impl std::fmt::Display for Path<'_> {
    /// As an RFC 6901 JSON Pointer.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Root => Ok(()),
            Self::Key(parent, name) => write!(f, "{parent}/{}", token(name)),
            Self::Index(parent, index) => write!(f, "{parent}/{index}"),
        }
    }
}

/// The errors found so far, up to a number of them and of bytes of text.
struct Found {
    errors: Vec<SchemaError>,
    bytes: usize,
    most: usize,
    most_bytes: usize,
    /// An error was left out. A list can be full without that.
    cut: bool,
}

impl Found {
    fn up_to(most: usize, most_bytes: usize) -> Self {
        Self { errors: Vec::new(), bytes: 0, most, most_bytes, cut: false }
    }

    fn is_full(&self) -> bool {
        self.errors.len() >= self.most || self.bytes >= self.most_bytes
    }

    fn add(&mut self, path: &Path, keyword: &'static str, message: String, property: Option<String>) {
        if self.is_full() {
            self.cut = true;
            return;
        }
        let error = SchemaError { path: path.to_string(), keyword, message, property };
        self.bytes += error.path.len() + error.message.len();
        self.errors.push(error);
    }
}

/// Every keyword in `schema` that this checker would otherwise ignore, with where it is.
pub fn unsupported_keywords(schema: &Value) -> Vec<String> {
    fn walk(schema: &Value, at: &str, out: &mut Vec<String>) {
        let Value::Object(map) = schema else { return };
        for (k, v) in map {
            let here = format!("{at}/{}", token(k));
            match k.as_str() {
                "properties" | "$defs" => {
                    if let Value::Object(children) = v {
                        for (name, child) in children {
                            walk(child, &format!("{here}/{}", token(name)), out);
                        }
                    }
                }
                "items" | "additionalProperties" => walk(v, &here, out),
                "oneOf" => {
                    if let Value::Array(branches) = v {
                        for (i, branch) in branches.iter().enumerate() {
                            walk(branch, &format!("{here}/{i}"), out);
                        }
                    }
                }
                "type" if !v.is_string() => out.push(format!("{here} (only a single type name is supported)")),
                "$ref" if !v.as_str().is_some_and(|r| r.starts_with("#/")) => {
                    out.push(format!("{here} (only local references are supported)"))
                }
                "pattern" if v.as_str().is_none_or(|p| Regex::new(p).is_err()) => {
                    out.push(format!("{here} (pattern does not compile)"))
                }
                k if ANNOTATIONS.contains(&k) || ASSERTIONS.contains(&k) => {}
                _ => out.push(here),
            }
        }
    }
    let mut out = Vec::new();
    walk(schema, "", &mut out);
    out
}

pub struct Schema {
    root: Value,
}

impl Schema {
    pub fn compile(root: Value) -> Result<Self, String> {
        let unsupported = unsupported_keywords(&root);
        if unsupported.is_empty() {
            Ok(Self { root })
        } else {
            Err(format!("schema uses keywords this checker does not implement: {}", unsupported.join(", ")))
        }
    }

    pub fn errors(&self, instance: &Value) -> Vec<SchemaError> {
        self.errors_up_to(instance, usize::MAX, usize::MAX).0
    }

    /// The first errors, until there are `most` of them or their text reaches `most_bytes`, and
    /// whether there were more.
    pub fn errors_up_to(&self, instance: &Value, most: usize, most_bytes: usize) -> (Vec<SchemaError>, bool) {
        let mut out = Found::up_to(most, most_bytes);
        self.check(&self.root, instance, &Path::Root, &mut out);
        (out.errors, out.cut)
    }

    fn is_valid(&self, schema: &Value, instance: &Value) -> bool {
        // With room for none, the check stops at the first error.
        let mut out = Found::up_to(0, usize::MAX);
        self.check(schema, instance, &Path::Root, &mut out);
        !out.cut
    }

    fn check(&self, schema: &Value, inst: &Value, path: &Path, out: &mut Found) {
        let Value::Object(s) = schema else { return };
        if out.cut {
            return;
        }
        let mut fail = |keyword: &'static str, message: String, property: Option<String>| {
            out.add(path, keyword, message, property);
        };

        if let Some(name) = s.get("type").and_then(Value::as_str) {
            let ok = match name {
                "object" => inst.is_object(),
                "array" => inst.is_array(),
                "string" => inst.is_string(),
                "boolean" => inst.is_boolean(),
                "null" => inst.is_null(),
                "number" => inst.is_number(),
                "integer" => inst.as_f64().is_some_and(|f| f.fract() == 0.0),
                _ => false,
            };
            if !ok {
                fail("type", format!("{inst} is not of type \"{name}\"."), None);
            }
        }
        if let Some(expected) = s.get("const") {
            if !json_eq(expected, inst) {
                fail("const", format!("{inst} must be {expected}."), None);
            }
        }
        if let Some(Value::Array(options)) = s.get("enum") {
            if !options.iter().any(|o| json_eq(o, inst)) {
                let list: Vec<String> = options.iter().map(Value::to_string).collect();
                fail("enum", format!("{inst} is not one of {}.", list.join(" | ")), None);
            }
        }
        if let Some(f) = inst.as_f64() {
            if let Some(limit) = s.get("minimum").and_then(Value::as_f64) {
                if f < limit {
                    fail("minimum", format!("{inst} is less than the minimum of {limit}."), None);
                }
            }
            if let Some(limit) = s.get("maximum").and_then(Value::as_f64) {
                if f > limit {
                    fail("maximum", format!("{inst} is greater than the maximum of {limit}."), None);
                }
            }
            if let Some(limit) = s.get("exclusiveMinimum").and_then(Value::as_f64) {
                if f <= limit {
                    fail("exclusiveMinimum", format!("{inst} must be greater than {limit}."), None);
                }
            }
        }
        if let Some(text) = inst.as_str() {
            if let Some(limit) = s.get("minLength").and_then(Value::as_u64) {
                if (text.chars().count() as u64) < limit {
                    fail("minLength", format!("{inst} is shorter than {limit} character(s)."), None);
                }
            }
            if let Some(pattern) = s.get("pattern").and_then(Value::as_str) {
                if !Regex::new(pattern).is_ok_and(|re| re.is_match(text)) {
                    fail("pattern", format!("{inst} does not match \"{pattern}\"."), None);
                }
            }
        }
        if let Value::Object(obj) = inst {
            if let Some(Value::Array(required)) = s.get("required") {
                for name in required.iter().filter_map(Value::as_str) {
                    if !obj.contains_key(name) {
                        fail("required", format!("Required property \"{name}\" is missing."), Some(name.into()));
                    }
                }
            }
            let declared = s.get("properties").and_then(Value::as_object);
            match s.get("additionalProperties") {
                Some(Value::Bool(false)) => {
                    for name in obj.keys().filter(|k| !declared.is_some_and(|d| d.contains_key(*k))) {
                        fail(
                            "additionalProperties",
                            format!("\"{name}\" is not a property the spec schema allows here."),
                            Some(name.clone()),
                        );
                    }
                }
                Some(extra @ Value::Object(_)) => {
                    for (name, value) in obj.iter().filter(|(k, _)| !declared.is_some_and(|d| d.contains_key(*k))) {
                        self.check(extra, value, &Path::Key(path, name), out);
                    }
                }
                _ => {}
            }
            if let Some(declared) = declared {
                for (name, sub) in declared {
                    if let Some(value) = obj.get(name) {
                        self.check(sub, value, &Path::Key(path, name), out);
                    }
                }
            }
        }
        if let Value::Array(items) = inst {
            if let Some(limit) = s.get("minItems").and_then(Value::as_u64) {
                if (items.len() as u64) < limit {
                    out.add(path, "minItems", format!("Array has fewer than {limit} item(s)."), None);
                }
            }
            if let Some(sub) = s.get("items") {
                for (i, item) in items.iter().enumerate() {
                    self.check(sub, item, &Path::Index(path, i), out);
                }
            }
        }
        if let Some(Value::Array(branches)) = s.get("oneOf") {
            let matching = branches.iter().filter(|b| self.is_valid(b, inst)).count();
            if matching != 1 {
                let message = format!("Value matches {matching} of the allowed alternatives; exactly one is required.");
                out.add(path, "oneOf", message, None);
            }
        }
        if let Some(target) = s.get("$ref").and_then(Value::as_str) {
            if let Some(resolved) = self.root.pointer(&target[1..]) {
                self.check(resolved, inst, path, out);
            }
        }
    }
}

/// JSON Schema equality: numbers compare by value, so `1` equals `1.0`.
fn json_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| json_eq(p, q)),
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| json_eq(v, w)))
        }
        _ => a == b,
    }
}
