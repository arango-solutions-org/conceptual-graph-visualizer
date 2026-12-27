//! Every operation that reads an ontology answers for a chain of classes far deeper than a
//! thread's stack, or WebAssembly's, could be walked by recursion.

use serde_json::{json, Value};

const CLASSES: usize = 30_000;

fn ok(op: &str, input: &Value) -> Value {
    let answer: Value = serde_json::from_str(&cgv_core::call(op, &input.to_string())).expect("JSON");
    assert!(answer.get("error").is_none(), "{op}: {answer}");
    answer["ok"].clone()
}

/// `c0` is the root. The deepest class is listed first, so nothing is known yet when it is reached.
fn chain() -> Value {
    json!({
        "ref": { "system": "external", "ontology_id": "chain", "version": "v1" },
        "classes": (0..CLASSES).rev().map(|i| json!({ "iri": format!("c{i}"), "label": "c" })).collect::<Vec<_>>(),
        "subClassEdges": (1..CLASSES)
            .map(|i| json!({ "subClass": format!("c{i}"), "superClass": format!("c{}", i - 1), "confidence": 1.0 }))
            .collect::<Vec<_>>(),
        "properties": [],
    })
}

fn spec() -> Value {
    json!({
        "specVersion": "1.0", "id": "s", "label": "S", "styles": {},
        "ontologyRef": { "system": "external", "ontology_id": "chain", "version": "v1" },
    })
}

#[test]
fn a_spec_is_validated() {
    assert_eq!(ok("validateSpec", &json!({ "spec": spec(), "ontology": chain() }))["valid"], true);
}

#[test]
fn every_class_gets_a_colour_and_its_depth() {
    let palette = ok("treeColorsPalette", &json!({ "ontology": chain(), "theme": "dark" }));
    assert_eq!(palette.as_object().map(serde_json::Map::len), Some(CLASSES));
    assert_eq!(palette[format!("c{}", CLASSES - 1)]["depth"], CLASSES - 1);
}

#[test]
fn a_graph_is_resolved() {
    let view = json!({ "nodes": [{ "id": "n", "label": "N", "class": format!("c{}", CLASSES - 1) }], "edges": [] });
    let state = ok("resolveVisualState", &json!({ "spec": spec(), "view": view, "ontology": chain() }));
    assert_eq!(state["nodes"]["n"]["label"], "N");
}
