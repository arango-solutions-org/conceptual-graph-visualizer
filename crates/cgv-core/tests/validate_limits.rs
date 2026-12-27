//! The validator's answer, and the work it takes, stay in proportion to what it is given.

use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

/// Far more than any of these takes, even unoptimized, and far less than each took without limits.
const SOON: Duration = Duration::from_secs(20);

fn validate(spec: &Value, ontology: Option<&Value>) -> (Value, usize) {
    let started = Instant::now();
    let text = cgv_core::call("validateSpec", &json!({ "spec": spec, "ontology": ontology }).to_string());
    assert!(started.elapsed() < SOON, "took {:?}", started.elapsed());
    let answer: Value = serde_json::from_str(&text).expect("JSON");
    assert!(answer.get("error").is_none(), "{answer}");
    (answer["ok"].clone(), text.len())
}

fn reference() -> Value {
    json!({ "system": "external", "ontology_id": "o", "version": "v1" })
}

fn spec(styles: Value) -> Value {
    json!({ "specVersion": "1.0", "id": "s", "label": "S", "ontologyRef": reference(), "styles": styles })
}

fn ontology(classes: impl Iterator<Item = String>, properties: Value) -> Value {
    let classes: Vec<Value> = classes.map(|iri| json!({ "iri": iri, "label": "c" })).collect();
    json!({ "ref": reference(), "classes": classes, "subClassEdges": [], "properties": properties })
}

fn codes(diagnostics: &Value) -> Vec<&str> {
    diagnostics.as_array().unwrap().iter().map(|d| d["code"].as_str().unwrap()).collect()
}

#[test]
fn a_long_key_over_many_findings_is_not_repeated_for_each() {
    let mut long = spec(json!({}));
    long["k".repeat(100_000)] = json!(vec![json!({ "_id": 1 }); 10_000]);
    let (result, bytes) = validate(&long, None);
    assert_eq!(result["valid"], false);
    assert_eq!(codes(&result["errors"])[0], "DIAGNOSTICS_TRUNCATED");
    assert!(bytes < 3_000_000, "{bytes} bytes");
}

#[test]
fn a_long_key_over_many_values_without_findings_is_quick() {
    let property = "p".repeat(3_000_000);
    let shown = vec!["a"; 300_000];
    let (result, _) = validate(&spec(json!({ "relationships": { property: { "hoverInfoAttributes": shown } } })), None);
    assert_eq!(result["valid"], true, "{:?}", codes(&result["errors"]));
}

#[test]
fn schema_errors_are_limited_too() {
    let wrong: Map<String, Value> = (0..5_000).map(|i| (format!("c{i}"), json!({ "size": "big" }))).collect();
    let (result, _) = validate(&spec(json!({ "classes": wrong })), None);
    let found = codes(&result["errors"]);
    assert_eq!((found.len(), found[0], found[1]), (1_001, "DIAGNOSTICS_TRUNCATED", "SCHEMA_TYPE"));
}

#[test]
fn a_list_that_is_just_full_was_not_cut() {
    for (wrong, cut) in [(999, false), (1_000, false), (1_001, true)] {
        let classes: Map<String, Value> = (0..wrong).map(|i| (format!("c{i}"), json!({ "size": "big" }))).collect();
        let (result, _) = validate(&spec(json!({ "classes": classes })), None);
        let found = codes(&result["errors"]);
        assert_eq!((found.len(), found[0] == "DIAGNOSTICS_TRUNCATED"), (wrong.min(1_000) + usize::from(cut), cut));
    }
}

#[test]
fn a_wide_domain_is_not_listed_whole_for_each_rule() {
    let domain: Vec<String> = (0..5_000).map(|i| format!("urn:example:class:{i}")).collect();
    let rules: Vec<Value> = (0..900)
        .map(|i| {
            json!({ "id": format!("r{i}"), "label": "R", "scope": "node", "class": "Other", "priority": 1,
                    "when": { "property": "p", "op": "=", "value": 1 }, "apply": { "color": "#ff0000" } })
        })
        .collect();
    let all = domain.iter().cloned().chain(["Other".to_string()]);
    let o = ontology(all, json!([{ "iri": "p", "label": "p", "kind": "datatype", "domain": domain, "range": [] }]));
    let (result, bytes) = validate(&spec(json!({ "rules": rules })), Some(&o));
    let first = &result["errors"][0];
    assert_eq!(first["code"], "DOMAIN_MISMATCH");
    assert!(first["message"].as_str().unwrap().contains("urn:example:class:9, and 4990 more]"), "{first}");
    assert!(bytes < 1_000_000, "{bytes} bytes");
}

#[test]
fn very_long_names_are_not_compared() {
    let (known, unknown) = (format!("{}x", "b".repeat(200_000)), "a".repeat(200_000));
    let styles = json!({ "classes": { unknown: { "size": 5 } } });
    let (result, _) = validate(&spec(styles), Some(&ontology([known].into_iter(), json!([]))));
    assert_eq!(codes(&result["errors"]), ["UNKNOWN_CLASS"]);
    assert_eq!(result["errors"][0].get("suggestion"), None);
}

#[test]
fn hundreds_of_misspelt_names_still_get_a_suggestion() {
    let class = |i: usize| format!("http://example.org/ontology/banking#Class{i:03}Account");
    let misspelt: Map<String, Value> =
        (0..300).map(|i| (class(i).replace("Account", "Acount"), json!({ "size": 5 }))).collect();
    let (result, _) = validate(&spec(json!({ "classes": misspelt })), Some(&ontology((0..500).map(class), json!([]))));
    for (i, error) in result["errors"].as_array().unwrap().iter().enumerate() {
        assert_eq!(error["suggestion"], format!("Did you mean \"{}\"?", class(i)));
    }
}
