//! A graph held open across repaints must give the answers a fresh one-off call gives.

use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};

fn call(op: &str, input: Value) -> Value {
    serde_json::from_str(&cgv_core::call(op, &input.to_string())).unwrap()
}

fn fixture() -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/vectors/cases.json");
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    cases.into_iter().find(|c| c["op"] == "resolveVisualState").unwrap()["input"].clone()
}

/// A one-call column answer without the order fields a session reports on open instead.
fn one_call_columns(input: Value) -> Value {
    let mut answer = call("resolveColumns", input);
    let ok = answer["ok"].as_object_mut().unwrap();
    for key in ["nodeOrder", "edgeOrder", "droppedEdges"] {
        ok.remove(key);
    }
    answer
}

#[test]
fn repaints_on_an_open_graph_match_one_off_calls() {
    let input = fixture();
    let (spec, view, ontology) = (input["spec"].clone(), input["view"].clone(), input["ontology"].clone());
    let fresh = |spec: &Value, extra: Value| {
        let mut input = json!({ "spec": spec, "view": view, "ontology": ontology });
        input.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        input
    };

    let opened = call("openGraph", json!({ "view": view, "ontology": ontology }));
    let handle = opened["ok"]["handle"].clone();
    assert_eq!(opened["ok"]["nodeOrder"], json!([0, 1, 2, 4, 3]));
    assert_eq!(opened["ok"]["droppedEdges"], json!(1));

    // First paint, then a theme change, then back: each equals a fresh call.
    let paint =
        |spec: &Value, theme: Value| call("resolveGraph", json!({ "handle": handle, "spec": spec, "theme": theme }));
    assert_eq!(paint(&spec, Value::Null), one_call_columns(fresh(&spec, json!({}))));
    assert_eq!(paint(&spec, json!("light")), one_call_columns(fresh(&spec, json!({ "theme": "light" }))));
    assert_eq!(paint(&spec, Value::Null), one_call_columns(fresh(&spec, json!({}))));

    // A spec that asks for another layout moves the nodes; the session must follow it.
    let mut grid = spec.clone();
    grid["layout"] = json!({ "algorithm": "grid" });
    assert_eq!(paint(&grid, Value::Null), one_call_columns(fresh(&grid, json!({}))));

    // Pinned positions win over the spec's layout until they are cleared.
    let pins = json!({ "urn:cgv:Account:tenant=acme:id=A1": { "x": 12.5, "y": -3.0 } });
    assert_eq!(call("setPositions", json!({ "handle": handle, "positions": pins }))["ok"], json!(true));
    assert_eq!(paint(&grid, Value::Null), one_call_columns(fresh(&grid, json!({ "frozenPositions": pins }))));
    let objects = call("resolveGraph", json!({ "handle": handle, "spec": spec, "shape": "objects" }));
    assert_eq!(objects, call("resolveVisualState", fresh(&spec, json!({ "frozenPositions": pins }))));
    call("setPositions", json!({ "handle": handle, "positions": null }));
    assert_eq!(paint(&spec, Value::Null), one_call_columns(fresh(&spec, json!({}))));

    // Closing releases the graph; the handle is then refused.
    assert_eq!(call("closeGraph", json!({ "handle": handle }))["ok"], json!(true));
    assert_eq!(call("closeGraph", json!({ "handle": handle }))["ok"], json!(false));
    assert!(paint(&spec, Value::Null)["error"].as_str().unwrap().starts_with("no open graph"));
}

#[test]
fn two_open_graphs_do_not_share_state() {
    let input = fixture();
    let (spec, view, ontology) = (input["spec"].clone(), input["view"].clone(), input["ontology"].clone());
    let mut smaller = view.clone();
    smaller["nodes"].as_array_mut().unwrap().truncate(2);
    let a = call("openGraph", json!({ "view": view, "ontology": ontology }))["ok"]["handle"].clone();
    let b = call("openGraph", json!({ "view": smaller, "ontology": ontology }))["ok"]["handle"].clone();
    assert_ne!(a, b);
    let count = |h: &Value| {
        call("resolveGraph", json!({ "handle": h, "spec": spec }))["ok"]["nodes"]["color"].as_array().unwrap().len()
    };
    assert_eq!((count(&a), count(&b), count(&a)), (5, 2, 5));
    call("closeGraph", json!({ "handle": a }));
    call("closeGraph", json!({ "handle": b }));
}
