//! Coordinates from a caller: how far out they may be, and that layouts stay finite up to there.

use serde_json::{json, Value};

fn call(op: &str, input: &Value) -> Value {
    serde_json::from_str(&cgv_core::call(op, &input.to_string())).expect("JSON")
}

fn open() -> Value {
    call("openArena", &json!({ "ontology": { "ref": { "ontology_id": "o" } } }))["ok"]["handle"].clone()
}

fn add(handle: &Value, at: &[(f64, f64)]) -> Value {
    let nodes: Vec<Value> = at
        .iter()
        .enumerate()
        .map(|(i, (x, y))| json!({ "id": format!("n{i}"), "label": "", "x": x, "y": y }))
        .collect();
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": nodes }))
}

fn refused(answer: &Value) -> bool {
    answer["error"].as_str().is_some_and(|why| why.contains("a coordinate must be between"))
}

#[test]
fn a_node_too_far_out_is_refused_and_nothing_changes() {
    let handle = open();
    assert!(refused(&add(&handle, &[(0.0, 0.0), (1.7e308, 0.0)])));
    assert!(refused(&add(&handle, &[(0.0, -1.1e12)])));
    assert_eq!(call("describeArena", &json!({ "handle": handle }))["ok"]["nodes"], json!([]));

    assert!(add(&handle, &[(1.0, 2.0)]).get("error").is_none());
    let pin = |x: f64| call("pinPositions", &json!({ "handle": handle, "positions": { "n0": { "x": x, "y": 0.0 } } }));
    assert!(refused(&pin(1.0e300)));
    assert_eq!(call("describeArena", &json!({ "handle": handle }))["ok"]["nodes"][0]["x"], 1.0);
    assert!(pin(1.0e12).get("error").is_none());

    let far = json!({ "algorithm": "grid", "nodes": [{ "id": "a", "room": 1.0, "pin": { "x": 0.0, "y": 1.0e13 } }] });
    assert!(refused(&call("arrange", &far)));
}

#[test]
fn layouts_of_the_farthest_nodes_end_and_are_finite() {
    let far = 1.0e12;
    for algorithm in ["barnesHut", "linLog"] {
        let handle = open();
        assert!(add(&handle, &[(far, far), (-far, -far), (far, far), (-far, far), (0.0, 0.0)]).get("error").is_none());
        for _ in 0..20 {
            let step = call("stepLayout", &json!({ "handle": handle, "algorithm": algorithm, "ticks": 5 }));
            let xy = step["ok"]["xy"].as_array().unwrap_or_else(|| panic!("{step}"));
            assert!(xy.iter().all(Value::is_number), "{algorithm}: {xy:?}");
        }
    }
}
