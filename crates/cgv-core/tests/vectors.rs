//! Runs tests/vectors/cases.json natively. The recorded answers in tests/vectors/expected.json are what
//! the WebAssembly and Python bindings are then held to.
//!
//!     CGV_BLESS=1 cargo test -p cgv-core --test vectors   # re-record expected.json

use std::{env, fs, path::PathBuf};

use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};

fn vectors_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/vectors")
}

/// A case's input as the file has it: read as a value, a large number would lose its digits here.
#[derive(Deserialize)]
struct Given {
    input: Box<RawValue>,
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
    let file = fs::read_to_string(vectors_dir().join("cases.json")).unwrap();
    let cases: Vec<Value> = serde_json::from_str(&file).unwrap();
    let given: Vec<Given> = serde_json::from_str(&file).unwrap();
    let mut answers = Vec::new();
    for (case, given) in cases.iter().zip(&given) {
        let name = case["name"].as_str().unwrap();
        let raw = cgv_core::call(case["op"].as_str().unwrap(), given.input.get());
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

    // Two physical layouts of the same accounts: one graph and, once resolved, one picture.
    assert_eq!(by_name("project: accounts in one collection"), by_name("project: a collection for each kind"));
    assert_eq!(by_name("project: accounts in one collection"), by_name("project: rows in another order"));
    let picture = |n: &str| {
        let case = cases.iter().find(|c| c["name"].as_str().unwrap().contains(n)).unwrap();
        let projected: Value = serde_json::from_str(by_name(n).as_str().unwrap()).unwrap();
        let spec = json!({
            "specVersion": "1.0", "id": "s", "label": "S", "ontologyRef": case["input"]["ontology"]["ref"],
            "palette": { "mode": "treeColors", "theme": "light", "seed": 42 }, "styles": {},
            "layout": { "algorithm": "forceAtlas2", "seed": 42 },
        });
        let input = json!({ "spec": spec, "view": projected["ok"], "ontology": case["input"]["ontology"] });
        cgv_core::call("resolveVisualState", &input.to_string())
    };
    let one_collection = picture("project: accounts in one collection");
    assert!(one_collection.starts_with("{\"ok\""), "{one_collection}");
    assert_eq!(one_collection, picture("project: a collection for each kind"));
    for text in [one_collection.as_str(), by_name("project: accounts in one collection").as_str().unwrap()] {
        for physical in ["accounts/", "customers/", "CheckingAccount/", "SavingsAccount/", "Customer/"] {
            assert!(!text.contains(physical), "{physical} in {text}");
        }
    }

    let path = vectors_dir().join("expected.json");
    let text = serde_json::to_string_pretty(&answers).unwrap() + "\n";
    if env::var_os("CGV_BLESS").is_some() {
        fs::write(&path, &text).unwrap();
    }
    assert_eq!(fs::read_to_string(&path).unwrap_or_default(), text, "answers differ from vectors/expected.json");
    println!("{} cases", cases.len());
}
