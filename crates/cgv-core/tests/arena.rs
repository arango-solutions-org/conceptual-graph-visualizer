//! Mutable arena: delta merge, pins, collapse, scalable layouts, admission ceiling.

use std::collections::BTreeMap;

use serde_json::{json, Value};

fn call(op: &str, input: &Value) -> Value {
    let raw = cgv_core::call(op, &input.to_string());
    serde_json::from_str(&raw).unwrap_or_else(|err| panic!("{op} returned {raw}: {err}"))
}

fn ok(value: &Value) -> &Value {
    assert!(value.get("error").is_none(), "{value}");
    &value["ok"]
}

fn ontology() -> Value {
    json!({ "ref": { "ontology_id": "arena" } })
}

fn spec(algorithm: &str, theme: &str) -> Value {
    json!({
        "id": "arena-spec",
        "palette": { "theme": theme },
        "styles": { "defaults": { "nodeColor": "#112233", "nodeSize": 9 } },
        "layout": { "algorithm": algorithm, "seed": 7 }
    })
}

fn open() -> u64 {
    let opened = call("openArena", &json!({ "ontology": ontology() }));
    ok(&opened)["handle"].as_u64().expect("handle")
}

/// With an ontology that says that `name` names an account.
fn open_named() -> u64 {
    let classes = json!([{ "iri": "Account", "label": "Account", "labelProperty": "name" }]);
    let opened = call("openArena", &json!({ "ontology": { "ref": { "ontology_id": "named" }, "classes": classes } }));
    ok(&opened)["handle"].as_u64().expect("handle")
}

fn close(handle: u64) {
    call("closeArena", &json!({ "handle": handle }));
}

fn node(handle: u64, id: &str) -> Value {
    let described = call("describeArena", &json!({ "handle": handle }));
    ok(&described)["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == id)
        .unwrap_or_else(|| panic!("missing {id} in {}", described))
        .clone()
}

#[test]
fn delta_promotes_partial_attributes_and_keeps_coordinates() {
    let handle = open();
    let first = call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [{
                "id": "a",
                "label": "A",
                "classes": ["A"],
                "attributes": { "riskScore": null },
                "attributeState": { "riskScore": "partial" },
                "provenance": { "citations": [{ "query": "one" }] },
                "x": 8.0,
                "y": 9.0
            }]
        }),
    );
    assert_eq!(ok(&first)["upserted"][0]["attributeState"]["riskScore"], "partial");

    let second = call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [{
                "id": "a",
                "label": "A2",
                "classes": ["B"],
                "attributes": { "riskScore": 0.5 },
                "provenance": { "citations": [{ "query": "one" }, { "query": "two" }] },
                "x": 100.0,
                "y": 100.0
            }]
        }),
    );
    let merged = &ok(&second)["upserted"][0];
    assert_eq!(merged["x"], 8.0);
    assert_eq!(merged["y"], 9.0);
    assert_eq!(merged["label"], "A2");
    assert_eq!(merged["classes"], json!(["A", "B"]));
    assert_eq!(merged["attributes"]["riskScore"], 0.5);
    assert_eq!(merged["attributeState"]["riskScore"], "present");
    assert_eq!(merged["citations"], json!([{ "query": "one" }, { "query": "two" }]));
    close(handle);
}

#[test]
fn a_delta_that_did_not_load_an_attribute_leaves_the_known_one() {
    let handle = open();
    let node = |fields: Value| {
        let mut node = json!({ "id": "a", "label": "A" });
        node.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        ok(&call("applyDelta", &json!({ "handle": handle, "upsertNodes": [node] })))["upserted"][0].clone()
    };
    node(json!({ "attributes": { "riskScore": 0.5 }, "attributeState": { "tier": "null" } }));
    let partial = json!({ "riskScore": "partial", "tier": "partial", "name": "partial" });
    let merged = node(json!({ "attributeState": partial }));
    assert_eq!(merged["attributes"]["riskScore"], 0.5);
    assert_eq!(merged["attributeState"], json!({ "riskScore": "present", "tier": "null", "name": "partial" }));
    close(handle);
}

#[test]
fn a_value_that_a_later_answer_withholds_is_forgotten() {
    let handle = open();
    let merged = |kind: &str, fields: Value| {
        let mut part = json!({ "id": kind, "label": "A", "source": "node", "target": "node" });
        part.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        let list = if kind == "node" { "upsertNodes" } else { "upsertEdges" };
        ok(&call("applyDelta", &json!({ "handle": handle, list: [part] })));
        let all = ok(&call("describeArena", &json!({ "handle": handle }))).clone();
        all["nodes"][0].clone()
    };
    let shown = merged("node", json!({ "attributes": { "name": "Aster" } }));
    assert_eq!(shown["attributes"], json!({ "name": "Aster" }));
    let hidden = merged("node", json!({ "label": "A-1", "attributeState": { "name": "masked" } }));
    assert_eq!((&hidden["attributes"], &hidden["attributeState"]), (&json!({}), &json!({ "name": "masked" })));
    assert_eq!(hidden["label"], "A-1");
    // Not read this time: that it is withheld is still known.
    let hidden = merged("node", json!({ "attributeState": { "name": "partial" } }));
    assert_eq!(hidden["attributeState"], json!({ "name": "masked" }));
    // A host that sends both has made a mistake. The value is not kept.
    let hidden = merged("node", json!({ "attributes": { "name": "Aster" }, "attributeState": { "name": "masked" } }));
    assert_eq!((&hidden["attributes"], &hidden["attributeState"]), (&json!({}), &json!({ "name": "masked" })));
    let shown = merged("node", json!({ "attributes": { "name": "Aster" } }));
    assert_eq!(
        (&shown["attributes"], &shown["attributeState"]),
        (&json!({ "name": "Aster" }), &json!({ "name": "present" }))
    );
    close(handle);
}

#[test]
fn a_withheld_name_is_no_label() {
    let handle = open_named();
    let send = |fields: Value| {
        let mut node = json!({ "id": "n" });
        node.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        ok(&call("applyDelta", &json!({ "handle": handle, "upsertNodes": [node] })))["upserted"][0]["label"].clone()
    };
    assert_eq!(send(json!({ "label": "Aster", "attributes": { "name": "Aster", "risk": 1 } })), "Aster");
    // It names the node by something else.
    assert_eq!(send(json!({ "attributeState": { "risk": "masked" } })), "Aster");
    assert_eq!(send(json!({ "attributeState": { "name": "masked" } })), "n");
    // A host that sends it, in both places. And a label of which nobody said where it is from.
    assert_eq!(
        send(json!({ "label": "Aster", "attributes": { "name": "Aster" }, "attributeState": { "name": "masked" } })),
        "n"
    );
    send(json!({ "label": "Aster", "attributeState": { "name": "partial" } }));
    assert_eq!(send(json!({ "attributeState": { "name": "masked" } })), "n");
    let edge = json!({ "id": "e", "source": "n", "target": "n", "label": "Aster", "attributes": { "by": "Aster" },
        "attributeState": { "by": "masked" } });
    ok(&call("applyDelta", &json!({ "handle": handle, "upsertEdges": [edge] })));
    let all = ok(&call("describeArena", &json!({ "handle": handle }))).clone();
    assert!(!all.to_string().contains("Aster"), "{all}");
    close(handle);
}

#[test]
fn no_undo_brings_back_what_a_later_answer_withholds() {
    let handle = open_named();
    let ends = json!({ "source": "n", "target": "n" });
    let send = |fields: Value| {
        let [mut node, mut edge] = [json!({ "id": "n" }), json!({ "id": "e" })];
        edge.as_object_mut().unwrap().extend(ends.as_object().unwrap().clone());
        for part in [&mut node, &mut edge] {
            part.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        }
        ok(&call("applyDelta", &json!({ "handle": handle, "upsertNodes": [node], "upsertEdges": [edge] })));
    };
    send(json!({ "label": "Aster", "attributes": { "name": "Aster", "city": "Bonn" } }));
    send(json!({ "attributes": { "name": "Aster", "city": "Kiel" } }));
    send(json!({ "attributes": { "name": "Birch" } }));
    send(json!({ "label": "A-1", "attributeState": { "name": "masked" } }));
    for step in ["undoArena", "undoArena", "undoArena", "redoArena", "redoArena", "redoArena"] {
        let back = ok(&call(step, &json!({ "handle": handle }))).clone();
        let all = ok(&call("describeArena", &json!({ "handle": handle }))).clone();
        assert!(!format!("{back}{all}").contains("Aster"), "{step}: {back} {all}");
        assert_eq!(all["nodes"][0]["attributeState"]["name"], "masked", "{step}");
    }
    close(handle);
}

#[test]
fn a_short_colour_is_packed_like_a_long_one() {
    let handle = open();
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": [{ "id": "a", "label": "A" }] }));
    for color in ["#f00", "#ff0000"] {
        let mut spec = spec("grid", "dark");
        spec["styles"]["defaults"]["unknownClassColor"] = json!(color);
        ok(&call("resolveArena", &json!({ "handle": handle, "spec": spec })));
        assert_eq!(ok(&call("arenaColumns", &json!({ "handle": handle })))["color"][0], 0xff00_00ff_u32, "{color}");
    }
    close(handle);
}

#[test]
fn pinned_coordinates_survive_deltas_and_theme_repaints() {
    let handle = open();
    call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [{ "id": "a", "label": "A", "x": 3.25, "y": -1.5 }],
            "upsertEdges": []
        }),
    );
    call("pinPositions", &json!({ "handle": handle, "positions": { "a": { "x": 3.25, "y": -1.5 } } }));
    call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [{ "id": "a", "label": "renamed", "x": 99.0, "y": 99.0 }]
        }),
    );
    call("resolveArena", &json!({ "handle": handle, "spec": spec("grid", "dark"), "theme": "dark" }));
    let dark = ok(&call("arenaColumns", &json!({ "handle": handle })))["color"][0].as_u64().unwrap();
    call("resolveArena", &json!({ "handle": handle, "spec": spec("circular", "light"), "theme": "light" }));
    let kept = node(handle, "a");
    assert_eq!(kept["x"], 3.25);
    assert_eq!(kept["y"], -1.5);
    assert_eq!(kept["pinned"], true);
    assert_eq!(kept["label"], "renamed");
    let columns = call("arenaColumns", &json!({ "handle": handle }));
    let light = ok(&columns)["color"][0].as_u64().unwrap();
    assert_ne!(dark, light, "a theme repaint should change the packed color");
    assert_ne!(dark, 0);
    assert_ne!(light, 0);
    assert_eq!(ok(&columns)["size"][0], 9.0);
    assert_eq!(ok(&columns)["shape"][0], 0);
    assert_eq!(ok(&columns)["flags"][0].as_u64().unwrap() & 1, 1);
    close(handle);
}

#[test]
fn collapse_keeps_pinned_leaves_and_bridge_nodes() {
    let handle = open();
    call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [
                { "id": "S", "label": "seed" },
                { "id": "L", "label": "leaf" },
                { "id": "P", "label": "pinned leaf" },
                { "id": "B", "label": "bridge" },
                { "id": "X", "label": "other" }
            ],
            "upsertEdges": [
                { "id": "eL", "source": "S", "target": "L" },
                { "id": "eP", "source": "S", "target": "P" },
                { "id": "eB", "source": "S", "target": "B" },
                { "id": "eX", "source": "B", "target": "X" }
            ]
        }),
    );
    call("pinPositions", &json!({ "handle": handle, "positions": { "P": { "x": 1.0, "y": 2.0 } } }));
    let collapsed = call("collapseNeighborhood", &json!({ "handle": handle, "seedId": "S" }));
    assert_eq!(ok(&collapsed)["removedNodeIds"], json!(["L"]));
    assert_eq!(ok(&collapsed)["nodeIds"], json!(["B", "P", "S", "X"]));
    assert!(ok(&collapsed)["edgeIds"].as_array().unwrap().iter().all(|id| id != "eL"));
    assert_eq!(node(handle, "P")["x"], 1.0);
    close(handle);
}

#[test]
fn collapse_goes_past_the_classes_of_the_nodes() {
    let handle = open();
    let of = |id: &str, node: &str, class: &str| json!({ "id": id, "source": node, "target": class, "property": "http://www.w3.org/1999/02/22-rdf-syntax-ns#type" });
    let nodes = ["S", "L", "M", "Account", "Bank"].map(|id| json!({ "id": id, "label": id }));
    call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": nodes,
            "upsertEdges": [
                { "id": "eL", "source": "S", "target": "L" },
                { "id": "eM", "source": "M", "target": "S" },
                of("tS", "S", "Account"), of("tL", "L", "Bank"), of("tM", "M", "Bank")
            ]
        }),
    );
    let collapsed = call("collapseNeighborhood", &json!({ "handle": handle, "seedId": "S" }));
    assert_eq!(ok(&collapsed)["removedNodeIds"], json!(["L", "M"]), "their class does not hold them");
    assert_eq!(ok(&collapsed)["nodeIds"], json!(["Account", "Bank", "S"]), "and is no neighbour itself");
    assert_eq!(ok(&collapsed)["edgeIds"], json!(["tS"]));
    close(handle);
}

#[test]
fn anchored_radial_expansion_leaves_the_seed_where_it_is() {
    let handle = open();
    call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [
                { "id": "seed", "label": "seed", "x": 10.0, "y": 20.0 },
                { "id": "next", "label": "next" }
            ],
            "upsertEdges": [{ "id": "e", "source": "seed", "target": "next" }],
            "anchorSeedIds": ["seed"]
        }),
    );
    call("resolveArena", &json!({ "handle": handle, "spec": spec("forceAtlas2", "dark") }));
    let seed = node(handle, "seed");
    let next = node(handle, "next");
    assert_eq!(seed["x"], 10.0);
    assert_eq!(seed["y"], 20.0);
    let dx = next["x"].as_f64().unwrap() - 10.0;
    let dy = next["y"].as_f64().unwrap() - 20.0;
    let distance = (dx * dx + dy * dy).sqrt();
    assert!(distance > 60.0 && distance < 68.0, "neighbor landed at distance {distance}");
    close(handle);
}

#[test]
fn scalable_layouts_are_deterministic() {
    let chain = json!({
        "nodes": ["c", "a", "b"],
        "edges": [["e2", "b", "c"], ["e1", "a", "b"]],
        "algorithm": "layeredDag",
        "seed": 1
    });
    let layered = call("layout", &chain);
    assert_eq!(ok(&layered)["ids"], json!(["a", "b", "c"]));
    assert_eq!(ok(&layered)["xy"], json!([0.0, 0.0, 0.0, 100.0, 0.0, 200.0]));
    assert_eq!(ok(&layered), ok(&call("layout", &chain)));

    let roots = json!({
        "nodes": ["b", "a", "c"],
        "edges": [["e", "a", "c"], ["f", "b", "c"]],
        "algorithm": "layeredDag",
        "seed": 4
    });
    assert_eq!(ok(&call("layout", &roots))["xy"], json!([0.0, 0.0, 100.0, 0.0, 0.0, 100.0]));

    let graph = json!({
        "nodes": ["n3", "n1", "n5", "n2", "n4"],
        "edges": [["e1", "n1", "n2"], ["e2", "n2", "n3"], ["e3", "n3", "n1"], ["e4", "n4", "n5"]],
        "seed": 42
    });
    let mut barnes = graph.clone();
    barnes["algorithm"] = json!("barnesHut");
    let mut linlog = graph.clone();
    linlog["algorithm"] = json!("linLog");
    let mut radial = graph.clone();
    radial["algorithm"] = json!("radial");
    let once = call("layout", &barnes);
    assert_eq!(ok(&once)["ids"], json!(["n1", "n2", "n3", "n4", "n5"]));
    assert_eq!(ok(&once), ok(&call("layout", &barnes)));
    assert_ne!(ok(&once)["xy"], ok(&call("layout", &linlog))["xy"]);
    let mut other_seed = barnes.clone();
    other_seed["seed"] = json!(7);
    assert_ne!(ok(&once)["xy"], ok(&call("layout", &other_seed))["xy"]);
    assert_eq!(ok(&call("layout", &radial)), ok(&call("layout", &radial)));
    let mut radial_seed = radial.clone();
    radial_seed["seed"] = json!(9);
    assert_ne!(ok(&call("layout", &radial))["xy"], ok(&call("layout", &radial_seed))["xy"]);
    for value in ok(&once)["xy"].as_array().unwrap() {
        assert!(value.as_f64().unwrap().is_finite());
    }
}

#[test]
fn step_layout_matches_one_shot_barnes_hut_and_pins_stay() {
    let graph = json!({
        "nodes": ["b", "a", "c"],
        "edges": [["e", "a", "b"], ["f", "b", "c"]],
        "algorithm": "barnesHut",
        "seed": 11
    });
    let once = ok(&call("layout", &graph))["xy"].clone();

    let run = |pin: bool| {
        let handle = open();
        call(
            "applyDelta",
            &json!({
                "handle": handle,
                "upsertNodes": [
                    { "id": "a", "label": "a" },
                    { "id": "b", "label": "b" },
                    { "id": "c", "label": "c" }
                ],
                "upsertEdges": [
                    { "id": "e", "source": "a", "target": "b" },
                    { "id": "f", "source": "b", "target": "c" }
                ]
            }),
        );
        if pin {
            call("pinPositions", &json!({ "handle": handle, "positions": { "a": { "x": 5.0, "y": 6.0 } } }));
        }
        let stepped =
            call("stepLayout", &json!({ "handle": handle, "ticks": 100, "algorithm": "barnesHut", "seed": 11 }));
        let xy = ok(&stepped)["xy"].clone();
        let settled = ok(&stepped)["settled"].as_bool().unwrap();
        close(handle);
        (xy, settled)
    };
    let (first, settled) = run(false);
    let (second, _) = run(false);
    assert!(settled);
    assert_eq!(first, second);
    assert_eq!(first, once);
    let (pinned, _) = run(true);
    assert_eq!(pinned[0], 5.0);
    assert_eq!(pinned[1], 6.0);
}

#[test]
fn admission_ceiling_refuses_without_changing_the_arena() {
    let handle = open();
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": [{ "id": "keep", "label": "keep" }] }));
    let mut nodes = Vec::with_capacity(50_001);
    for i in 0..50_001 {
        nodes.push(json!({ "id": format!("n{i}"), "label": "n" }));
    }
    let refused = call("applyDelta", &json!({ "handle": handle, "upsertNodes": nodes }));
    assert_eq!(ok(&refused)["refused"]["code"], "ADMISSION_REFUSED");
    assert_eq!(ok(&refused)["refused"]["nodes"], 50_002);
    assert_eq!(ok(&refused)["refused"]["nodeLimit"], 50_000);
    assert_eq!(ok(&call("describeArena", &json!({ "handle": handle })))["nodeCount"], 1);

    let mut edges = Vec::with_capacity(150_001);
    for i in 0..150_001 {
        edges.push(json!({ "id": format!("e{i}"), "source": "keep", "target": "keep" }));
    }
    let refused_edges = call("applyDelta", &json!({ "handle": handle, "upsertEdges": edges }));
    assert_eq!(ok(&refused_edges)["refused"]["code"], "ADMISSION_REFUSED");
    assert_eq!(ok(&refused_edges)["refused"]["edges"], 150_001);
    assert_eq!(ok(&call("describeArena", &json!({ "handle": handle })))["edgeCount"], 0);
    close(handle);
}

/// A 40-node binary tree, stepped until its cold run settles. Returns the handle and the
/// node ids in order.
fn settled_tree() -> (u64, Vec<String>) {
    let handle = open();
    let ids: Vec<String> = (0..40).map(|i| format!("n{i:03}")).collect();
    let nodes: Vec<Value> = ids.iter().map(|id| json!({ "id": id, "label": id })).collect();
    let edges: Vec<Value> = (1..ids.len())
        .map(|i| json!({ "id": format!("e{i:03}"), "source": ids[(i - 1) / 2], "target": ids[i] }))
        .collect();
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": nodes, "upsertEdges": edges }));
    let stepped = call("stepLayout", &json!({ "handle": handle, "ticks": 100 }));
    assert_eq!(ok(&stepped)["settled"], true);
    (handle, ids)
}

fn step(handle: u64, ticks: u32) -> (BTreeMap<String, (f64, f64)>, Value) {
    let stepped = call("stepLayout", &json!({ "handle": handle, "ticks": ticks }));
    let body = ok(&stepped).clone();
    let ids = body["ids"].as_array().unwrap();
    let xy = body["xy"].as_array().unwrap();
    let placed = ids
        .iter()
        .enumerate()
        .map(|(i, id)| {
            (id.as_str().unwrap().to_string(), (xy[2 * i].as_f64().unwrap(), xy[2 * i + 1].as_f64().unwrap()))
        })
        .collect();
    (placed, body)
}

fn largest_move(before: &BTreeMap<String, (f64, f64)>, after: &BTreeMap<String, (f64, f64)>) -> f64 {
    after
        .iter()
        .filter_map(|(id, (x, y))| before.get(id).map(|(bx, by)| ((x - bx).powi(2) + (y - by).powi(2)).sqrt()))
        .fold(0.0, f64::max)
}

#[test]
fn a_settled_layout_with_nothing_changed_stays_still() {
    let (handle, _) = settled_tree();
    let (settled, _) = step(handle, 0);
    let (after, body) = step(handle, 50);
    assert_eq!(largest_move(&settled, &after), 0.0);
    assert_eq!(body["settled"], true);
    close(handle);
}

#[test]
fn removing_a_node_after_settling_keeps_the_layout() {
    // This removal used to restart every node from the seeded circle: survivors moved by
    // about 2,100 units in one tick.
    let (handle, ids) = settled_tree();
    let (settled, _) = step(handle, 0);
    call("applyDelta", &json!({ "handle": handle, "removeNodeIds": [ids[39]] }));
    let (after, body) = step(handle, 25);
    assert!(!after.contains_key(&ids[39]));
    assert_eq!(largest_move(&settled, &after), 0.0);
    assert_eq!(body["settled"], true);
    close(handle);
}

#[test]
fn collapsing_after_settling_keeps_the_layout() {
    let (handle, ids) = settled_tree();
    let (settled, _) = step(handle, 0);
    let collapsed = call("collapseNeighborhood", &json!({ "handle": handle, "seedId": ids[19] }));
    assert_eq!(ok(&collapsed)["removedNodeIds"], json!([ids[39]]));
    let (after, _) = step(handle, 25);
    assert_eq!(largest_move(&settled, &after), 0.0);
    close(handle);
}

#[test]
fn an_edge_added_after_settling_moves_the_layout_gently() {
    // The run used to stop for good at tick 25, so a later edge moved nothing.
    let (handle, ids) = settled_tree();
    let (settled, _) = step(handle, 0);
    let gap = |p: &BTreeMap<String, (f64, f64)>| {
        let (a, b) = (p[&ids[20]], p[&ids[39]]);
        ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt()
    };
    call(
        "applyDelta",
        &json!({ "handle": handle, "upsertEdges": [{ "id": "far", "source": ids[20], "target": ids[39] }] }),
    );
    let (after, body) = step(handle, 25);
    assert!(gap(&after) < gap(&settled) - 50.0, "gap {} -> {}", gap(&settled), gap(&after));
    // A warm run: at most a tenth of the cold temperature, over ten ticks. The radius of a
    // 40-node layout is 720, so no node moves more than 720 / 4 * 0.1 * 5.5 = 99.
    assert!(largest_move(&settled, &after) <= 99.0 + 1e-9);
    assert_eq!(body["tick"], 10);
    assert_eq!(body["settled"], true);
    let (still, _) = step(handle, 25);
    assert_eq!(largest_move(&after, &still), 0.0);
    close(handle);
}

#[test]
fn a_pin_after_settling_pulls_its_neighbours() {
    let (handle, ids) = settled_tree();
    let (settled, _) = step(handle, 0);
    let target = (3000.0, 3000.0);
    call(
        "pinPositions",
        &json!({ "handle": handle, "positions": { ids[1].clone(): { "x": target.0, "y": target.1 } } }),
    );
    let (after, _) = step(handle, 25);
    let reach = |p: (f64, f64)| ((p.0 - target.0).powi(2) + (p.1 - target.1).powi(2)).sqrt();
    assert_eq!(after[&ids[1]], target);
    // n003 is a child of the pinned n001.
    assert!(reach(after[&ids[3]]) < reach(settled[&ids[3]]) - 50.0);
    close(handle);
}

#[test]
fn layered_dag_lays_out_a_chain_at_the_admission_ceiling() {
    // Ids sort against the chain's direction, so the walk starts at the far end. The
    // recursive walk overflowed the WebAssembly stack near 20,000 nodes, and an overflow
    // inside the arena left its lock held, so every later arena call failed.
    let n = 50_000;
    let id = |i: usize| format!("c{:05}", n - 1 - i);
    let nodes: Vec<String> = (0..n).map(id).collect();
    let edges: Vec<Value> = (1..n).map(|i| json!([format!("e{i:05}"), id(i - 1), id(i)])).collect();
    let placed = call("layout", &json!({ "nodes": nodes, "edges": edges, "algorithm": "layeredDag", "seed": 1 }));
    let xy = ok(&placed)["xy"].as_array().unwrap();
    // c00000 is the end of the chain, so it sorts first and sits on the deepest layer.
    assert_eq!(ok(&placed)["ids"][0], "c00000");
    assert_eq!(xy[1], (n - 1) as f64 * 100.0);

    let handle = open();
    let upsert_nodes: Vec<Value> = nodes.iter().map(|id| json!({ "id": id, "label": id })).collect();
    let upsert_edges: Vec<Value> =
        (1..n).map(|i| json!({ "id": format!("e{i:05}"), "source": id(i - 1), "target": id(i) })).collect();
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": upsert_nodes, "upsertEdges": upsert_edges }));
    let stepped = call("stepLayout", &json!({ "handle": handle, "algorithm": "layeredDag" }));
    assert_eq!(ok(&stepped)["xy"][1], (n - 1) as f64 * 100.0);
    close(handle);
}

#[test]
fn a_step_after_new_nodes_keeps_the_resolved_style() {
    // A step that found the node set changed used to rebuild the columns with every node's
    // color, size, and shape at zero, so the canvas drew them invisible until the next resolve.
    let handle = open();
    call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [{ "id": "a", "label": "a" }, { "id": "b", "label": "b" }],
            "upsertEdges": [{ "id": "ab", "source": "a", "target": "b" }]
        }),
    );
    call("resolveArena", &json!({ "handle": handle, "spec": spec("grid", "light"), "theme": "light" }));
    let resolved = ok(&call("arenaColumns", &json!({ "handle": handle }))).clone();
    let light = resolved["color"][0].as_u64().unwrap();
    assert_ne!(light, 0);

    call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [{ "id": "c", "label": "c" }],
            "upsertEdges": [{ "id": "bc", "source": "b", "target": "c" }]
        }),
    );
    let stepped = call("stepLayout", &json!({ "handle": handle, "ticks": 5 }));
    let columns = ok(&call("arenaColumns", &json!({ "handle": handle }))).clone();
    assert_eq!(columns["ids"], json!(["a", "b", "c"]));
    for row in 0..3 {
        // The theme of the last resolve, not the default dark one.
        assert_eq!(columns["color"][row], light, "row {row}");
        assert_eq!(columns["size"][row], 9.0, "row {row}");
        assert_eq!(columns["shape"][row], resolved["shape"][0], "row {row}");
    }
    assert_eq!(columns["edgeIds"], json!(["ab", "bc"]));
    // Positions are the step's, not the resolve's.
    let xy = ok(&stepped)["xy"].as_array().unwrap();
    for row in 0..3 {
        assert_eq!(columns["x"][row].as_f64().unwrap(), xy[2 * row].as_f64().unwrap() as f32 as f64);
    }

    // A pin after another node arrives repaints too, without placing the new node.
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": [{ "id": "d", "label": "d" }] }));
    call("pinPositions", &json!({ "handle": handle, "positions": { "a": { "x": 1.0, "y": 2.0 } } }));
    assert_eq!(node(handle, "d")["placed"], false);
    let pinned = ok(&call("arenaColumns", &json!({ "handle": handle }))).clone();
    assert_eq!(pinned["color"][3], light);
    assert_eq!(pinned["flags"][0].as_u64().unwrap() & 1, 1);
    close(handle);
}

#[test]
fn a_step_on_an_arena_never_resolved_still_has_position_columns() {
    let handle = open();
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": [{ "id": "a", "label": "a" }] }));
    call("stepLayout", &json!({ "handle": handle }));
    let columns = ok(&call("arenaColumns", &json!({ "handle": handle }))).clone();
    assert_eq!(columns["ids"], json!(["a"]));
    // No spec has been given, so there is nothing to style with.
    assert_eq!(columns["size"][0], 0.0);
    close(handle);
}

/// The arena's graph without its history flags, for comparing states.
fn graph(handle: u64) -> Value {
    let mut described = ok(&call("describeArena", &json!({ "handle": handle }))).clone();
    let body = described.as_object_mut().unwrap();
    body.remove("canUndo");
    body.remove("canRedo");
    described
}

fn undo(handle: u64) -> Value {
    ok(&call("undoArena", &json!({ "handle": handle }))).clone()
}

fn redo(handle: u64) -> Value {
    ok(&call("redoArena", &json!({ "handle": handle }))).clone()
}

#[test]
fn undo_reverses_a_delta_and_redo_puts_it_back() {
    let handle = open();
    call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [{ "id": "a", "label": "A", "x": 1.0, "y": 2.0 }, { "id": "b", "label": "B", "x": 3.0, "y": 4.0 }],
            "upsertEdges": [{ "id": "ab", "source": "a", "target": "b" }]
        }),
    );
    let before = graph(handle);
    call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [{ "id": "a", "label": "renamed", "attributes": { "k": 1 } }, { "id": "c", "label": "C" }],
            "upsertEdges": [{ "id": "bc", "source": "b", "target": "c" }],
            "removeEdgeIds": ["ab"],
            "anchorSeedIds": ["c"],
            "meta": { "query": "second" }
        }),
    );
    let after = graph(handle);
    assert_ne!(before, after);

    let undone = undo(handle);
    assert_eq!(graph(handle), before);
    assert_eq!(undone["canUndo"], true);
    assert_eq!(undone["canRedo"], true);
    let delta = &undone["delta"];
    assert_eq!(delta["removeNodeIds"], json!(["c"]));
    assert_eq!(delta["removeEdgeIds"], json!(["bc"]));
    assert_eq!(delta["upsertEdges"][0]["id"], "ab");
    assert_eq!(delta["upsertNodes"][0]["label"], "A");
    assert_eq!(delta["anchorSeedIds"], json!([]));
    assert_eq!(delta["meta"], Value::Null);

    let redone = redo(handle);
    assert_eq!(graph(handle), after);
    assert_eq!(redone["delta"]["removeEdgeIds"], json!(["ab"]));
    assert_eq!(redone["canRedo"], false);

    // Back to the very start, and no further.
    undo(handle);
    undo(handle);
    assert_eq!(ok(&call("describeArena", &json!({ "handle": handle })))["nodeCount"], 0);
    let nothing = undo(handle);
    assert_eq!(nothing["delta"], Value::Null);
    assert_eq!(nothing["canUndo"], false);
    close(handle);
}

#[test]
fn a_new_change_after_undo_ends_redo() {
    let handle = open();
    let first = call("applyDelta", &json!({ "handle": handle, "upsertNodes": [{ "id": "a", "label": "A" }] }));
    assert_eq!((ok(&first)["canUndo"].clone(), ok(&first)["canRedo"].clone()), (json!(true), json!(false)));
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": [{ "id": "b", "label": "B" }] }));
    assert_eq!(undo(handle)["canRedo"], true);
    let pinned = call("pinPositions", &json!({ "handle": handle, "positions": { "a": { "x": 1.0, "y": 1.0 } } }));
    assert_eq!(ok(&pinned)["canRedo"], false);
    undo(handle);
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": [{ "id": "c", "label": "C" }] }));
    let nothing = redo(handle);
    assert_eq!(nothing["delta"], Value::Null);
    assert!(graph(handle)["nodes"].as_array().unwrap().iter().all(|node| node["id"] != "b"));
    close(handle);
}

#[test]
fn a_refused_delta_is_not_remembered() {
    let handle = open();
    let nodes: Vec<Value> = (0..50_001).map(|i| json!({ "id": format!("n{i}"), "label": "n" })).collect();
    let refused = call("applyDelta", &json!({ "handle": handle, "upsertNodes": nodes }));
    assert_eq!(ok(&refused)["refused"]["code"], "ADMISSION_REFUSED");
    assert_eq!(ok(&call("describeArena", &json!({ "handle": handle })))["canUndo"], false);
    close(handle);
}

#[test]
fn undoing_a_removal_brings_the_node_back_where_it_was() {
    let (handle, ids) = settled_tree();
    let (settled, _) = step(handle, 0);
    let before = graph(handle);
    call("applyDelta", &json!({ "handle": handle, "removeNodeIds": [ids[1]] }));
    let undone = undo(handle);
    assert_eq!(graph(handle), before);
    // n001 links to n000, n003, and n004.
    let edges: Vec<&str> =
        undone["delta"]["upsertEdges"].as_array().unwrap().iter().map(|edge| edge["id"].as_str().unwrap()).collect();
    assert_eq!(edges, ["e001", "e003", "e004"]);
    // The layout takes the node back without scattering the rest.
    let (after, body) = step(handle, 100);
    assert!(largest_move(&settled, &after) <= 99.0 + 1e-9);
    assert_eq!(body["settled"], true);
    close(handle);
}

#[test]
fn undoing_a_collapse_restores_the_neighbourhood() {
    let (handle, ids) = settled_tree();
    let before = graph(handle);
    let collapsed = call("collapseNeighborhood", &json!({ "handle": handle, "seedId": ids[19] }));
    assert_eq!(ok(&collapsed)["removedNodeIds"], json!([ids[39]]));
    undo(handle);
    assert_eq!(graph(handle), before);
    redo(handle);
    assert!(graph(handle)["nodes"].as_array().unwrap().iter().all(|node| node["id"] != ids[39].as_str()));
    close(handle);
}

/// A hub `S` with as many leaves, each linked to it by two edges, and a link to itself.
fn hub(leaves: usize) -> u64 {
    let handle = open();
    let ids: Vec<String> = (0..leaves).map(|i| format!("n{i:05}")).collect();
    let mut nodes: Vec<Value> = ids.iter().map(|id| json!({ "id": id, "label": id })).collect();
    nodes.push(json!({ "id": "S", "label": "seed" }));
    let mut edges = vec![json!({ "id": "self", "source": "S", "target": "S" })];
    for id in &ids {
        edges.push(json!({ "id": format!("out {id}"), "source": "S", "target": id }));
        edges.push(json!({ "id": format!("in {id}"), "source": id, "target": "S" }));
    }
    ok(&call("applyDelta", &json!({ "handle": handle, "upsertNodes": nodes, "upsertEdges": edges })));
    handle
}

#[test]
fn collapse_goes_by_every_link_between_neighbours() {
    let handle = hub(5);
    // Two neighbours that are linked to each other stay, and one that is linked to itself does not.
    let edges = json!([
        { "id": "both", "source": "n00001", "target": "n00000" },
        { "id": "loop", "source": "n00002", "target": "n00002" }
    ]);
    ok(&call("applyDelta", &json!({ "handle": handle, "upsertEdges": edges })));
    let before = graph(handle);
    let collapsed = call("collapseNeighborhood", &json!({ "handle": handle, "seedId": "S" }));
    let collapsed = ok(&collapsed);
    assert_eq!(collapsed["removedNodeIds"], json!(["n00002", "n00003", "n00004"]));
    assert_eq!(
        collapsed["removedEdgeIds"],
        json!(["in n00002", "in n00003", "in n00004", "loop", "out n00002", "out n00003", "out n00004"])
    );
    assert_eq!(collapsed["nodeIds"], json!(["S", "n00000", "n00001"]));
    assert_eq!(collapsed["edgeIds"], json!(["both", "in n00000", "in n00001", "out n00000", "out n00001", "self"]));
    undo(handle);
    assert_eq!(graph(handle), before);
    close(handle);
}

#[test]
fn a_large_hub_collapses_in_a_moment() {
    let handle = hub(16_000);
    let started = std::time::Instant::now();
    let collapsed = call("collapseNeighborhood", &json!({ "handle": handle, "seedId": "S" }));
    // Going through every edge for each neighbour took half a minute in a build without optimisation.
    assert!(started.elapsed().as_secs() < 10, "took {:?}", started.elapsed());
    assert_eq!(ok(&collapsed)["removedNodeIds"].as_array().unwrap().len(), 16_000);
    assert_eq!(ok(&collapsed)["removedEdgeIds"].as_array().unwrap().len(), 32_000);
    assert_eq!(ok(&collapsed)["edgeIds"], json!(["self"]));
    close(handle);
}

#[test]
fn undoing_a_pin_moves_the_node_back_and_frees_it() {
    let (handle, ids) = settled_tree();
    let before = graph(handle);
    let was = node(handle, &ids[1]);
    call("pinPositions", &json!({ "handle": handle, "positions": { ids[1].clone(): { "x": 3000.0, "y": 3000.0 } } }));
    undo(handle);
    assert_eq!(graph(handle), before);
    let now = node(handle, &ids[1]);
    assert_eq!(
        (now["x"].clone(), now["y"].clone(), now["pinned"].clone()),
        (was["x"].clone(), was["y"].clone(), json!(false))
    );
    // The simulation sees the node free and back in place: a step does not drag it to the pin.
    let (after, _) = step(handle, 10);
    let (x, y) = after[&ids[1]];
    assert!(((x - 3000.0).powi(2) + (y - 3000.0).powi(2)).sqrt() > 1000.0);
    redo(handle);
    let pinned = node(handle, &ids[1]);
    assert_eq!(
        (pinned["x"].clone(), pinned["y"].clone(), pinned["pinned"].clone()),
        (json!(3000.0), json!(3000.0), json!(true))
    );
    let columns = ok(&call("arenaColumns", &json!({ "handle": handle }))).clone();
    assert!(columns.get("ids").is_some());
    close(handle);
}

#[test]
fn undoing_an_unpin_pins_the_node_again() {
    let handle = open();
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": [{ "id": "a", "label": "A" }] }));
    call("pinPositions", &json!({ "handle": handle, "positions": { "a": { "x": 5.0, "y": 6.0 } } }));
    call("unpinNodes", &json!({ "handle": handle, "nodeIds": ["a"] }));
    assert_eq!(node(handle, "a")["pinned"], false);
    undo(handle);
    assert_eq!(node(handle, "a")["pinned"], true);
    assert_eq!(node(handle, "a")["x"], 5.0);
    close(handle);
}

#[test]
fn undoing_a_relabel_keeps_where_the_layout_moved_the_node() {
    let (handle, ids) = settled_tree();
    call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [{ "id": ids[20], "label": "renamed" }],
            "upsertEdges": [{ "id": "far", "source": ids[20], "target": ids[39] }]
        }),
    );
    let (moved, _) = step(handle, 10);
    undo(handle);
    let now = node(handle, &ids[20]);
    assert_eq!(now["label"], ids[20].as_str());
    // Layout is not undone: the node stays where the steps since put it.
    assert_eq!((now["x"].as_f64().unwrap(), now["y"].as_f64().unwrap()), moved[&ids[20]]);
    assert!(graph(handle)["edges"].as_array().unwrap().iter().all(|edge| edge["id"] != "far"));
    close(handle);
}

#[test]
fn history_keeps_the_last_hundred_changes() {
    let handle = open();
    for i in 0..101 {
        call("applyDelta", &json!({ "handle": handle, "upsertNodes": [{ "id": format!("n{i:03}"), "label": "n" }] }));
    }
    for _ in 0..100 {
        assert!(!undo(handle)["delta"].is_null());
    }
    assert!(undo(handle)["delta"].is_null());
    // The first change is past the limit, so its node stays.
    assert_eq!(ok(&call("describeArena", &json!({ "handle": handle })))["nodeCount"], 1);
    close(handle);
}

#[test]
fn resolve_can_return_the_full_answer_in_column_order() {
    let handle = open();
    call(
        "applyDelta",
        &json!({
            "handle": handle,
            "upsertNodes": [{ "id": "b", "label": "Bee" }, { "id": "a", "label": "Ay" }],
            "upsertEdges": [{ "id": "ab", "source": "a", "target": "b", "label": "links" }]
        }),
    );
    let plain = ok(&call("resolveArena", &json!({ "handle": handle, "spec": spec("grid", "dark") }))).clone();
    assert!(plain.get("resolved").is_none());
    let full =
        ok(&call("resolveArena", &json!({ "handle": handle, "spec": spec("grid", "dark"), "resolved": true }))).clone();
    assert_eq!(full["ids"], json!(["a", "b"]));
    let resolved = &full["resolved"];
    let strings = resolved["strings"].as_array().unwrap();
    let labels: Vec<&str> = resolved["nodes"]["label"]
        .as_array()
        .unwrap()
        .iter()
        .map(|at| strings[at.as_u64().unwrap() as usize].as_str().unwrap())
        .collect();
    assert_eq!(labels, ["Ay", "Bee"]);
    assert_eq!(resolved["edges"]["width"].as_array().unwrap().len(), 1);
    assert_eq!(resolved["theme"], "dark");
    let x = resolved["nodes"]["x"].as_array().unwrap();
    assert_eq!(x[0].as_f64().unwrap(), node(handle, "a")["x"].as_f64().unwrap());

    let stepped = ok(&call("stepLayout", &json!({ "handle": handle, "ticks": 1 }))).clone();
    assert_eq!(stepped["edgeIds"], json!(["ab"]));
    close(handle);
}

#[test]
fn a_provisional_position_is_only_where_a_node_starts() {
    for provisional in [false, true] {
        let (handle, ids) = settled_tree();
        let (settled, _) = step(handle, 0);
        let newcomers: Vec<Value> = (0..20)
            .map(|i| json!({ "id": format!("m{i:03}"), "x": 5.0 * i as f64, "y": 3.0, "provisional": provisional }))
            .collect();
        call("applyDelta", &json!({ "handle": handle, "upsertNodes": newcomers }));
        assert_eq!(node(handle, "m004")["x"], 20.0);
        let (after, body) = step(handle, 10);
        // Ten ticks end a warm run. A cold one goes on, around what is settled.
        assert_eq!(body["settled"], !provisional);
        assert_eq!(ids.iter().all(|id| after[id] == settled[id]), provisional);
        close(handle);
    }
}

#[test]
fn nodes_a_resolve_placed_get_a_full_layout_around_the_settled_ones() {
    // A resolve gives new nodes a position so they can be drawn. The step after it used to take
    // that for a real position and run only a short warm reheat, so newcomers stayed where the
    // resolve put them.
    let (handle, ids) = settled_tree();
    let (settled, _) = step(handle, 0);
    let newcomers: Vec<Value> = (0..20).map(|i| json!({ "id": format!("m{i:03}"), "label": "m" })).collect();
    let links: Vec<Value> =
        (0..20).map(|i| json!({ "id": format!("f{i:03}"), "source": ids[i], "target": format!("m{i:03}") })).collect();
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": newcomers, "upsertEdges": links }));
    call("resolveArena", &json!({ "handle": handle, "spec": spec("circular", "dark") }));
    let drawn = graph(handle);
    let (after, body) = step(handle, 10);
    // A cold run: ten ticks in, it is still going.
    assert_eq!(body["tick"], 10);
    assert_eq!(body["settled"], false);
    let start = |id: &str| {
        let node = drawn["nodes"].as_array().unwrap().iter().find(|node| node["id"] == id).unwrap();
        (node["x"].as_f64().unwrap(), node["y"].as_f64().unwrap())
    };
    let moved = |id: &str| {
        let (x, y) = start(id);
        let (ax, ay) = after[id];
        ((ax - x).powi(2) + (ay - y).powi(2)).sqrt()
    };
    // The layout on screen holds still while the newcomers find room around it.
    assert!(ids.iter().all(|id| after[id] == settled[id]));
    assert!((0..20).map(|i| moved(&format!("m{i:03}"))).fold(0.0, f64::max) > 50.0);
    let (_, done) = step(handle, 100);
    assert_eq!(done["settled"], true);
    close(handle);
}

#[test]
fn prevent_overlap_spreads_nodes_by_the_size_they_were_drawn_at() {
    let nearest = |prevent: bool| {
        let handle = open();
        let ids: Vec<String> = (0..14).map(|i| format!("n{i:02}")).collect();
        let nodes: Vec<Value> = ids.iter().map(|id| json!({ "id": id, "label": id })).collect();
        let edges: Vec<Value> =
            ids[1..].iter().map(|id| json!({ "id": format!("e-{id}"), "source": "n00", "target": id })).collect();
        call("applyDelta", &json!({ "handle": handle, "upsertNodes": nodes, "upsertEdges": edges }));
        let mut large = spec("circular", "arango");
        large["styles"]["defaults"]["nodeSize"] = json!(60);
        ok(&call("resolveArena", &json!({ "handle": handle, "spec": large })));
        // In single ticks, as the canvas runs it.
        let mut last = Value::Null;
        for _ in 0..100 {
            last = call("stepLayout", &json!({ "handle": handle, "ticks": 1, "preventOverlap": prevent }));
        }
        assert_eq!(ok(&last)["settled"], true);
        close(handle);
        let xy: Vec<f64> = last["ok"]["xy"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
        let mut nearest = f64::INFINITY;
        for i in 0..ids.len() {
            for j in i + 1..ids.len() {
                let (dx, dy) = (xy[2 * i] - xy[2 * j], xy[2 * i + 1] - xy[2 * j + 1]);
                nearest = nearest.min((dx * dx + dy * dy).sqrt());
            }
        }
        nearest
    };
    assert!(nearest(false) < 120.0, "{}", nearest(false));
    // Two radii of 60, stretched to the corners of the widest shape, and a gap for each.
    assert!(nearest(true) > 165.0, "{}", nearest(true));
}

#[test]
fn a_second_expansion_does_not_freeze_the_first_half_laid_out() {
    let (handle, ids) = settled_tree();
    let (settled, _) = step(handle, 0);
    let expand = |prefix: &str, from: &str| {
        let nodes: Vec<Value> = (0..12).map(|i| json!({ "id": format!("{prefix}{i:02}"), "label": "" })).collect();
        let edges: Vec<Value> = (0..12)
            .map(|i| json!({ "id": format!("e{prefix}{i:02}"), "source": from, "target": format!("{prefix}{i:02}") }))
            .collect();
        call(
            "applyDelta",
            &json!({ "handle": handle, "upsertNodes": nodes, "upsertEdges": edges, "anchorSeedIds": [from] }),
        );
        call("resolveArena", &json!({ "handle": handle, "spec": spec("circular", "dark") }));
    };
    expand("x", &ids[0]);
    let (early, body) = step(handle, 10);
    assert_eq!(body["settled"], false);
    expand("y", &ids[1]);
    let (late, body) = step(handle, 100);
    assert_eq!(body["settled"], true);
    let moved = |id: &str| ((late[id].0 - early[id].0).powi(2) + (late[id].1 - early[id].1).powi(2)).sqrt();
    let furthest = (0..12).map(|i| moved(&format!("x{i:02}"))).fold(0.0, f64::max);
    assert!(furthest > 1.0, "{furthest}");
    // What had come to rest before either still holds.
    assert!(ids.iter().all(|id| late[id] == settled[id]));
    close(handle);
}

#[test]
fn undo_and_redo_in_the_middle_of_a_run_end_in_a_full_layout() {
    let (handle, ids) = settled_tree();
    let (settled, _) = step(handle, 0);
    let nodes: Vec<Value> = (0..20).map(|i| json!({ "id": format!("x{i:02}"), "label": "" })).collect();
    let edges: Vec<Value> =
        (0..20).map(|i| json!({ "id": format!("ex{i:02}"), "source": ids[i], "target": format!("x{i:02}") })).collect();
    call("applyDelta", &json!({ "handle": handle, "upsertNodes": nodes, "upsertEdges": edges }));
    call("resolveArena", &json!({ "handle": handle, "spec": spec("circular", "dark") }));
    step(handle, 2);
    ok(&call("undoArena", &json!({ "handle": handle })));
    step(handle, 1);
    ok(&call("redoArena", &json!({ "handle": handle })));
    let (_, body) = step(handle, 10);
    assert_eq!(body["settled"], false, "a cold run, not a short warm one");
    let (after, body) = step(handle, 100);
    assert_eq!(body["settled"], true);
    assert!(ids.iter().all(|id| after[id] == settled[id]), "what had settled holds still");
    close(handle);
}

/// A star around `h`, resolved with nodes of `size` that grow with their degree.
fn sized_star(leaves: usize, size: u32, by_degree: bool) -> (u64, Value) {
    let handle = open();
    let mut spec = spec("circular", "arango");
    spec["styles"]["defaults"]["nodeSize"] = json!(size);
    if by_degree {
        spec["styles"]["defaults"]["nodeSizeByDegree"] = json!({ "factor": 0.5, "max": 200 });
    }
    grow(handle, "a", "h", leaves);
    ok(&call("resolveArena", &json!({ "handle": handle, "spec": spec })));
    (handle, spec)
}

/// Adds `count` neighbours of `from`, which is added too if it is new.
fn grow(handle: u64, prefix: &str, from: &str, count: usize) {
    let mut nodes = vec![json!({ "id": from, "label": from })];
    nodes.extend((0..count).map(|i| json!({ "id": format!("{prefix}{i:02}"), "label": "" })));
    let edges: Vec<Value> = (0..count)
        .map(|i| json!({ "id": format!("e{prefix}{i:02}"), "source": from, "target": format!("{prefix}{i:02}") }))
        .collect();
    ok(&call("applyDelta", &json!({ "handle": handle, "upsertNodes": nodes, "upsertEdges": edges })));
}

fn apart(handle: u64, ticks: u32) -> BTreeMap<String, (f64, f64)> {
    let last =
        call("stepLayout", &json!({ "handle": handle, "ticks": ticks, "strongGravity": true, "preventOverlap": true }));
    let body = ok(&last);
    let ids = body["ids"].as_array().unwrap();
    let xy: Vec<f64> = body["xy"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    ids.iter().enumerate().map(|(i, id)| (id.as_str().unwrap().to_string(), (xy[2 * i], xy[2 * i + 1]))).collect()
}

/// The pairs whose circles, at the sizes last resolved, overlap.
fn overlapping(handle: u64, at: &BTreeMap<String, (f64, f64)>) -> Vec<(String, String)> {
    let columns = call("arenaColumns", &json!({ "handle": handle }));
    let columns = ok(&columns);
    let size: BTreeMap<&str, f64> = columns["ids"]
        .as_array()
        .unwrap()
        .iter()
        .zip(columns["size"].as_array().unwrap())
        .map(|(id, size)| (id.as_str().unwrap(), size.as_f64().unwrap()))
        .collect();
    let all: Vec<(&String, &(f64, f64))> = at.iter().collect();
    let mut found = Vec::new();
    for (i, (a, p)) in all.iter().enumerate() {
        for (b, q) in &all[i + 1..] {
            if ((p.0 - q.0).powi(2) + (p.1 - q.1).powi(2)).sqrt() < size[a.as_str()] + size[b.as_str()] {
                found.push((a.to_string(), b.to_string()));
            }
        }
    }
    found
}

#[test]
fn a_settled_node_that_grows_pushes_its_settled_neighbours_away() {
    let (handle, spec) = sized_star(30, 40, true);
    let before = apart(handle, 1000);
    assert!(overlapping(handle, &before).is_empty());
    // One neighbour is pinned and may not give way.
    let (pin, at) = before.iter().find(|(id, _)| id.as_str() == "a01").unwrap();
    ok(&call("pinPositions", &json!({ "handle": handle, "positions": { pin: { "x": at.0, "y": at.1 } } })));
    apart(handle, 1000);
    grow(handle, "b", "a00", 25);
    ok(&call("resolveArena", &json!({ "handle": handle, "spec": spec })));
    let after = apart(handle, 1000);
    assert_eq!(overlapping(handle, &after), vec![]);
    assert_eq!(after[pin], *at);
    close(handle);
}

#[test]
fn prevent_overlap_knows_the_size_of_nodes_added_since_the_last_resolve() {
    let (handle, _) = sized_star(30, 80, false);
    apart(handle, 1000);
    grow(handle, "b", "h", 20);
    let after = apart(handle, 1000);
    assert_eq!(overlapping(handle, &after), vec![]);
    close(handle);
}

#[test]
fn arranging_moves_every_free_node_and_a_force_layout_can_follow() {
    let (handle, _) = sized_star(30, 20, true);
    let settled = apart(handle, 1000);
    ok(&call("pinPositions", &json!({ "handle": handle, "positions": { "a03": { "x": 5.0, "y": -400.0 } } })));
    let arrange = |algorithm: &str| {
        let answer = call("arrangeArena", &json!({ "handle": handle, "algorithm": algorithm }));
        let body = ok(&answer);
        assert_eq!(body["settled"], true);
        let ids = body["ids"].as_array().unwrap();
        let xy: Vec<f64> = body["xy"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
        ids.iter()
            .enumerate()
            .map(|(i, id)| (id.as_str().unwrap().to_string(), (xy[2 * i], xy[2 * i + 1])))
            .collect::<BTreeMap<_, _>>()
    };
    for algorithm in ["radial", "circular", "grid", "layeredDag", "random"] {
        let at = arrange(algorithm);
        assert_eq!(at["a03"], (5.0, -400.0), "{algorithm}");
        assert_eq!(overlapping(handle, &at), vec![], "{algorithm}");
        assert!(at.iter().filter(|(id, p)| settled[*id] != **p).count() > 25, "{algorithm}");
        // Added nodes get a place with the rest, and arranging twice changes nothing.
        grow(handle, algorithm, "a00", 3);
        let grown = arrange(algorithm);
        assert_eq!(overlapping(handle, &grown), vec![], "{algorithm}");
        assert_eq!(arrange(algorithm), grown, "{algorithm}");
        ok(&call("undoArena", &json!({ "handle": handle })));
    }
    // The settled run from before does not count: the force layout runs again.
    arrange("grid");
    let step =
        call("stepLayout", &json!({ "handle": handle, "ticks": 1, "strongGravity": true, "preventOverlap": true }));
    assert_eq!(ok(&step)["settled"], false);
    let refused = call("arrangeArena", &json!({ "handle": handle, "algorithm": "spiral" }));
    assert!(refused["error"].as_str().unwrap().contains("spiral"));
    close(handle);
}

#[test]
fn a_force_layout_frees_an_arranged_graph_even_when_a_node_has_come_since() {
    let (handle, spec) = sized_star(20, 10, false);
    let first = ok(&call("resolveArena", &json!({ "handle": handle, "spec": spec })))["ids"].as_array().unwrap().len();
    call("arrangeArena", &json!({ "handle": handle, "algorithm": "grid" }));
    let described = call("describeArena", &json!({ "handle": handle }));
    let grid: BTreeMap<String, (f64, f64)> = ok(&described)["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| (n["id"].as_str().unwrap().to_string(), (n["x"].as_f64().unwrap(), n["y"].as_f64().unwrap())))
        .collect();
    grow(handle, "b", "a00", 1);
    ok(&call("resolveArena", &json!({ "handle": handle, "spec": spec })));
    let after = apart(handle, 1000);
    let moved = grid.iter().filter(|(id, at)| after[*id] != **at).count();
    assert_eq!(moved, first);
    close(handle);
}

#[test]
fn a_force_layout_opens_up_a_graph_that_was_arranged_on_a_line() {
    let ring = |n: usize| (0..n).map(|i| (i, (i + 1) % n)).collect::<Vec<_>>();
    let clique = (0..4).flat_map(|i| (i + 1..4).map(move |j| (i, j))).collect();
    let braid = (1..8).map(|i| (i - 1, i)).chain((3..6).map(|i| (i - 3, i))).collect();
    for (name, n, links) in [("triangle", 3, ring(3)), ("ring", 6, ring(6)), ("clique", 4, clique), ("braid", 8, braid)]
    {
        // How far the nodes are from lying on one line: the smaller spread over the larger.
        let openness = |arranged: Option<&str>| {
            let handle = open();
            let nodes: Vec<Value> = (0..n).map(|i| json!({ "id": format!("n{i}"), "label": "" })).collect();
            let edges: Vec<Value> = links
                .iter()
                .enumerate()
                .map(|(k, (u, v))| json!({ "id": format!("e{k}"), "source": format!("n{u}"), "target": format!("n{v}") }))
                .collect();
            ok(&call("applyDelta", &json!({ "handle": handle, "upsertNodes": nodes, "upsertEdges": edges })));
            if let Some(algorithm) = arranged {
                ok(&call("arrangeArena", &json!({ "handle": handle, "algorithm": algorithm })));
            }
            let at: Vec<(f64, f64)> = apart(handle, 1000).into_values().collect();
            close(handle);
            let mean = |of: &dyn Fn(&(f64, f64)) -> f64| at.iter().map(of).sum::<f64>() / n as f64;
            let (mx, my) = (mean(&|p| p.0), mean(&|p| p.1));
            let (xx, yy) = (mean(&|p| (p.0 - mx).powi(2)), mean(&|p| (p.1 - my).powi(2)));
            let xy = mean(&|p| (p.0 - mx) * (p.1 - my));
            let root = (((xx - yy) / 2.0).powi(2) + xy * xy).sqrt();
            (((xx + yy) / 2.0 - root).max(0.0) / ((xx + yy) / 2.0 + root)).sqrt()
        };
        let fresh = openness(None);
        for algorithm in ["layeredDag", "radial", "grid"] {
            let after = openness(Some(algorithm));
            println!("{name} {algorithm}: {after:.2}, fresh {fresh:.2}");
            assert!(after > 0.6 * fresh, "{name} after {algorithm}: {after}, fresh {fresh}");
        }
    }
}

#[test]
fn a_choice_of_layout_or_style_takes_its_turn_in_the_history() {
    let (handle, _) = sized_star(20, 10, false);
    let settled = apart(handle, 1000);
    let remember = |before: &str, after: &str, layout: bool| {
        let input = json!({ "handle": handle, "before": before, "after": after, "layout": layout });
        assert_eq!(ok(&call("rememberView", &input))["canUndo"], true);
    };
    let arrange = |algorithm: &str| {
        ok(&call("arrangeArena", &json!({ "handle": handle, "algorithm": algorithm })));
        places(handle)
    };
    let travel = |op: &str| call(op, &json!({ "handle": handle }))["ok"].clone();

    remember("force", "grid", true);
    let grid = arrange("grid");
    assert_ne!(grid, settled);
    grow(handle, "b", "a00", 2);
    arrange("grid");
    remember("plain", "risk", false);

    // Newest first: the style, the added nodes, the layout.
    let undone = travel("undoArena");
    assert_eq!(undone["view"], "plain");
    let undone = travel("undoArena");
    assert!(undone.get("view").is_none());
    assert_eq!(undone["delta"]["removeNodeIds"], json!(["b00", "b01"]));
    let undone = travel("undoArena");
    assert_eq!(undone["view"], "force");
    // Back where the force layout had come to rest, and still at rest.
    assert_eq!(places(handle), settled);
    assert_eq!(apart(handle, 1), settled);

    assert_eq!(travel("redoArena")["view"], "grid");
    assert_eq!(arrange("grid"), grid);
    assert_eq!(travel("redoArena")["delta"]["upsertNodes"].as_array().unwrap().len(), 3);
    assert_eq!(travel("redoArena")["view"], "risk");
    assert_eq!(travel("redoArena")["delta"], Value::Null);
    close(handle);
}

/// Where the nodes are now.
fn places(handle: u64) -> BTreeMap<String, (f64, f64)> {
    let described = call("describeArena", &json!({ "handle": handle }));
    ok(&described)["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| (n["id"].as_str().unwrap().to_string(), (n["x"].as_f64().unwrap(), n["y"].as_f64().unwrap())))
        .collect()
}

#[test]
fn a_new_layout_moves_every_node_even_while_new_ones_are_being_placed() {
    let (handle, _) = sized_star(20, 10, false);
    let settled = apart(handle, 1000);
    grow(handle, "b", "a00", 3);
    apart(handle, 1);
    ok(&call("rememberView", &json!({ "handle": handle, "before": 1, "after": 2, "layout": true })));
    let step = json!({ "handle": handle, "algorithm": "linLog", "ticks": 200 });
    ok(&call("stepLayout", &step));
    let now = places(handle);
    let moved = settled.iter().filter(|(id, at)| now[*id] != **at).count();
    assert!(moved > settled.len() / 2, "only {moved} of {} moved", settled.len());
    close(handle);
}

#[test]
fn keep_leaves_an_arrangement_alone_until_the_graph_changes() {
    let (handle, mut spec) = sized_star(20, 10, false);
    let grid = json!({ "handle": handle, "algorithm": "grid", "keep": true });
    ok(&call("arrangeArena", &grid));
    let before = places(handle);
    // Larger nodes alone move nothing, unless asked to.
    spec["styles"]["defaults"]["nodeSize"] = json!(30);
    ok(&call("resolveArena", &json!({ "handle": handle, "spec": spec })));
    ok(&call("arrangeArena", &grid));
    assert_eq!(places(handle), before);
    ok(&call("arrangeArena", &json!({ "handle": handle, "algorithm": "grid" })));
    let before = places(handle);
    // An undone change of the graph is a change too, and so is another layout in between.
    grow(handle, "b", "a00", 10);
    ok(&call("arrangeArena", &grid));
    assert_ne!(places(handle)["a05"], before["a05"]);
    ok(&call("undoArena", &json!({ "handle": handle })));
    ok(&call("arrangeArena", &grid));
    assert_eq!(places(handle), before);
    ok(&call("arrangeArena", &json!({ "handle": handle, "algorithm": "circular", "keep": true })));
    assert_ne!(places(handle), before);
    close(handle);
}

#[test]
fn undoing_a_style_puts_back_the_arrangement_made_for_it() {
    let (handle, mut spec) = sized_star(20, 40, false);
    let grid = json!({ "handle": handle, "algorithm": "grid", "keep": true });
    ok(&call("arrangeArena", &grid));
    let large = places(handle);
    ok(&call("rememberView", &json!({ "handle": handle, "before": "large", "after": "small" })));
    spec["styles"]["defaults"]["nodeSize"] = json!(10);
    ok(&call("resolveArena", &json!({ "handle": handle, "spec": spec })));
    // A new node has the graph arranged again, now for the small nodes.
    grow(handle, "b", "a00", 1);
    ok(&call("arrangeArena", &grid));
    ok(&call("undoArena", &json!({ "handle": handle })));
    ok(&call("arrangeArena", &grid));
    assert_ne!(places(handle), large);
    ok(&call("undoArena", &json!({ "handle": handle })));
    ok(&call("arrangeArena", &grid));
    assert_eq!(places(handle), large);
    close(handle);
}
