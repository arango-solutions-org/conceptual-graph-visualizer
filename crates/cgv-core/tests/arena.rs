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
