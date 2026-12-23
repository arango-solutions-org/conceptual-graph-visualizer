//! What the shared cases cannot hold: a result past the size limit, and two results in one arena.

use serde_json::{json, Value};

fn ok(op: &str, input: &Value) -> Value {
    let answer: Value = serde_json::from_str(&cgv_core::call(op, &input.to_string())).unwrap();
    assert!(answer.get("error").is_none(), "{answer}");
    answer["ok"].clone()
}

fn project(bindings: Vec<Value>, value: &str) -> Value {
    let term = |name: &str| json!({ "iri": name });
    let var = |name: &str| json!({ "var": name });
    let datatype = |iri| json!({ "iri": iri, "kind": "datatype", "domain": ["Account"] });
    let properties = ["accountId", "name", "limit"].map(datatype);
    ok(
        "projectSparqlResult",
        &json!({
            "ontology": {
                "ref": { "ontology_id": "bank" },
                "classes": [{ "iri": "Account", "keyFields": ["accountId"], "labelProperty": "name" }],
                "properties": properties,
            },
            "result": { "bindings": bindings, "graph": { "patterns": [
                { "subject": var("a"), "predicate": term("accountId"), "object": var("id") },
                { "subject": var("a"), "predicate": term(value), "object": var("v") },
            ] } },
        }),
    )
}

#[test]
fn a_result_past_the_limit_is_refused_and_not_cut() {
    let rows =
        |n: usize| (0..n).map(|i| json!({ "a": format!("accounts/{i}"), "id": i, "v": "x" })).collect::<Vec<_>>();
    let full = project(rows(50_000), "name");
    assert_eq!(full["nodes"].as_array().unwrap().len(), 50_000);
    assert!(full["meta"].get("admissionRefusal").is_none());

    let over = project(rows(50_001), "name");
    assert_eq!(over["nodes"], json!([]));
    assert_eq!(over["meta"]["admissionRefusal"]["code"], "ADMISSION_REFUSED");
    assert!(over["meta"].get("refusal").is_none());
}

#[test]
fn two_results_about_one_entity_are_one_node_in_an_arena() {
    let handle = ok("openArena", &json!({ "ontology": { "ref": { "ontology_id": "bank" }, "classes": [{ "iri": "Account", "labelProperty": "name" }] } }))["handle"].clone();
    let mut node = Value::Null;
    for (store_id, property, value) in [("accounts/1", "name", json!("Household")), ("Account/x", "limit", json!(500))]
    {
        let graph = project(vec![json!({ "a": store_id, "id": "A-1", "v": value })], property);
        let delta = json!({ "handle": handle, "upsertNodes": graph["nodes"], "upsertEdges": graph["edges"], "meta": graph["meta"] });
        node = ok("applyDelta", &delta)["upserted"][0].clone();
    }
    // The second query did not ask for the name, which does not unload it.
    assert_eq!(node["label"], "Household");
    assert_eq!(node["attributes"], json!({ "accountId": "A-1", "name": "Household", "limit": 500 }));
    assert_eq!(node["attributeState"], json!({ "accountId": "present", "name": "present", "limit": "present" }));
    // A host may still call it something else.
    let renamed = json!({ "handle": handle, "upsertNodes": [{ "id": node["id"], "label": "Ours" }] });
    assert_eq!(ok("applyDelta", &renamed)["upserted"][0]["label"], "Ours");
    assert_eq!(ok("describeArena", &json!({ "handle": handle }))["nodes"].as_array().unwrap().len(), 1);
    ok("closeArena", &json!({ "handle": handle }));
}
