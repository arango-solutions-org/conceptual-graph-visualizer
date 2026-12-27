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

/// Whether a number may have lost digits when it was read. A whole number that 64 bits do not hold is
/// kept as the nearest float, and so are its neighbours: as a key it would make all of them one.
fn is_rounded(number: &Number) -> bool {
    let whole = number.is_i64() || number.is_u64();
    // 2^64, and -2^63: the first ones past what an integer holds.
    !whole && number.as_f64().is_none_or(|f| f >= 18_446_744_073_709_551_616.0 || f <= -9_223_372_036_854_775_808.0)
}

/// Text form of a key value, or `None` when the value cannot identify anything.
pub(crate) fn key_text(value: &Value) -> Option<String> {
    match value {
        Value::Number(number) if is_rounded(number) => None,
        value => plain_text(value),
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
                    .and_then(key_text)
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
        let text = |json: &str| key_text(&serde_json::from_str(json).unwrap());
        for exact in ["18446744073709551615", "-9223372036854775808", "9007199254740993"] {
            assert_eq!(text(exact).as_deref(), Some(exact));
        }
        for rounded in ["18446744073709551616", "-9223372036854775809", "1e300"] {
            assert_eq!(text(rounded), None, "{rounded}");
        }
        assert_eq!(text("0.5").as_deref(), Some("0.5"));
        assert_eq!(text("\"18446744073709551616\"").as_deref(), Some("18446744073709551616"));
    }
}
