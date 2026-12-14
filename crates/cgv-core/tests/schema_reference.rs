//! Checks the small schema checker in `src/schema.rs` against the general-purpose
//! `jsonschema` crate: same failing (path, keyword) pairs for every mutation of a spec that
//! exercises each part of the schema.

use std::collections::BTreeSet;

use cgv_core::schema::{unsupported_keywords, Schema};
use cgv_core::validate::SPEC_SCHEMA_JSON;
use serde_json::{json, Value};

fn rich_spec() -> Value {
    json!({
        "$schema": "https://arango-solutions.org/schemas/conceptual-graph-visualizer/spec-1.0.json",
        "specVersion": "1.0",
        "id": "spec-account-risk",
        "label": "Account Risk View",
        "description": "Everything the schema allows, once.",
        "ontologyRef": { "system": "aoe", "ontology_id": "account-taxonomy", "version": "v1.0.0" },
        "palette": { "mode": "treeColors", "theme": "dark", "seed": 42, "semantic": { "bad": "#f00", "custom": "#0f0" } },
        "styles": {
            "classes": {
                "Account": { "color": "#4e79a7", "borderColor": "#000", "shape": "circle", "icon": "user", "size": 12,
                             "labelAttribute": "name", "labelMissing": "omit", "hoverInfoAttributes": ["name"], "opacity": 0.5 }
            },
            "relationships": {
                "transfersTo": { "color": "#9aa0a6", "width": 2, "lineStyle": "solid", "labelAttribute": "amount",
                                 "hoverInfoAttributes": ["amount"], "opacity": 1 }
            },
            "rules": [{
                "id": "high-risk", "label": "High Risk Account", "scope": "node", "class": "Account", "priority": 10,
                "when": { "property": "riskScore", "op": ">=", "value": 0.8,
                          "missing": { "policy": "treatAs", "value": 0, "style": "muted", "report": true } },
                "apply": { "mode": "modulate", "modulate": { "mix": "semantic.bad", "amount": 0.5 },
                           "color": "#f00", "borderColor": "semantic.bad", "icon": "alert", "shape": "diamond",
                           "size": 3, "width": 1, "lineStyle": "dashed", "opacity": 0.9, "labelAttribute": "name" }
            }],
            "defaults": { "nodeColor": "#111", "nodeSize": 4, "edgeColor": "#222", "edgeWidth": 1,
                          "unknownClassColor": "#333", "partialAttributeStyle": "muted" }
        },
        "layout": { "algorithm": "forceAtlas2", "seed": 42, "policy": "frozen" },
        "bindings": [
            { "id": "b1", "label": "Risk", "units": "score",
              "bind": { "scope": "node", "property": "riskScore", "type": "number", "valuesFrom": "data",
                        "missing": { "policy": "hide" } },
              "scale": { "type": "linear", "domain": [0, 1], "range": ["#fff", "#f00"], "topN": 5, "other": "#999" },
              "effect": { "tier": "paint", "channel": "color", "mode": "set", "op": "mix", "value": 1, "priority": 1 },
              "control": { "widget": "slider", "min": 0, "max": 1, "step": 0.1, "default": 0.5, "ticks": [0, 1], "playback": {} } },
            { "id": "b2", "label": "Group",
              "select": { "scope": "node", "where": "class:Account", "groupBy": "tier" },
              "effect": [{ "tier": "group", "mark": "convexHull", "padding": 4, "caption": "Tier" }] }
        ],
        "analytics": [{ "id": "a1", "algorithm": "louvain", "writeTo": "_community", "scope": "union", "seed": 1,
                        "stabilize": "sizeThenMinKey", "params": {} }],
        "composition": { "visibility": "and", "edgeVisibility": "independent", "layoutPolicy": "frozen",
                         "layoutOver": "union", "group": "drawUnderNodes" },
        "layers": [{ "id": "l1", "kind": "graph", "visible": true }],
        "legend": { "generated": true, "position": "top-left" },
        "describe": { "generated": true, "grammar": "x" }
    })
}

fn pointers(value: &Value, at: String, out: &mut Vec<String>) {
    out.push(at.clone());
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                pointers(v, format!("{at}/{}", k.replace('~', "~0").replace('/', "~1")), out);
            }
        }
        Value::Array(items) => {
            for (i, v) in items.iter().enumerate() {
                pointers(v, format!("{at}/{i}"), out);
            }
        }
        _ => {}
    }
}

fn remove(doc: &mut Value, pointer: &str) {
    let (parent, last) = pointer.rsplit_once('/').unwrap();
    match doc.pointer_mut(parent).unwrap() {
        Value::Object(map) => {
            map.remove(&last.replace("~1", "/").replace("~0", "~"));
        }
        Value::Array(items) => {
            items.remove(last.parse().unwrap());
        }
        _ => unreachable!(),
    }
}

fn mutants(base: &Value) -> Vec<(String, Value)> {
    let replacements = [
        json!(null),
        json!(true),
        json!(0),
        json!(-1),
        json!(1),
        json!(1.0),
        json!(1.5),
        json!(2),
        json!(""),
        json!("x"),
        json!("=="),
        json!("_x"),
        json!("1.0"),
        json!([]),
        json!([1]),
        json!({}),
        json!({ "zz": 1 }),
    ];
    let mut paths = Vec::new();
    pointers(base, String::new(), &mut paths);
    let mut out = vec![("unchanged".to_string(), base.clone())];
    for p in paths.iter().filter(|p| !p.is_empty()) {
        let mut removed = base.clone();
        remove(&mut removed, p);
        out.push((format!("remove {p}"), removed));
        for r in &replacements {
            let mut doc = base.clone();
            *doc.pointer_mut(p).unwrap() = r.clone();
            out.push((format!("set {p} = {r}"), doc));
        }
    }
    for p in &paths {
        if base.pointer(p).unwrap().is_object() {
            let mut doc = base.clone();
            doc.pointer_mut(p).unwrap().as_object_mut().unwrap().insert("zzUnknown".into(), json!(1));
            out.push((format!("add {p}/zzUnknown"), doc));
        }
    }
    out
}

#[test]
fn agrees_with_the_reference_validator_on_every_mutation() {
    let schema: Value = serde_json::from_str(SPEC_SCHEMA_JSON).unwrap();
    let reference = jsonschema::validator_for(&schema).unwrap();
    let small = Schema::compile(schema).unwrap();
    let base = rich_spec();
    assert!(small.errors(&base).is_empty(), "{:?}", small.errors(&base));

    let cases = mutants(&base);
    let mut invalid = 0;
    let mut keywords = BTreeSet::new();
    for (name, doc) in &cases {
        let ours: BTreeSet<(String, String)> =
            small.errors(doc).into_iter().map(|e| (e.path, e.keyword.to_string())).collect();
        let theirs: BTreeSet<(String, String)> = reference
            .iter_errors(doc)
            .map(|e| {
                let keyword = e.schema_path().as_str().rsplit('/').next().unwrap().to_string();
                (e.instance_path().as_str().to_string(), keyword)
            })
            .collect();
        assert_eq!(ours, theirs, "{name}");
        invalid += usize::from(!ours.is_empty());
        keywords.extend(ours.into_iter().map(|(_, k)| k));
    }
    println!("{} documents compared, {invalid} invalid, keywords seen: {keywords:?}", cases.len());
    assert!(invalid > 500);
}

#[test]
fn refuses_a_schema_with_a_keyword_it_does_not_implement() {
    let schema = json!({ "type": "object", "properties": { "a": { "type": "string", "maxLength": 3 } } });
    assert_eq!(unsupported_keywords(&schema), vec!["/properties/a/maxLength"]);
    assert!(Schema::compile(schema).is_err());
}
