//! Runs tests/vectors/cases.json natively. The recorded answers in tests/vectors/expected.json are what
//! the WebAssembly and Python bindings are then held to.
//!
//!     CGV_BLESS=1 cargo test -p cgv-core --test vectors   # re-record expected.json

use std::{env, fs, path::PathBuf};

use serde_json::{json, Value};

fn vectors_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/vectors")
}

/// Equality that treats `12` and `12.0` as the same number.
fn loosely_equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| loosely_equal(p, q)),
        _ => a == b,
    }
}

#[test]
fn every_case_meets_its_expectations_and_matches_the_recording() {
    let cases: Vec<Value> =
        serde_json::from_str(&fs::read_to_string(vectors_dir().join("cases.json")).unwrap()).unwrap();
    let mut answers = Vec::new();
    for case in &cases {
        let name = case["name"].as_str().unwrap();
        let raw = cgv_core::call(case["op"].as_str().unwrap(), &case["input"].to_string());
        let answer: Value = serde_json::from_str(&raw).unwrap();
        if let Some(expect) = case.get("expect").and_then(Value::as_object) {
            for (pointer, want) in expect {
                let got = answer.pointer(pointer).unwrap_or(&Value::Null);
                let same = loosely_equal(got, want);
                assert!(same, "{name}: {pointer} is {got}, expected {want}\n{raw}");
            }
        }
        answers.push(json!({ "name": name, "answer": raw }));
    }

    // Same input in a different order must give the same answer.
    let by_name = |n: &str| answers.iter().find(|a| a["name"].as_str().unwrap().contains(n)).unwrap()["answer"].clone();
    assert_eq!(by_name("force, five nodes, seed 42"), by_name("same graph given in another order"));
    assert_eq!(by_name("no declared keys is ephemeral"), by_name("attributes in another order"));
    assert_ne!(by_name("force, five nodes, seed 42"), by_name("force, five nodes, seed 7"));
    assert_eq!(by_name("barnes-hut, five nodes, seed 42"), by_name("barnes-hut, nodes shuffled"));
    assert_ne!(by_name("barnes-hut, five nodes, seed 42"), by_name("barnes-hut, five nodes, seed 7"));
    assert_ne!(by_name("barnes-hut, five nodes, seed 42"), by_name("linlog, five nodes, seed 42"));
    assert_ne!(by_name("radial, five nodes, seed 42"), by_name("radial, five nodes, seed 7"));
    assert_eq!(by_name("conformance fixture, dark theme"), by_name("nodes and edges reversed"));

    let path = vectors_dir().join("expected.json");
    let text = serde_json::to_string_pretty(&answers).unwrap() + "\n";
    if env::var_os("CGV_BLESS").is_some() {
        fs::write(&path, &text).unwrap();
    }
    assert_eq!(fs::read_to_string(&path).unwrap_or_default(), text, "answers differ from vectors/expected.json");
    println!("{} cases", cases.len());
}
