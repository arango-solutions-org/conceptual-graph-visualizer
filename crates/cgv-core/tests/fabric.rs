//! What the shared cases cannot hold: an answer that cannot be read, a large one, and an answer
//! beside another source's in one arena.

use serde_json::{json, Value};

fn call(op: &str, input: &Value) -> Value {
    serde_json::from_str(&cgv_core::call(op, &input.to_string())).unwrap()
}

fn project(envelope: Value) -> Value {
    call(
        "projectCdfEnvelope",
        &json!({
            "ontology": {
                "ref": { "ontology_id": "companies" },
                "classes": [
                    { "iri": "u#Account", "keyFields": ["u#accountId"], "labelProperty": "u#name" },
                    { "iri": "u#Document", "keyFields": ["u#documentId"] },
                ],
            },
            "envelope": envelope,
            "catalog": {
                "conceptBase": "u#",
                "links": [{ "iri": "u#about", "from": "Document", "fromProperty": "accountId", "to": "Account", "toProperty": "accountId" }],
            },
        }),
    )
}

fn answer(rows: Vec<Value>) -> Value {
    let query = "PREFIX c: <u#> SELECT * { ?a a c:Account ; c:accountId ?k ; c:name ?n . \
                 ?d a c:Document ; c:documentId ?doc ; c:accountId ?k }";
    project(json!({ "status": "grounded", "bindings": rows, "conceptual_sparql": query }))
}

#[test]
fn an_answer_without_a_known_status_is_an_error() {
    for envelope in [json!({ "status": "maybe" }), json!({ "bindings": [] }), Value::Null] {
        assert!(project(envelope)["error"].is_string());
    }
}

#[test]
fn a_large_answer_is_drawn_whole_and_one_past_the_limit_is_refused() {
    let rows = |n: usize| {
        let row = |i: usize| json!({ "k": format!("A-{}", i % 100), "n": "Aster Foods", "doc": format!("D-{i}") });
        (0..n).map(row).collect::<Vec<_>>()
    };
    let full = answer(rows(49_900))["ok"].take();
    assert_eq!(full["nodes"].as_array().unwrap().len(), 50_000);
    assert_eq!(full["edges"].as_array().unwrap().len(), 49_900);
    let over = answer(rows(49_901))["ok"].take();
    assert_eq!(over["nodes"], json!([]));
    assert_eq!(over["meta"]["admissionRefusal"]["code"], "ADMISSION_REFUSED");
}

#[test]
fn an_entity_of_another_source_is_the_same_node() {
    let handle = call("openArena", &json!({ "ontology": { "ref": { "ontology_id": "companies" }, "classes": [] } }))
        ["ok"]["handle"]
        .clone();
    let browsed = call(
        "projectSparqlResult",
        &json!({
            "ontology": { "ref": { "ontology_id": "companies" }, "classes": [{ "iri": "u#Account", "keyFields": ["u#accountId"] }] },
            "result": { "bindings": [{ "a": "accounts/7", "k": "A-1" }], "graph": { "patterns": [
                { "subject": { "var": "a" }, "predicate": { "iri": "http://www.w3.org/1999/02/22-rdf-syntax-ns#type" }, "object": { "iri": "u#Account" } },
                { "subject": { "var": "a" }, "predicate": { "iri": "u#accountId" }, "object": { "var": "k" }, "kind": "property" },
            ] } },
        }),
    );
    let fabric = answer(vec![json!({ "k": "A-1", "n": "Aster Foods", "doc": "D-1" })]);
    assert_eq!(fabric["ok"]["edges"][0]["synthetic"], json!(true));
    for graph in [&browsed["ok"], &fabric["ok"]] {
        let delta = json!({ "handle": handle, "upsertNodes": graph["nodes"], "upsertEdges": graph["edges"] });
        assert!(call("applyDelta", &delta)["error"].is_null());
    }
    let arena = call("describeArena", &json!({ "handle": handle }))["ok"].take();
    assert_eq!(arena["nodes"].as_array().unwrap().len(), 2);
    assert_eq!(arena["edges"].as_array().unwrap().len(), 1);
    call("closeArena", &json!({ "handle": handle }));
}
