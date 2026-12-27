//! What is asked in an OPTIONAL holds under a condition. The memory that conditions take grows with
//! the question, not with its square.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use serde_json::{json, Value};

/// Counts what the test's own thread holds, and the most it held.
struct Counting;

thread_local! {
    static HELD: Cell<(isize, isize)> = const { Cell::new((0, 0)) };
}

fn count(bytes: isize) {
    // The thread may be past its end, when nothing is counted any more.
    let _ = HELD.try_with(|held| {
        let (now, most) = held.get();
        held.set((now + bytes, most.max(now + bytes)));
    });
}

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count(layout.size() as isize);
        System.alloc(layout)
    }

    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        count(-(layout.size() as isize));
        System.dealloc(at, layout)
    }
}

#[global_allocator]
static COUNTING: Counting = Counting;

fn ask(op: &str, optional: &str) -> Value {
    let query = format!("SELECT * {{ ?a a <u#Account> ; <u#id> ?k OPTIONAL {{ {optional} }} }}");
    let ontology = json!({
        "ref": { "ontology_id": "o" },
        "classes": [{ "iri": "u#Account", "keyFields": ["u#id"] }, { "iri": "u#Document", "keyFields": ["u#doc"] }],
    });
    let catalog = json!({
        "conceptBase": "u#",
        "links": [{ "iri": "u#about", "from": "Document", "fromProperty": "account", "to": "Account", "toProperty": "number" }],
    });
    let input = match op {
        "widenFabricQuery" => json!({ "ontology": ontology, "catalog": catalog, "sparql": query }),
        _ => {
            // One row that the OPTIONAL matched and one that it did not.
            let rows = json!([{ "k": "A-1", "v0": "7", "d": "D", "doc": "D-1" }, { "k": "A-2" }]);
            let envelope = json!({ "status": "grounded", "bindings": rows, "conceptual_sparql": query });
            // Of several answers, each has its variables renamed.
            json!({ "ontology": ontology, "catalog": catalog, "envelopes": [envelope, envelope] })
        }
    };
    let answer: Value = serde_json::from_str(&cgv_core::call(op, &input.to_string())).expect("JSON");
    assert!(answer["error"].is_null(), "{op}: {answer}");
    answer["ok"].clone()
}

/// The most memory it takes to answer.
fn peak(op: &str, optional: &str) -> isize {
    let before = HELD.get().0;
    HELD.set((before, before));
    ask(op, optional);
    HELD.get().1 - before
}

fn values(n: usize) -> String {
    (0..n).map(|i| format!("?a <u#p> ?v{i} . ")).collect()
}

/// `?v0` starts a chain of equal variables. An account has the first of them, a document the last.
fn chain(n: usize) -> String {
    let equal: String = (0..n).map(|i| format!("BIND(?v{i} AS ?v{}) ", i + 1)).collect();
    format!("?a <u#number> ?v0 . ?d a <u#Document> ; <u#doc> ?doc ; <u#account> ?v{n} . {equal}")
}

#[test]
fn memory_grows_with_the_question() {
    for shape in [values as fn(usize) -> String, chain] {
        for op in ["widenFabricQuery", "projectCdfEnvelope"] {
            let [short, long] = [250, 1000].map(|n| peak(op, &shape(n)));
            // The question is four times as long.
            assert!(long < short * 4, "{op}: {short} bytes, then {long} for {}", shape(1));
        }
    }
}

#[test]
fn both_ends_of_a_long_chain_are_related_where_the_optional_holds() {
    let graph = ask("projectCdfEnvelope", &chain(30));
    let edges: Vec<&Value> = graph["edges"].as_array().unwrap().iter().collect();
    assert_eq!(edges.len(), 1, "{edges:?}");
    assert_eq!((&edges[0]["property"], &edges[0]["synthetic"]), (&json!("u#about"), &json!(true)));
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 3);
}
