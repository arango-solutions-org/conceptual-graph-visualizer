//! Conceptual identity minting.
//!
//! Two points the Python left to the language are pinned down here, because a second
//! implementation cannot reproduce them:
//!   - how a non-string key value becomes text (Python `str()` gives "True" and "1.0");
//!   - what is hashed for an ephemeral id (Python hashes a `repr()` of a list of tuples).

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Number, Value};
use sha2::{Digest, Sha256};

/// RFC 3986: everything except unreserved characters is percent-encoded.
pub fn encode_component(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Whole-number floats become integers, so `1.0` (Python) and `1` (JavaScript) agree.
fn normalise(value: &Value) -> Value {
    match value {
        Value::Number(n) => match n.as_f64() {
            Some(f) if !n.is_i64() && !n.is_u64() && f.fract() == 0.0 && f.abs() < 9.007_199_254_740_992e15 => {
                Value::from(f as i64)
            }
            _ => value.clone(),
        },
        Value::Array(items) => Value::Array(items.iter().map(normalise).collect()),
        Value::Object(map) => Value::Object(map.iter().map(|(k, v)| (k.clone(), normalise(v))).collect()),
        _ => value.clone(),
    }
}

/// Whether this is a whole number, in digits only, that 64 bits do not hold. It would be read as the
/// nearest float, and so would its neighbours.
pub(crate) fn is_too_large(text: &str) -> bool {
    let digits = text.strip_prefix(['-', '+']).unwrap_or(text);
    let whole = !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit());
    whole && text.parse::<i64>().is_err() && text.parse::<u64>().is_err()
}

/// The floats that whole numbers of an input became because 64 bits do not hold them. As keys they would
/// make different entities one. Read from the input's text: a float that was one from the start, such as
/// `1e25`, has lost nothing, and once both are read they are the same.
#[derive(Debug)]
pub struct Rounded(BTreeSet<u64>);

impl Rounded {
    /// Of an input without rows.
    pub(crate) const NONE: &'static Self = &Self(BTreeSet::new());

    pub fn of(json: &str) -> Self {
        let bytes = json.as_bytes();
        let mut found = BTreeSet::new();
        let mut at = 0;
        while at < bytes.len() {
            let start = at;
            match bytes[at] {
                b'"' => {
                    at += 1;
                    while at < bytes.len() && bytes[at] != b'"' {
                        at += if bytes[at] == b'\\' { 2 } else { 1 };
                    }
                    at += 1;
                }
                b'-' | b'0'..=b'9' => {
                    while at < bytes.len() && matches!(bytes[at], b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9') {
                        at += 1;
                    }
                    // Any shorter one fits.
                    if at - start >= 19 && is_too_large(&json[start..at]) {
                        found.extend(json[start..at].parse().map(f64::to_bits));
                    }
                }
                _ => at += 1,
            }
        }
        Self(found)
    }

    fn holds(&self, number: &Number) -> bool {
        !self.0.is_empty() && number.is_f64() && number.as_f64().is_some_and(|f| self.0.contains(&f.to_bits()))
    }

    /// Text form of a key value, or `None` when the value cannot identify anything.
    pub(crate) fn key_text(&self, value: &Value) -> Option<String> {
        match value {
            Value::Number(number) if self.holds(number) => None,
            value => plain_text(value),
        }
    }
}

/// Text form of a single value that is not empty.
pub(crate) fn plain_text(value: &Value) -> Option<String> {
    match normalise(value) {
        Value::String(s) if !s.is_empty() => Some(s),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

/// The root class an entity's identity is minted under: the smallest reachable root,
/// so the id is the same whichever subclass the store happens to label it with.
pub fn find_root_class(sub_class_edges: &[(String, String)], class_iri: &str) -> String {
    let mut parents: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for (sub, sup) in sub_class_edges {
        parents.entry(sub.as_str()).or_default().push(sup.as_str());
    }
    let mut visited: BTreeSet<&str> = BTreeSet::new();
    let mut roots: BTreeSet<&str> = BTreeSet::new();
    let mut stack = vec![class_iri];
    while let Some(cur) = stack.pop() {
        if !visited.insert(cur) {
            continue;
        }
        match parents.get(cur) {
            Some(ps) if !ps.is_empty() => stack.extend(ps.iter().copied()),
            _ => {
                roots.insert(cur);
            }
        }
    }
    roots.into_iter().next().unwrap_or(class_iri).to_string()
}

/// Returns `(id, kind)` where kind is `"canonical"` or `"ephemeral"`.
pub fn mint_conceptual_id(
    root_class: &str,
    identity_keys: &[String],
    attributes: &Map<String, Value>,
    tenant_id: Option<&str>,
    ephemeral_seed: Option<&str>,
    rounded: &Rounded,
) -> (String, &'static str) {
    let mut prefix = format!("urn:cgv:{}", encode_component(root_class));
    if let Some(t) = tenant_id.filter(|t| !t.is_empty()) {
        prefix.push_str(&format!(":tenant={}", encode_component(t)));
    }

    if !identity_keys.is_empty() {
        let parts: Option<Vec<String>> = identity_keys
            .iter()
            .map(|key| {
                attributes
                    .get(key)
                    .and_then(|value| rounded.key_text(value))
                    .map(|v| format!("{}={}", encode_component(key), encode_component(&v)))
            })
            .collect();
        if let Some(parts) = parts {
            return (format!("{prefix}:{}", parts.join("&")), "canonical");
        }
    }

    // serde_json keeps object keys sorted, so this text is the same for any input key order.
    let raw = match ephemeral_seed.filter(|s| !s.is_empty()) {
        Some(seed) => seed.to_string(),
        None => normalise(&Value::Object(attributes.clone())).to_string(),
    };
    let digest = Sha256::digest(format!("{prefix}|{raw}").as_bytes());
    let hex: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    (format!("{prefix}:ephemeral={hex}"), "ephemeral")
}

pub fn mint_conceptual_edge_id(
    property_iri: &str,
    source_id: &str,
    target_id: &str,
    discriminator: Option<&str>,
) -> String {
    let base = format!("urn:cgv:edge:{}:{source_id}->{target_id}", encode_component(property_iri));
    match discriminator.filter(|d| !d.is_empty()) {
        Some(d) => format!("{base}#{}", encode_component(d)),
        None => base,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shared cases cannot hold these: a browser reads them as floats before the core does.
    #[test]
    fn a_key_is_exact_up_to_what_64_bits_hold() {
        let text = |json: &str| Rounded::of(json).key_text(&serde_json::from_str(json).unwrap());
        for exact in ["18446744073709551615", "-9223372036854775808", "9007199254740993"] {
            assert_eq!(text(exact).as_deref(), Some(exact));
        }
        for rounded in ["18446744073709551616", "-9223372036854775809", "10000000000000000000000000"] {
            assert_eq!(text(rounded), None, "{rounded}");
        }
        // Not whole numbers that were rounded, but floats as they are.
        for float in ["0.5", "1e+25", "1E300", "1.8446744073709552e19", "18446744073709551616.0"] {
            assert!(text(float).is_some(), "{float}");
        }
        assert_eq!(text("\"18446744073709551616\"").as_deref(), Some("18446744073709551616"));
    }

    #[test]
    fn only_numbers_are_looked_at_and_any_text_can_be() {
        let found = |json: &str| Rounded::of(json).0.len();
        let large = "18446744073709551616";
        assert_eq!(found(&format!(r#"{{"{large}": ["a \" {large}", "\\", "é{large}"]}}"#)), 0);
        assert_eq!(found(&format!(r#"{{"a\\":{large},"b":[-{large},{large}]}}"#)), 2);
        for broken in ["\"", "\"\\", "-", "\"é", "é-1", &format!("{large}é"), ""] {
            assert!(found(broken) < 2);
        }
    }
}
