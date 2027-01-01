//! A mutable graph kept inside the module: deltas, pins, neighborhood collapse, and
//! progressive layout. Separate from `session`, so the Phase 0 session handles and vectors
//! stay as they are.
//!
//! Above [`NODE_LIMIT`] nodes or [`EDGE_LIMIT`] edges a delta is refused and the arena is
//! left unchanged. Nothing here panics on that ceiling.
//!
//! Deltas, collapses, pins, and unpins can be undone and redone, up to [`HISTORY_LIMIT`]
//! changes back. Layout steps and repaints are not changes to the graph and are not undone by
//! themselves. A host that lets someone choose the layout or the style calls `rememberView` when
//! the choice changes, and the choice then takes its turn in the same history.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;

use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::arrange::{self, Arrangement, Item};
use crate::layout::{self, ForceOptions, Schedule, Working};
use crate::ontology::Ontology;
use crate::order::{self, Algorithm};
use crate::project::RDF_TYPE;
use crate::resolve::{self, Options, Point, Prepared, Spec, View, MASKED};

pub const NODE_LIMIT: usize = 50_000;
pub const EDGE_LIMIT: usize = 150_000;
/// How many changes an arena remembers for undo. The oldest is forgotten first.
pub const HISTORY_LIMIT: usize = 100;

const COL_X: u32 = 0;
const COL_Y: u32 = 1;
const COL_SIZE: u32 = 2;
const COL_COLOR: u32 = 3;
const COL_INDEX: u32 = 4;
const COL_SHAPE: u32 = 5;
const COL_FLAGS: u32 = 6;

#[derive(Clone)]
struct ArenaNode {
    id: String,
    label: String,
    class: Option<String>,
    classes: Vec<String>,
    attributes: Map<String, Value>,
    attribute_state: BTreeMap<String, String>,
    citations: Vec<Value>,
    source: Option<String>,
    x: f64,
    y: f64,
    placed: bool,
    /// Placed by a resolve so it can be drawn, not by a layout or the host. The next force
    /// run still treats it as new: a cold run from where it is drawn.
    provisional: bool,
    /// A cold run is still finding this node's place. It is not settled: a new run leaves it
    /// free, and if it was away while its run ended, it needs a cold run of its own.
    arranging: bool,
    pinned: bool,
}

#[derive(Clone)]
struct ArenaEdge {
    id: String,
    source: String,
    target: String,
    label: Option<String>,
    property: Option<String>,
    attributes: Map<String, Value>,
    attribute_state: BTreeMap<String, String>,
    synthetic: Option<bool>,
    citations: Vec<Value>,
    provenance_source: Option<String>,
}

struct Packed {
    ids: Vec<String>,
    edge_ids: Vec<String>,
    x: Vec<f32>,
    y: Vec<f32>,
    size: Vec<f32>,
    color: Vec<u32>,
    index: Vec<u32>,
    shape: Vec<u8>,
    flags: Vec<u8>,
}

/// The settings a force run was started with. A step with other settings starts a new run.
#[derive(Clone, PartialEq)]
struct SimParams {
    algorithm: String,
    seed: u32,
    lin_log: bool,
    dissuade: bool,
    strong_gravity: bool,
    prevent_overlap: bool,
    theta_bits: u64,
}

impl SimParams {
    fn matches(&self, other: &Self) -> bool {
        self == other
    }

    fn options(&self) -> ForceOptions {
        ForceOptions {
            lin_log: self.lin_log,
            dissuade_hubs: self.dissuade,
            strong_gravity: self.strong_gravity,
            theta: f64::from_bits(self.theta_bits),
            iterations: layout::FORCE_ITERATIONS,
        }
    }
}

/// A force simulation kept between `stepLayout` calls. It outlives node and edge changes: the
/// next step rebuilds or reheats it from where the nodes are, so a settled layout is never
/// thrown away and restarted.
struct Sim {
    params: SimParams,
    /// Tick within `schedule`. The run has settled once it reaches `schedule.span`.
    tick: u32,
    schedule: Schedule,
    ids: Vec<String>,
    working: Working,
    /// A pin or unpin since the last step. Edge changes are found by comparing pairs.
    dirty: bool,
}

struct Arena {
    ontology: Ontology,
    nodes: BTreeMap<String, ArenaNode>,
    edges: BTreeMap<String, ArenaEdge>,
    anchors: Vec<String>,
    meta: Option<Value>,
    columns: Option<Packed>,
    sim: Option<Sim>,
    /// The nodes are where an arrangement put them. The next force run frees all but the pinned,
    /// even if nodes have come since that would otherwise find room around the placed ones.
    arranged: bool,
    /// The arrangement the nodes stand in, with its seed. None once the graph has changed.
    standing: Option<(Arrangement, u32)>,
    /// The spec and theme of the last `resolveArena`. When a step or pin finds the node set
    /// changed, the columns are repainted with them, so no row is left unstyled.
    paint: Option<Paint>,
    /// Changes to put back, newest last.
    undo: Vec<Change>,
    /// Changes undone since the last new change, most recently undone last.
    redo: Vec<Change>,
}

/// What one change to the arena overwrote: for each node and edge it touched, the state before
/// (`None` when it did not exist), and the anchors and meta if it changed them. Restoring a
/// change returns another `Change` holding what the restore overwrote, so the same record
/// serves undo and redo.
struct Change {
    nodes: BTreeMap<String, Option<ArenaNode>>,
    edges: BTreeMap<String, Option<ArenaEdge>>,
    anchors: Option<Vec<String>>,
    meta: Option<Option<Value>>,
    /// A pin or unpin: restoring it puts the nodes back where they were. Any other change
    /// leaves a node that survives the restore where the layout has since moved it.
    moves: bool,
    /// The host's own settings: those to put back, and those in force until then.
    view: Option<(Value, Value)>,
    /// How the graph was laid out, if the change was a choice of layout or the nodes stood in an
    /// arrangement.
    layout: Option<LaidOut>,
}

/// Where every node was, in the order of the ids, and the run that put it there.
struct LaidOut {
    places: Vec<Place>,
    sim: Option<Sim>,
    arranged: bool,
    standing: Option<(Arrangement, u32)>,
}

struct Place {
    x: f64,
    y: f64,
    placed: bool,
    provisional: bool,
    arranging: bool,
}

impl LaidOut {
    /// Takes the run out of the arena: another layout starts its own.
    fn take(arena: &mut Arena) -> Self {
        let place = |node: &ArenaNode| Place {
            x: node.x,
            y: node.y,
            placed: node.placed,
            provisional: node.provisional,
            arranging: node.arranging,
        };
        Self {
            places: arena.nodes.values().map(place).collect(),
            sim: arena.sim.take(),
            arranged: arena.arranged,
            standing: arena.standing,
        }
    }

    fn put_back(self, arena: &mut Arena) {
        for (node, place) in arena.nodes.values_mut().zip(self.places) {
            node.x = place.x;
            node.y = place.y;
            node.placed = place.placed;
            node.provisional = place.provisional;
            node.arranging = place.arranging;
        }
        arena.sim = self.sim;
        arena.arranged = self.arranged;
        arena.standing = self.standing;
    }
}

impl Change {
    fn new(moves: bool) -> Self {
        Self {
            nodes: BTreeMap::new(),
            edges: BTreeMap::new(),
            anchors: None,
            meta: None,
            moves,
            view: None,
            layout: None,
        }
    }

    /// Records a node's state before the change. Only the first call for an id counts.
    fn keep_node(&mut self, arena: &Arena, id: &str) {
        if !self.nodes.contains_key(id) {
            self.nodes.insert(id.to_string(), arena.nodes.get(id).cloned());
        }
    }

    fn keep_edge(&mut self, arena: &Arena, id: &str) {
        if !self.edges.contains_key(id) {
            self.edges.insert(id.to_string(), arena.edges.get(id).cloned());
        }
    }

    fn is_empty(&self) -> bool {
        self.nodes.is_empty()
            && self.edges.is_empty()
            && self.anchors.is_none()
            && self.meta.is_none()
            && self.view.is_none()
    }
}

struct Paint {
    spec: Value,
    theme: Option<String>,
}

struct Registry {
    next: u32,
    open: BTreeMap<u32, Arena>,
}

static REGISTRY: Mutex<Registry> = Mutex::new(Registry { next: 1, open: BTreeMap::new() });

fn registry() -> std::sync::MutexGuard<'static, Registry> {
    REGISTRY.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn missing(handle: u32) -> String {
    format!("no open arena with handle {handle}")
}

fn parse<'a, T: Deserialize<'a>>(input: &'a str) -> Result<T, String> {
    serde_json::from_str(input).map_err(|err| format!("bad input: {err}"))
}

#[derive(Deserialize)]
struct OpenIn {
    ontology: Ontology,
}

#[derive(Deserialize)]
struct HandleIn {
    handle: u32,
}

#[derive(Deserialize)]
struct ProvenanceIn {
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    citations: Option<Vec<Value>>,
}

fn coordinate_or_none<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<f64>, D::Error> {
    #[derive(Deserialize)]
    struct Within(#[serde(deserialize_with = "crate::resolve::coordinate")] f64);
    Ok(Option::<Within>::deserialize(from)?.map(|within| within.0))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeltaNode {
    id: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    class: Option<String>,
    #[serde(default)]
    classes: Option<Vec<String>>,
    #[serde(default)]
    attributes: Option<Map<String, Value>>,
    #[serde(default)]
    attribute_state: Option<BTreeMap<String, String>>,
    #[serde(default)]
    provenance: Option<ProvenanceIn>,
    #[serde(default, deserialize_with = "coordinate_or_none")]
    x: Option<f64>,
    #[serde(default, deserialize_with = "coordinate_or_none")]
    y: Option<f64>,
    /// `x` and `y` are only where to start from: a force layout has yet to find the place.
    #[serde(default)]
    provisional: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeltaEdge {
    id: String,
    source: String,
    target: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    property: Option<String>,
    #[serde(default)]
    attributes: Option<Map<String, Value>>,
    #[serde(default)]
    attribute_state: Option<BTreeMap<String, String>>,
    #[serde(default)]
    synthetic: Option<bool>,
    #[serde(default)]
    provenance: Option<ProvenanceIn>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeltaIn {
    handle: u32,
    #[serde(default)]
    upsert_nodes: Vec<DeltaNode>,
    #[serde(default)]
    upsert_edges: Vec<DeltaEdge>,
    #[serde(default)]
    remove_node_ids: Vec<String>,
    #[serde(default)]
    remove_edge_ids: Vec<String>,
    #[serde(default)]
    anchor_seed_ids: Option<Vec<String>>,
    #[serde(default)]
    meta: Option<Value>,
}

#[derive(Deserialize)]
struct PinIn {
    handle: u32,
    positions: BTreeMap<String, Point>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UnpinIn {
    handle: u32,
    node_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CollapseIn {
    handle: u32,
    seed_id: String,
}

#[derive(Deserialize)]
struct ResolveIn {
    handle: u32,
    spec: Spec,
    #[serde(default)]
    theme: Option<String>,
    /// Also return the full answer as columns, the same shape `resolveGraph` gives, in the
    /// order of `ids` and `edgeIds`: everything a canvas needs to draw the graph.
    #[serde(default)]
    resolved: bool,
}

/// The same input as `ResolveIn`, with the spec kept as JSON for later repaints.
#[derive(Deserialize)]
struct PaintIn {
    spec: Value,
    #[serde(default)]
    theme: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StepIn {
    handle: u32,
    #[serde(default)]
    ticks: Option<u32>,
    #[serde(default)]
    algorithm: Option<String>,
    #[serde(default)]
    seed: Option<i64>,
    #[serde(default, rename = "linLog")]
    lin_log: Option<bool>,
    #[serde(default, rename = "dissuadeHubs")]
    dissuade_hubs: Option<bool>,
    #[serde(default, rename = "strongGravity")]
    strong_gravity: Option<bool>,
    #[serde(default, rename = "preventOverlap")]
    prevent_overlap: Option<bool>,
    #[serde(default)]
    theta: Option<f64>,
}

#[derive(Deserialize)]
struct RememberViewIn {
    handle: u32,
    before: Value,
    after: Value,
    #[serde(default)]
    layout: bool,
}

#[derive(Deserialize)]
struct ArrangeIn {
    handle: u32,
    algorithm: String,
    #[serde(default)]
    seed: Option<i64>,
    #[serde(default)]
    keep: bool,
}

fn union_class(classes: &mut Vec<String>, class: &str) {
    if !class.is_empty() && !classes.iter().any(|existing| existing == class) {
        classes.push(class.to_string());
    }
}

fn blank_node(id: &str) -> ArenaNode {
    ArenaNode {
        id: id.to_string(),
        label: String::new(),
        class: None,
        classes: Vec::new(),
        attributes: Map::new(),
        attribute_state: BTreeMap::new(),
        citations: Vec::new(),
        source: None,
        x: 0.0,
        y: 0.0,
        placed: false,
        provisional: false,
        arranging: false,
        pinned: false,
    }
}

/// The properties whose value a policy withholds.
fn masked(states: Option<&BTreeMap<String, String>>) -> impl Iterator<Item = &String> {
    states.into_iter().flatten().filter(|(_, state)| *state == MASKED).map(|(property, _)| property)
}

/// Whether a label is the value of a property.
fn says(label: &str, value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::String(text)) => text == label,
        Some(other) => {
            let text = other.to_string();
            text == label
        }
    }
}

/// Forgets a value that a policy withholds. Returns whether `label` gave it away.
fn withhold(
    attributes: &mut Map<String, Value>,
    states: &mut BTreeMap<String, String>,
    property: &str,
    label: &str,
) -> bool {
    states.insert(property.to_string(), MASKED.to_string());
    says(label, attributes.remove(property).as_ref())
}

impl ArenaNode {
    /// `names` are the properties that name nodes. Where a label is from is not kept, so if one of them is
    /// withheld the label goes, whatever it says.
    fn withhold(&mut self, property: &str, names: &[String]) {
        if withhold(&mut self.attributes, &mut self.attribute_state, property, &self.label)
            || names.iter().any(|name| name == property)
        {
            self.label = self.id.clone();
        }
    }
}

impl ArenaEdge {
    fn withhold(&mut self, property: &str) {
        let label = self.label.as_deref().unwrap_or_default();
        if withhold(&mut self.attributes, &mut self.attribute_state, property, label) {
            self.label = None;
        }
    }
}

/// Merges a delta into a node. An existing placed node keeps its coordinates.
fn merge_node(node: &mut ArenaNode, delta: &DeltaNode, name_properties: &[String]) {
    // The newest answer says what may be seen, also of a value that an earlier one brought.
    for property in masked(delta.attribute_state.as_ref()) {
        node.withhold(property, name_properties);
    }
    // A node that has its name keeps it when a delta that says it did not load the name brings a stand-in.
    let named = name_properties.iter().any(|property| {
        !node.label.is_empty()
            && node.attributes.get(property).is_some_and(|name| {
                let text = name.as_str().map_or_else(|| name.to_string(), str::to_string);
                text == node.label
            })
            && !delta.attributes.as_ref().is_some_and(|attributes| attributes.contains_key(property))
            && delta.attribute_state.as_ref().and_then(|states| states.get(property)).is_some_and(|s| s == "partial")
    });
    let given = |property| delta.attributes.as_ref().and_then(|attributes| attributes.get(property));
    if let Some(label) = delta.label.as_ref().filter(|_| !named) {
        // A host that sends a withheld value may also have made the label of it.
        let tells = masked(delta.attribute_state.as_ref()).any(|property| says(label, given(property)));
        node.label = if tells { node.id.clone() } else { label.clone() };
    }
    if let Some(class) = &delta.class {
        node.class = Some(class.clone());
        union_class(&mut node.classes, class);
    }
    if let Some(classes) = &delta.classes {
        for class in classes {
            union_class(&mut node.classes, class);
        }
    }
    if let Some(attributes) = &delta.attributes {
        for (key, value) in attributes {
            let explicit = delta.attribute_state.as_ref().and_then(|states| states.get(key)).cloned();
            node.attributes.insert(key.clone(), value.clone());
            let state = if let Some(state) = explicit {
                state
            } else if value.is_null() {
                "null".to_string()
            } else {
                // A newly supplied value promotes partial (and absent) to present.
                "present".to_string()
            };
            node.attribute_state.insert(key.clone(), state);
        }
    }
    if let Some(states) = &delta.attribute_state {
        for (key, state) in states {
            let supplied = delta.attributes.as_ref().is_some_and(|attributes| attributes.contains_key(key));
            // "Not loaded here" does not unload what an earlier delta brought.
            let known =
                state == "partial" && (node.attributes.contains_key(key) || node.attribute_state.contains_key(key));
            if !supplied && !known {
                node.attribute_state.insert(key.clone(), state.clone());
            }
            if state == MASKED {
                node.attributes.remove(key);
            }
        }
    }
    if let Some(provenance) = &delta.provenance {
        if let Some(source) = &provenance.source {
            node.source = Some(source.clone());
        }
        for citation in provenance.citations.iter().flatten() {
            if !node.citations.iter().any(|existing| existing == citation) {
                node.citations.push(citation.clone());
            }
        }
    }
    if !node.placed {
        if let (Some(x), Some(y)) = (delta.x, delta.y) {
            node.x = x;
            node.y = y;
            node.placed = true;
            node.provisional = delta.provisional;
        }
    }
}

fn node_snapshot(node: &ArenaNode) -> Value {
    json!({
        "id": node.id,
        "label": node.label,
        "class": node.class,
        "classes": node.classes,
        "attributes": node.attributes,
        "attributeState": node.attribute_state,
        "citations": node.citations,
        "source": node.source,
        "x": node.x,
        "y": node.y,
        "placed": node.placed,
        "pinned": node.pinned,
    })
}

fn edge_from_delta(delta: &DeltaEdge) -> ArenaEdge {
    let attribute_state = delta.attribute_state.clone().unwrap_or_default();
    let mut attributes = delta.attributes.clone().unwrap_or_default();
    let mut label = delta.label.clone();
    for property in masked(Some(&attribute_state)) {
        let value = attributes.remove(property);
        label = label.filter(|label| !says(label, value.as_ref()));
    }
    ArenaEdge {
        id: delta.id.clone(),
        source: delta.source.clone(),
        target: delta.target.clone(),
        label,
        property: delta.property.clone(),
        attributes,
        attribute_state,
        synthetic: delta.synthetic,
        citations: delta.provenance.as_ref().and_then(|p| p.citations.clone()).unwrap_or_default(),
        provenance_source: delta.provenance.as_ref().and_then(|p| p.source.clone()),
    }
}

pub fn open(input: &str) -> Result<Value, String> {
    let parsed: OpenIn = parse(input)?;
    let mut registry = registry();
    let handle = registry.next;
    registry.next = registry.next.saturating_add(1);
    registry.open.insert(
        handle,
        Arena {
            ontology: parsed.ontology,
            nodes: BTreeMap::new(),
            edges: BTreeMap::new(),
            anchors: Vec::new(),
            meta: None,
            columns: None,
            sim: None,
            arranged: false,
            standing: None,
            paint: None,
            undo: Vec::new(),
            redo: Vec::new(),
        },
    );
    Ok(json!({ "handle": handle, "nodeCount": 0, "edgeCount": 0 }))
}

pub fn close(input: &str) -> Result<Value, String> {
    let parsed: HandleIn = parse(input)?;
    Ok(json!(registry().open.remove(&parsed.handle).is_some()))
}

pub fn apply_delta(input: &str) -> Result<Value, String> {
    let delta: DeltaIn = parse(input)?;
    for node in &delta.upsert_nodes {
        if node.id.is_empty() {
            return Err("a node id is empty".to_string());
        }
    }
    for edge in &delta.upsert_edges {
        if edge.id.is_empty() {
            return Err("an edge id is empty".to_string());
        }
    }
    let mut registry = registry();
    let arena = registry.open.get_mut(&delta.handle).ok_or_else(|| missing(delta.handle))?;

    let mut node_ids: BTreeSet<String> = arena.nodes.keys().cloned().collect();
    for id in &delta.remove_node_ids {
        node_ids.remove(id);
    }
    for node in &delta.upsert_nodes {
        node_ids.insert(node.id.clone());
    }
    for edge in &delta.upsert_edges {
        if !node_ids.contains(&edge.source) || !node_ids.contains(&edge.target) {
            return Err(format!("edge {} endpoint is not in the arena", edge.id));
        }
    }
    let mut edge_ids: BTreeSet<String> = BTreeSet::new();
    for (id, edge) in &arena.edges {
        if delta.remove_edge_ids.iter().any(|removed| removed == id) {
            continue;
        }
        if node_ids.contains(&edge.source) && node_ids.contains(&edge.target) {
            edge_ids.insert(id.clone());
        }
    }
    for edge in &delta.upsert_edges {
        edge_ids.insert(edge.id.clone());
    }
    if node_ids.len() > NODE_LIMIT || edge_ids.len() > EDGE_LIMIT {
        return Ok(json!({
            "refused": {
                "code": "ADMISSION_REFUSED",
                "message": format!(
                    "arena exceeds the admission ceiling of {NODE_LIMIT} nodes or {EDGE_LIMIT} edges"
                ),
                "nodes": node_ids.len(),
                "nodeLimit": NODE_LIMIT,
                "edges": edge_ids.len(),
                "edgeLimit": EDGE_LIMIT,
            }
        }));
    }

    let mut change = Change::new(false);
    let removed: BTreeSet<&str> = delta.remove_node_ids.iter().map(String::as_str).collect();
    for id in &removed {
        change.keep_node(arena, id);
    }
    for id in &delta.remove_edge_ids {
        change.keep_edge(arena, id);
    }
    for (id, edge) in &arena.edges {
        if removed.contains(edge.source.as_str()) || removed.contains(edge.target.as_str()) {
            change.keep_edge(arena, id);
        }
    }
    for node in &delta.upsert_nodes {
        change.keep_node(arena, &node.id);
    }
    for edge in &delta.upsert_edges {
        change.keep_edge(arena, &edge.id);
    }
    let anchors_before = arena.anchors.clone();
    if delta.meta.is_some() {
        change.meta = Some(arena.meta.clone());
    }

    let nodes_before: Vec<String> = arena.nodes.keys().cloned().collect();
    for id in &delta.remove_edge_ids {
        arena.edges.remove(id);
    }
    if !removed.is_empty() {
        for id in &removed {
            arena.nodes.remove(*id);
        }
        arena
            .edges
            .retain(|_, edge| !removed.contains(edge.source.as_str()) && !removed.contains(edge.target.as_str()));
        arena.anchors.retain(|anchor| !removed.contains(anchor.as_str()));
    }
    let name_properties: BTreeSet<String> =
        arena.ontology.classes.iter().filter_map(|class| class.label_property.clone()).collect();
    let name_properties: Vec<String> = name_properties.into_iter().collect();
    let mut upserted = Vec::new();
    for node in &delta.upsert_nodes {
        if let Some(existing) = arena.nodes.get_mut(&node.id) {
            merge_node(existing, node, &name_properties);
        } else {
            let mut created = blank_node(&node.id);
            merge_node(&mut created, node, &name_properties);
            arena.nodes.insert(node.id.clone(), created);
        }
        upserted.push(node_snapshot(&arena.nodes[&node.id]));
    }
    for edge in &delta.upsert_edges {
        arena.edges.insert(edge.id.clone(), edge_from_delta(edge));
    }
    if let Some(anchors) = &delta.anchor_seed_ids {
        arena.anchors = anchors.clone();
    }
    if delta.meta.is_some() {
        arena.meta = delta.meta;
    }
    if arena.anchors != anchors_before {
        change.anchors = Some(anchors_before);
    }
    remember(arena, change);
    forget_withheld(arena, &delta.upsert_nodes, &delta.upsert_edges, &name_properties);
    let nodes_after: Vec<String> = arena.nodes.keys().cloned().collect();
    if nodes_before != nodes_after {
        // The simulation stays: the next step sees the new node set and rebuilds from the
        // positions on screen.
        arena.columns = None;
    }
    let node_count = arena.nodes.len();
    let edge_count = arena.edges.len();
    Ok(json!({
        "nodeCount": node_count,
        "edgeCount": edge_count,
        "upserted": upserted,
        "canUndo": !arena.undo.is_empty(),
        "canRedo": !arena.redo.is_empty(),
    }))
}

pub fn pin_positions(input: &str) -> Result<Value, String> {
    let parsed: PinIn = parse(input)?;
    let mut registry = registry();
    let arena = registry.open.get_mut(&parsed.handle).ok_or_else(|| missing(parsed.handle))?;
    for id in parsed.positions.keys() {
        if !arena.nodes.contains_key(id) {
            return Err(format!("no node {id} in the arena"));
        }
    }
    let mut change = Change::new(true);
    for id in parsed.positions.keys() {
        change.keep_node(arena, id);
    }
    remember(arena, change);
    let mut pinned = Vec::new();
    for (id, point) in &parsed.positions {
        let node = arena.nodes.get_mut(id).expect("checked");
        node.x = point.x;
        node.y = point.y;
        node.placed = true;
        node.provisional = false;
        node.arranging = false;
        node.pinned = true;
        if let Some(sim) = &mut arena.sim {
            if let Some(index) = sim.working.ids.iter().position(|candidate| candidate == id) {
                sim.working.x[index] = point.x;
                sim.working.y[index] = point.y;
                sim.working.fixed[index] = true;
            }
            sim.dirty = true;
        }
        pinned.push(id.clone());
    }
    pinned.sort();
    write_position_columns(arena)?;
    Ok(json!({ "pinned": pinned, "canUndo": !arena.undo.is_empty(), "canRedo": !arena.redo.is_empty() }))
}

pub fn unpin_nodes(input: &str) -> Result<Value, String> {
    let parsed: UnpinIn = parse(input)?;
    let mut registry = registry();
    let arena = registry.open.get_mut(&parsed.handle).ok_or_else(|| missing(parsed.handle))?;
    for id in &parsed.node_ids {
        if !arena.nodes.contains_key(id) {
            return Err(format!("no node {id} in the arena"));
        }
    }
    let mut change = Change::new(true);
    for id in &parsed.node_ids {
        change.keep_node(arena, id);
    }
    remember(arena, change);
    for id in &parsed.node_ids {
        let node = arena.nodes.get_mut(id).expect("checked");
        node.pinned = false;
        if let Some(sim) = &mut arena.sim {
            if let Some(index) = sim.working.ids.iter().position(|candidate| candidate == id) {
                sim.working.fixed[index] = false;
            }
            sim.dirty = true;
        }
    }
    write_position_columns(arena)?;
    Ok(json!({
        "unpinned": parsed.node_ids,
        "canUndo": !arena.undo.is_empty(),
        "canRedo": !arena.redo.is_empty(),
    }))
}

pub fn collapse_neighborhood(input: &str) -> Result<Value, String> {
    let parsed: CollapseIn = parse(input)?;
    let mut registry = registry();
    let arena = registry.open.get_mut(&parsed.handle).ok_or_else(|| missing(parsed.handle))?;
    if !arena.nodes.contains_key(&parsed.seed_id) {
        return Err(format!("no node {} in the arena", parsed.seed_id));
    }
    let seed = parsed.seed_id.as_str();
    // The class that a node is of is no neighbour, and does not hold one.
    let links = || arena.edges.values().filter(|edge| edge.property.as_deref() != Some(RDF_TYPE));
    let mut leaving: BTreeSet<&str> = links()
        .filter_map(|edge| match (edge.source.as_str(), edge.target.as_str()) {
            (source, target) if source == seed => Some(target),
            (source, target) if target == seed => Some(source),
            _ => None,
        })
        .filter(|id| *id != seed && !arena.nodes.get(*id).is_some_and(|node| node.pinned))
        .collect();
    // A neighbour that is linked to anything but the seed and itself stays.
    for edge in links() {
        if edge.source != edge.target && edge.source != seed && edge.target != seed {
            leaving.remove(edge.source.as_str());
            leaving.remove(edge.target.as_str());
        }
    }
    let removed_edges: Vec<String> = arena
        .edges
        .iter()
        .filter(|(_, edge)| leaving.contains(edge.source.as_str()) || leaving.contains(edge.target.as_str()))
        .map(|(id, _)| id.clone())
        .collect();
    let removed_nodes: Vec<String> = leaving.into_iter().map(str::to_string).collect();
    let mut change = Change::new(false);
    for id in &removed_nodes {
        change.keep_node(arena, id);
    }
    for id in &removed_edges {
        change.keep_edge(arena, id);
    }
    let anchors_before = arena.anchors.clone();
    for id in &removed_edges {
        arena.edges.remove(id);
    }
    for id in &removed_nodes {
        arena.nodes.remove(id);
    }
    arena.anchors.retain(|id| arena.nodes.contains_key(id));
    if arena.anchors != anchors_before {
        change.anchors = Some(anchors_before);
    }
    remember(arena, change);
    arena.columns = None;
    let node_ids: Vec<&str> = arena.nodes.keys().map(String::as_str).collect();
    let edge_ids: Vec<&str> = arena.edges.keys().map(String::as_str).collect();
    Ok(json!({
        "removedNodeIds": removed_nodes,
        "removedEdgeIds": removed_edges,
        "nodeIds": node_ids,
        "edgeIds": edge_ids,
        "canUndo": !arena.undo.is_empty(),
        "canRedo": !arena.redo.is_empty(),
    }))
}

pub fn describe(input: &str) -> Result<Value, String> {
    let parsed: HandleIn = parse(input)?;
    let registry = registry();
    let arena = registry.open.get(&parsed.handle).ok_or_else(|| missing(parsed.handle))?;
    let nodes: Vec<Value> = arena.nodes.values().map(node_snapshot).collect();
    let edges: Vec<Value> = arena.edges.values().map(edge_snapshot).collect();
    Ok(json!({
        "handle": parsed.handle,
        "nodeCount": arena.nodes.len(),
        "edgeCount": arena.edges.len(),
        "anchorSeedIds": arena.anchors,
        "meta": arena.meta,
        "nodes": nodes,
        "edges": edges,
        "canUndo": !arena.undo.is_empty(),
        "canRedo": !arena.redo.is_empty(),
    }))
}

fn edge_snapshot(edge: &ArenaEdge) -> Value {
    json!({
        "id": edge.id,
        "source": edge.source,
        "target": edge.target,
        "label": edge.label,
        "property": edge.property,
        "citations": edge.citations,
        "provenanceSource": edge.provenance_source,
    })
}

/// Puts a change of the host's own settings into the history. `before` and `after` are any JSON
/// the host can restore them from; undo and redo give the right one back as `view`. With
/// `layout`, the layout was among them: call this before the new one runs, and undoing it also
/// puts the nodes back where they are now.
pub fn remember_view(input: &str) -> Result<Value, String> {
    let parsed: RememberViewIn = parse(input)?;
    let mut registry = registry();
    let arena = registry.open.get_mut(&parsed.handle).ok_or_else(|| missing(parsed.handle))?;
    let mut change = Change::new(false);
    change.view = Some((parsed.before, parsed.after));
    // An arrangement is made for the sizes of its nodes, so it goes with a style too.
    if parsed.layout || arena.standing.is_some() {
        let laid_out = LaidOut::take(arena);
        // The nodes a run was placing are not new to the next one. Marked so with their run gone,
        // they would have it hold every other node.
        for id in laid_out.sim.iter().flat_map(|sim| &sim.ids) {
            if let Some(node) = arena.nodes.get_mut(id) {
                node.arranging = false;
            }
        }
        change.layout = Some(laid_out);
    }
    remember(arena, change);
    Ok(json!({ "canUndo": !arena.undo.is_empty(), "canRedo": !arena.redo.is_empty() }))
}

/// Keeps a change for undo. A new change ends any redo.
fn remember(arena: &mut Arena, change: Change) {
    if change.is_empty() {
        return;
    }
    if change.view.is_none() {
        arena.standing = None;
    }
    arena.redo.clear();
    arena.undo.push(change);
    if arena.undo.len() > HISTORY_LIMIT {
        arena.undo.remove(0);
    }
}

/// Takes the values that a delta withholds out of the history, so that no undo brings one back.
fn forget_withheld(arena: &mut Arena, nodes: &[DeltaNode], edges: &[DeltaEdge], names: &[String]) {
    for node in nodes {
        for property in masked(node.attribute_state.as_ref()) {
            for change in &mut arena.undo {
                if let Some(Some(before)) = change.nodes.get_mut(&node.id) {
                    let was = before.label.clone();
                    before.withhold(property, names);
                    if before.label != was {
                        // As it is called now.
                        before.label.clone_from(&arena.nodes[&node.id].label);
                    }
                }
            }
        }
    }
    for edge in edges {
        for property in masked(edge.attribute_state.as_ref()) {
            for change in &mut arena.undo {
                if let Some(Some(before)) = change.edges.get_mut(&edge.id) {
                    before.withhold(property);
                }
            }
        }
    }
}

pub fn undo(input: &str) -> Result<Value, String> {
    travel(input, true)
}

pub fn redo(input: &str) -> Result<Value, String> {
    travel(input, false)
}

/// Undoes or redoes the latest change. The result says what the arena did, as a delta:
/// `upsertNodes` and `upsertEdges` hold the restored records, `removeNodeIds` and
/// `removeEdgeIds` what the restore took away. With nothing to undo or redo, `delta` is null
/// and the arena is unchanged. `view` is what `rememberView` was given, if this was such a change.
fn travel(input: &str, back: bool) -> Result<Value, String> {
    let parsed: HandleIn = parse(input)?;
    let mut registry = registry();
    let arena = registry.open.get_mut(&parsed.handle).ok_or_else(|| missing(parsed.handle))?;
    let taken = if back { arena.undo.pop() } else { arena.redo.pop() };
    if let Some(change) = &taken {
        if let Err(message) = check(arena, change) {
            let stack = if back { &mut arena.undo } else { &mut arena.redo };
            stack.push(taken.expect("checked"));
            return Err(message);
        }
    }
    let mut repaint = false;
    let mut view = None;
    let delta = match taken {
        Some(change) => {
            let (inverse, delta) = restore(arena, change);
            repaint = inverse.moves || inverse.layout.is_some();
            view = inverse.view.as_ref().map(|(_, now)| now.clone());
            if back {
                arena.redo.push(inverse);
            } else {
                arena.undo.push(inverse);
            }
            delta
        }
        None => Value::Null,
    };
    // A pin or unpin put back: refresh the columns as a pin does. Last, so the history is
    // already in step if the repaint fails.
    if repaint {
        write_position_columns(arena)?;
    }
    let mut answer = json!({
        "delta": delta,
        "nodeCount": arena.nodes.len(),
        "edgeCount": arena.edges.len(),
        "canUndo": !arena.undo.is_empty(),
        "canRedo": !arena.redo.is_empty(),
    });
    if let Some(view) = view {
        answer["view"] = view;
    }
    Ok(answer)
}

/// Every edge a restore brings back must have both ends once the nodes are restored. Undo and
/// redo run strictly in order over every change to the graph, so this holds unless the history
/// is out of step with the arena.
fn check(arena: &Arena, change: &Change) -> Result<(), String> {
    let present = |id: &String| match change.nodes.get(id) {
        Some(prior) => prior.is_some(),
        None => arena.nodes.contains_key(id),
    };
    for (id, prior) in &change.edges {
        if let Some(edge) = prior {
            if !present(&edge.source) || !present(&edge.target) {
                return Err(format!("undo history is out of step: edge {id} would have no endpoint"));
            }
        }
    }
    Ok(())
}

/// Puts back what `change` recorded and returns the change that would undo this, with the
/// delta that was applied. Edges go first when they are removed and last when they come back,
/// so no edge is ever left without its ends.
fn restore(arena: &mut Arena, change: Change) -> (Change, Value) {
    let Change { nodes, edges, anchors, meta, moves, view, layout } = change;
    let mut inverse = Change::new(moves);
    inverse.view = view.map(|(before, after)| (after, before));
    if inverse.view.is_none() {
        arena.standing = None;
    }
    if let Some(laid_out) = layout {
        inverse.layout = Some(LaidOut::take(arena));
        laid_out.put_back(arena);
    }
    let mut upsert_nodes = Vec::new();
    let mut remove_nodes = Vec::new();
    let mut upsert_edges = Vec::new();
    let mut remove_edges = Vec::new();
    let nodes_before: Vec<String> = arena.nodes.keys().cloned().collect();

    let (returning, leaving): (Vec<_>, Vec<_>) = edges.into_iter().partition(|(_, prior)| prior.is_some());
    for (id, _) in leaving {
        let current = arena.edges.remove(&id);
        if current.is_some() {
            remove_edges.push(id.clone());
        }
        inverse.edges.insert(id, current);
    }
    for (id, prior) in nodes {
        let current = arena.nodes.remove(&id);
        match prior {
            Some(mut node) => {
                if let (false, Some(now)) = (moves, &current) {
                    node.x = now.x;
                    node.y = now.y;
                    node.placed = now.placed;
                    node.provisional = now.provisional;
                    node.arranging = now.arranging;
                    node.pinned = now.pinned;
                }
                upsert_nodes.push(node_snapshot(&node));
                arena.nodes.insert(id.clone(), node);
            }
            None => {
                if current.is_some() {
                    remove_nodes.push(id.clone());
                }
            }
        }
        inverse.nodes.insert(id, current);
    }
    for (id, prior) in returning {
        let edge = prior.expect("partitioned");
        upsert_edges.push(edge_snapshot(&edge));
        inverse.edges.insert(id.clone(), arena.edges.insert(id, edge));
    }
    let mut delta = json!({
        "upsertNodes": upsert_nodes,
        "upsertEdges": upsert_edges,
        "removeNodeIds": remove_nodes,
        "removeEdgeIds": remove_edges,
    });
    if let Some(anchors) = anchors {
        delta["anchorSeedIds"] = json!(anchors);
        inverse.anchors = Some(std::mem::replace(&mut arena.anchors, anchors));
    }
    if let Some(meta) = meta {
        delta["meta"] = meta.clone().unwrap_or(Value::Null);
        inverse.meta = Some(std::mem::replace(&mut arena.meta, meta));
    }

    let nodes_after: Vec<String> = arena.nodes.keys().cloned().collect();
    if nodes_before != nodes_after {
        // As after a delta: the next step sees the new node set and the next resolve, step, or
        // pin rebuilds the columns.
        arena.columns = None;
    } else if moves {
        if let Some(sim) = &mut arena.sim {
            for id in inverse.nodes.keys() {
                let (Some(node), Some(slot)) =
                    (arena.nodes.get(id), sim.working.ids.iter().position(|candidate| candidate == id))
                else {
                    continue;
                };
                sim.working.x[slot] = node.x;
                sim.working.y[slot] = node.y;
                sim.working.fixed[slot] = node.pinned;
            }
            sim.dirty = true;
        }
    }
    (inverse, delta)
}

pub fn resolve_arena(input: &str) -> Result<Value, String> {
    let parsed: ResolveIn = parse(input)?;
    let kept: PaintIn = parse(input)?;
    let mut registry = registry();
    let arena = registry.open.get_mut(&parsed.handle).ok_or_else(|| missing(parsed.handle))?;
    place_unplaced(arena, &parsed.spec)?;
    let columns = repaint(arena, &parsed.spec, parsed.theme)?;
    arena.paint = Some(Paint { spec: kept.spec, theme: kept.theme });
    let packed = arena.columns.as_ref().expect("just packed");
    let mut answer = json!({
        "ids": packed.ids,
        "edgeIds": packed.edge_ids,
        "nodeCount": packed.ids.len(),
        "edgeCount": packed.edge_ids.len(),
        "theme": columns.theme,
        "specId": columns.spec_id,
    });
    if parsed.resolved {
        answer["resolved"] = json!(columns);
        answer["meta"] = json!(arena.meta);
    }
    Ok(answer)
}

/// Resolves `spec` at the nodes' current positions and packs the columns. Places nothing:
/// a node without a position is drawn where it is until a layout places it.
fn repaint(arena: &mut Arena, spec: &Spec, theme: Option<String>) -> Result<resolve::Columns, String> {
    let view = view_of(arena);
    let frozen = arena.nodes.values().map(|node| (node.id.clone(), Point { x: node.x, y: node.y })).collect();
    let options = Options { theme, frozen_positions: Some(frozen) };
    let (rows, prepared) = resolve::resolve_once(spec, &view, &arena.ontology, &options)?;
    let columns = rows.into_columns(Some(&prepared));
    arena.columns = Some(pack(arena, &view, &prepared, &columns));
    Ok(columns)
}

/// Repaints with the last spec and theme if nodes came or went since. Does nothing to an arena
/// that was never resolved.
fn repaint_stale(arena: &mut Arena) -> Result<(), String> {
    let ids: Vec<String> = arena.nodes.keys().cloned().collect();
    let stale = arena.columns.as_ref().is_none_or(|columns| columns.ids != ids);
    if stale {
        let restored = match &arena.paint {
            Some(paint) => Some((
                Spec::deserialize(&paint.spec).map_err(|err| format!("stored spec no longer parses: {err}"))?,
                paint.theme.clone(),
            )),
            None => None,
        };
        if let Some((spec, theme)) = restored {
            repaint(arena, &spec, theme)?;
        }
    }
    Ok(())
}

pub fn step_layout(input: &str) -> Result<Value, String> {
    let parsed: StepIn = parse(input)?;
    let ticks = parsed.ticks.unwrap_or(1);
    if ticks > 10_000 {
        return Err("ticks exceeds 10000".to_string());
    }
    let name = parsed.algorithm.as_deref().unwrap_or("barnesHut");
    let seed = parsed.seed.unwrap_or(42) as u32;
    let mut registry = registry();
    let arena = registry.open.get_mut(&parsed.handle).ok_or_else(|| missing(parsed.handle))?;
    arena.standing = None;
    let (tick, settled) = match name {
        "radial" => {
            place_specific(arena, Algorithm::Radial, seed)?;
            (1, true)
        }
        "layeredDag" => {
            place_specific(arena, Algorithm::LayeredDag, seed)?;
            (1, true)
        }
        "barnesHut" | "linLog" => {
            let params = SimParams {
                algorithm: name.to_string(),
                seed,
                lin_log: parsed.lin_log.unwrap_or(name == "linLog"),
                dissuade: parsed.dissuade_hubs.unwrap_or(name == "linLog"),
                strong_gravity: parsed.strong_gravity.unwrap_or(false),
                prevent_overlap: parsed.prevent_overlap.unwrap_or(false),
                theta_bits: parsed.theta.filter(|value| *value > 0.0).unwrap_or(layout::THETA).to_bits(),
            };
            step_force(arena, params, ticks)?
        }
        "forceAtlas2" | "circular" | "grid" => {
            return Err(format!("stepLayout does not run \"{name}\"; use barnesHut, linLog, radial, or layeredDag"));
        }
        other => return Err(format!("unknown layout algorithm \"{other}\"")),
    };
    frame(arena, tick, settled)
}

/// Arranges the whole graph in one step, pinned nodes excepted. Unlike `stepLayout`'s `radial`
/// and `layeredDag`, which place only nodes without a position, this moves every free node. A
/// force layout stepped after this starts a new run from here. With `keep`, it moves nothing if
/// the nodes still stand as this arrangement left them, whatever sizes a new spec gave them.
pub fn arrange_arena(input: &str) -> Result<Value, String> {
    let parsed: ArrangeIn = parse(input)?;
    let how = Arrangement::parse(&parsed.algorithm)?;
    let seed = parsed.seed.unwrap_or(42) as u32;
    let mut registry = registry();
    let arena = registry.open.get_mut(&parsed.handle).ok_or_else(|| missing(parsed.handle))?;
    if parsed.keep && arena.standing == Some((how, seed)) {
        return frame(arena, 1, true);
    }
    repaint_stale(arena)?;
    let room = node_room(arena);
    let items: Vec<Item> = arena
        .nodes
        .values()
        .zip(room)
        .map(|(node, room)| Item { id: &node.id, room, pin: node.pinned.then_some((node.x, node.y)) })
        .collect();
    let edges = edge_records(arena);
    let placed = arrange::arrange(&items, &edge_refs(&edges), how, seed);
    for (id, x, y) in placed {
        let node = arena.nodes.get_mut(&id).expect("arranged");
        node.x = x;
        node.y = y;
        node.placed = true;
        node.provisional = false;
        node.arranging = false;
    }
    arena.sim = None;
    arena.arranged = true;
    arena.standing = Some((how, seed));
    frame(arena, 1, true)
}

/// What a layout call answers: the columns are up to date and the rest is in the result.
fn frame(arena: &mut Arena, tick: u32, settled: bool) -> Result<Value, String> {
    write_position_columns(arena)?;
    let mut ids = Vec::new();
    let mut xy = Vec::new();
    for node in arena.nodes.values() {
        ids.push(node.id.clone());
        xy.push(node.x);
        xy.push(node.y);
    }
    let edge_ids = &arena.columns.as_ref().expect("written").edge_ids;
    Ok(json!({ "tick": tick, "settled": settled, "ids": ids, "edgeIds": edge_ids, "xy": xy }))
}

pub fn columns_json(input: &str) -> Result<Value, String> {
    let parsed: HandleIn = parse(input)?;
    let registry = registry();
    let arena = registry.open.get(&parsed.handle).ok_or_else(|| missing(parsed.handle))?;
    let packed = arena.columns.as_ref().ok_or_else(|| format!("arena {} has no columns yet", parsed.handle))?;
    Ok(json!({
        "ids": packed.ids,
        "edgeIds": packed.edge_ids,
        "x": packed.x,
        "y": packed.y,
        "size": packed.size,
        "color": packed.color,
        "index": packed.index,
        "shape": packed.shape,
        "flags": packed.flags,
    }))
}

/// Flat little-endian columns for the WebAssembly bridge.
/// Kinds: 0 x, 1 y, 2 size (f32); 3 color, 4 edge-endpoint index (u32); 5 shape, 6 flags (u8).
pub fn column_bytes(handle: u32, kind: u32) -> Result<Vec<u8>, String> {
    let registry = registry();
    let arena = registry.open.get(&handle).ok_or_else(|| missing(handle))?;
    let packed = arena.columns.as_ref().ok_or_else(|| format!("arena {handle} has no columns yet"))?;
    Ok(match kind {
        COL_X => f32_bytes(&packed.x),
        COL_Y => f32_bytes(&packed.y),
        COL_SIZE => f32_bytes(&packed.size),
        COL_COLOR => u32_bytes(&packed.color),
        COL_INDEX => u32_bytes(&packed.index),
        COL_SHAPE => packed.shape.clone(),
        COL_FLAGS => packed.flags.clone(),
        other => return Err(format!("unknown column kind {other}")),
    })
}

fn f32_bytes(values: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(values.len() * 4);
    for value in values {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

fn u32_bytes(values: &[u32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(values.len() * 4);
    for value in values {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

fn edge_records(arena: &Arena) -> Vec<(String, String, String)> {
    let mut edges: Vec<&ArenaEdge> = arena.edges.values().collect();
    edges.sort_by(|a, b| (&a.id, &a.source, &a.target).cmp(&(&b.id, &b.source, &b.target)));
    edges.into_iter().map(|edge| (edge.id.clone(), edge.source.clone(), edge.target.clone())).collect()
}

fn edge_refs(edges: &[(String, String, String)]) -> Vec<(&str, &str, &str)> {
    edges.iter().map(|(id, source, target)| (id.as_str(), source.as_str(), target.as_str())).collect()
}

fn fixed_map(arena: &Arena) -> BTreeMap<String, (f64, f64)> {
    arena.nodes.values().filter(|node| node.placed).map(|node| (node.id.clone(), (node.x, node.y))).collect()
}

/// Gives nodes without a position the one in `placed`. `provisional` marks a position given
/// only so the node can be drawn, which a force run replaces.
fn write_unplaced(arena: &mut Arena, placed: Vec<(String, f64, f64)>, provisional: bool) {
    for (id, x, y) in placed {
        if let Some(node) = arena.nodes.get_mut(&id) {
            if !node.placed {
                node.x = x;
                node.y = y;
                node.placed = true;
                node.provisional = provisional;
            }
        }
    }
}

fn place_specific(arena: &mut Arena, algorithm: Algorithm, seed: u32) -> Result<(), String> {
    if arena.nodes.values().all(|node| node.placed) {
        return Ok(());
    }
    let ids: Vec<&str> = arena.nodes.keys().map(String::as_str).collect();
    let owned = edge_records(arena);
    let refs = edge_refs(&owned);
    let fixed = fixed_map(arena);
    let anchors: Vec<&str> = arena.anchors.iter().map(String::as_str).collect();
    let placed = match algorithm {
        Algorithm::Radial => layout::anchored_radial(&ids, &refs, &anchors, seed, Some(&fixed)),
        Algorithm::LayeredDag => layout::layered_dag(&ids, &refs, Some(&fixed)),
        _ => order::layout(&ids, &refs, algorithm, seed),
    };
    // `ids` and `refs` borrow the arena, so the layout result is owned before we write it back.
    write_unplaced(arena, placed, false);
    Ok(())
}

fn place_unplaced(arena: &mut Arena, spec: &Spec) -> Result<(), String> {
    if arena.nodes.values().all(|node| node.placed) {
        return Ok(());
    }
    let (algorithm, seed) = resolve::layout_choice(spec)?;
    let ids: Vec<String> = arena.nodes.keys().cloned().collect();
    let id_refs: Vec<&str> = ids.iter().map(String::as_str).collect();
    let owned = edge_records(arena);
    let refs = edge_refs(&owned);
    let fixed = fixed_map(arena);
    let all_new = fixed.is_empty();
    let anchors: Vec<&str> = arena.anchors.iter().map(String::as_str).collect();
    let placed = if algorithm == Algorithm::LayeredDag {
        layout::layered_dag(&id_refs, &refs, Some(&fixed))
    } else if algorithm == Algorithm::Radial || !anchors.is_empty() {
        layout::anchored_radial(&id_refs, &refs, &anchors, seed, Some(&fixed))
    } else if all_new {
        order::layout(&id_refs, &refs, algorithm, seed)
    } else if matches!(algorithm, Algorithm::BarnesHut | Algorithm::LinLog) {
        layout::barnes_hut(&id_refs, &refs, seed, ForceOptions::for_algorithm(algorithm), Some(&fixed))
    } else {
        let mut laid = order::layout(&id_refs, &refs, algorithm, seed);
        for (id, x, y) in &mut laid {
            if let Some((px, py)) = fixed.get(id) {
                *x = *px;
                *y = *py;
            }
        }
        laid
    };
    write_unplaced(arena, placed, true);
    Ok(())
}

fn step_force(arena: &mut Arena, params: SimParams, ticks: u32) -> Result<(u32, bool), String> {
    let seed = params.seed;
    let ids: Vec<String> = arena.nodes.keys().cloned().collect();
    // A node with no position, or only the provisional one a resolve gave it to be drawn, is
    // new to the layout. So is one that an undo took out of a run half way and a redo brought back.
    let running: BTreeSet<&str> = arena.sim.iter().flat_map(|sim| sim.ids.iter().map(String::as_str)).collect();
    let any_unplaced = arena
        .nodes
        .values()
        .any(|node| !node.placed || node.provisional || (node.arranging && !running.contains(node.id.as_str())));
    let same_params = arena.sim.as_ref().is_some_and(|sim| sim.params.matches(&params));
    // Removing nodes (a removal delta or a collapse) adds nothing for the layout to resolve:
    // the run goes on without them, at the same tick, and the rest of the layout stays put.
    let continue_sim = same_params
        && !any_unplaced
        && arena.sim.as_ref().is_some_and(|sim| {
            let had: BTreeSet<&str> = sim.ids.iter().map(String::as_str).collect();
            ids.iter().all(|id| had.contains(id.as_str()))
        });
    if continue_sim {
        let sim = arena.sim.as_mut().expect("continuing");
        if sim.ids != ids {
            prune(sim, &ids);
        }
    } else {
        // Three ways to start a run:
        // - New nodes to place: hold everything already placed and run cold, so the newcomers
        //   find room around the nodes on screen.
        // - Placed nodes joined under the same settings (they arrived with coordinates):
        //   start every node where it is and run warm.
        // - First run, or new settings: start every node where it is and run cold.
        // A node that a cold run was still placing is not settled, so it stays free in the next.
        let schedule =
            if any_unplaced || !same_params { Schedule::cold(layout::FORCE_ITERATIONS) } else { Schedule::warm() };
        let mut held = BTreeMap::new();
        for node in arena.nodes.values() {
            let settled = node.placed && !node.provisional && !node.arranging && !arena.arranged;
            let keep = node.pinned || (any_unplaced && settled);
            if keep {
                held.insert(node.id.clone(), (node.x, node.y));
            }
        }
        let id_refs: Vec<&str> = ids.iter().map(String::as_str).collect();
        let owned = edge_records(arena);
        let refs = edge_refs(&owned);
        let mut working = layout::working_layout(&id_refs, &refs, seed, Some(&held));
        if any_unplaced && !arena.anchors.is_empty() {
            let anchors: Vec<&str> = arena.anchors.iter().map(String::as_str).collect();
            let radial = layout::anchored_radial(&id_refs, &refs, &anchors, seed, Some(&held));
            let index: BTreeMap<&str, usize> =
                working.ids.iter().enumerate().map(|(index, id)| (id.as_str(), index)).collect();
            for (id, x, y) in radial {
                if let Some(&slot) = index.get(id.as_str()) {
                    if !working.fixed[slot] {
                        working.x[slot] = x;
                        working.y[slot] = y;
                    }
                }
            }
        }
        // A node already on screen starts where it is. Without this, a rebuild put every free
        // node back on the seeded circle and the layout restarted from scratch.
        for (slot, id) in working.ids.iter().enumerate() {
            if working.fixed[slot] {
                continue;
            }
            if let Some(node) = arena.nodes.get(id).filter(|node| node.placed) {
                working.x[slot] = node.x;
                working.y[slot] = node.y;
            }
        }
        // An arrangement can put nodes exactly on a line, and no force acts across it.
        if arena.arranged {
            layout::nudge(&mut working, seed);
        }
        arena.arranged = false;
        arena.sim = Some(Sim { params: params.clone(), tick: 0, schedule, ids, working, dirty: false });
    }
    let pins: Vec<(String, f64, f64)> =
        arena.nodes.values().filter(|node| node.pinned).map(|node| (node.id.clone(), node.x, node.y)).collect();
    let edge_owned = edge_records(arena);
    let room = if params.prevent_overlap {
        // Nodes that came since the last resolve have a size too.
        repaint_stale(arena)?;
        node_room(arena)
    } else {
        Vec::new()
    };
    let (published, free, tick, settled) = {
        let sim = arena.sim.as_mut().expect("sim");
        for (id, x, y) in &pins {
            if let Some(index) = sim.working.ids.iter().position(|candidate| candidate == id) {
                sim.working.x[index] = *x;
                sim.working.y[index] = *y;
                sim.working.fixed[index] = true;
            }
        }
        let pairs_before = std::mem::take(&mut sim.working.pairs);
        refresh_pairs(&mut sim.working, &edge_owned);
        let changed = sim.dirty || (continue_sim && pairs_before != sim.working.pairs);
        sim.dirty = false;
        // An edge, pin, or unpin changed a run that has cooled below a warm run: reheat it so
        // the layout responds. A run still hotter than that absorbs the change as it goes.
        if changed && sim.schedule.heat_at(sim.tick) < layout::WARM_HEAT {
            sim.schedule = Schedule::warm();
            sim.tick = 0;
            sim.working.restart_speed();
            // Nodes held while newcomers were placed are free again; only pins stay put.
            let pinned: BTreeSet<&str> = pins.iter().map(|(id, _, _)| id.as_str()).collect();
            for (slot, id) in sim.working.ids.iter().enumerate() {
                sim.working.fixed[slot] = pinned.contains(id.as_str());
            }
        }
        let options = sim.params.options();
        sim.working.room = room;
        let pinned: BTreeSet<&str> = pins.iter().map(|(id, _, _)| id.as_str()).collect();
        sim.working.pinned = sim.working.ids.iter().map(|id| pinned.contains(id.as_str())).collect();
        layout::force_ticks(&mut sim.working, sim.tick, ticks, &options, sim.schedule);
        sim.tick = sim.tick.saturating_add(ticks).min(sim.schedule.span);
        let settled = sim.tick >= sim.schedule.span;
        // Which nodes a cold run is still placing.
        let cold = sim.schedule.heat >= 1.0 && !settled;
        let free: Vec<bool> = sim.working.fixed.iter().map(|fixed| cold && !fixed).collect();
        (layout::publish(&sim.working), free, sim.tick, settled)
    };
    for ((id, x, y), arranging) in published.into_iter().zip(free) {
        if let Some(node) = arena.nodes.get_mut(&id) {
            node.x = x;
            node.y = y;
            node.placed = true;
            node.provisional = false;
            node.arranging = arranging;
        }
    }
    Ok((tick, settled))
}

/// The room each node needs around its centre, in the arena's node order: the size it was last
/// drawn at, stretched to the corners of its shape, and a gap. A node not drawn yet counts as
/// one of the default size.
fn node_room(arena: &Arena) -> Vec<f64> {
    const CORNER: f64 = 1.3;
    const GAP: f64 = 5.0;
    let drawn: BTreeMap<&str, f32> = arena
        .columns
        .iter()
        // An arena that was never resolved has columns without sizes.
        .filter(|_| arena.paint.is_some())
        .flat_map(|packed| packed.ids.iter().map(String::as_str).zip(packed.size.iter().copied()))
        .collect();
    arena.nodes.keys().map(|id| f64::from(drawn.get(id.as_str()).copied().unwrap_or(10.0)) * CORNER + GAP).collect()
}

/// Drops the nodes that are no longer in the arena from a running simulation. `ids` is the
/// arena's sorted node list and a subset of the simulation's. Pairs keep their order, so
/// `refresh_pairs` afterwards finds no change unless an edge really changed.
fn prune(sim: &mut Sim, ids: &[String]) {
    let keep: BTreeSet<&str> = ids.iter().map(String::as_str).collect();
    let working = &mut sim.working;
    let mut slot_of = vec![None; working.ids.len()];
    let mut kept = 0;
    for (slot, id) in working.ids.iter().enumerate() {
        if keep.contains(id.as_str()) {
            slot_of[slot] = Some(kept);
            kept += 1;
        }
    }
    let retain = |values: &mut Vec<f64>| {
        *values = values.iter().enumerate().filter(|(slot, _)| slot_of[*slot].is_some()).map(|(_, v)| *v).collect();
    };
    retain(&mut working.x);
    retain(&mut working.y);
    retain(&mut working.prev_fx);
    retain(&mut working.prev_fy);
    working.fixed =
        working.fixed.iter().enumerate().filter(|(slot, _)| slot_of[*slot].is_some()).map(|(_, f)| *f).collect();
    working.pairs = working.pairs.iter().filter_map(|&(u, v)| Some((slot_of[u]?, slot_of[v]?))).collect();
    working.ids = ids.to_vec();
    sim.ids = ids.to_vec();
}

fn refresh_pairs(working: &mut Working, edges: &[(String, String, String)]) {
    let index: BTreeMap<&str, usize> = working.ids.iter().enumerate().map(|(i, id)| (id.as_str(), i)).collect();
    let mut pairs = Vec::new();
    let mut degrees = vec![0u32; working.ids.len()];
    let refs = edge_refs(edges);
    let order = order::canonical_order(&working.ids.iter().map(String::as_str).collect::<Vec<_>>(), &refs);
    for edge_index in &order.edge_order {
        let (_, source, target) = refs[*edge_index as usize];
        let (Some(&u), Some(&v)) = (index.get(source), index.get(target)) else { continue };
        if u == v {
            continue;
        }
        pairs.push((u, v));
        degrees[u] += 1;
        degrees[v] += 1;
    }
    working.pairs = pairs;
    working.degrees = degrees;
}

fn view_of(arena: &Arena) -> View {
    let nodes = arena
        .nodes
        .values()
        .map(|node| resolve::Node {
            id: node.id.clone(),
            label: node.label.clone(),
            class: node.class.clone(),
            classes: (!node.classes.is_empty()).then(|| node.classes.clone()),
            attributes: (!node.attributes.is_empty()).then(|| node.attributes.clone()),
            attribute_state: (!node.attribute_state.is_empty()).then(|| node.attribute_state.clone()),
        })
        .collect();
    let edges = arena
        .edges
        .values()
        .map(|edge| resolve::Edge {
            id: edge.id.clone(),
            source: edge.source.clone(),
            target: edge.target.clone(),
            label: edge.label.clone(),
            property: edge.property.clone(),
            attributes: (!edge.attributes.is_empty()).then(|| edge.attributes.clone()),
            attribute_state: (!edge.attribute_state.is_empty()).then(|| edge.attribute_state.clone()),
            synthetic: edge.synthetic,
        })
        .collect();
    let meta = arena.meta.as_ref().and_then(|value| {
        value
            .get("abstractionLevel")
            .and_then(Value::as_str)
            .map(|level| resolve::Meta { abstraction_level: Some(level.to_string()) })
    });
    View { nodes, edges, meta }
}

fn pack_hex(color: &str) -> u32 {
    let hex = color.strip_prefix('#').unwrap_or("");
    match hex.len() {
        6 => u32::from_str_radix(hex, 16).map(|value| (value << 8) | 0xff).unwrap_or(0),
        8 => u32::from_str_radix(hex, 16).unwrap_or(0),
        _ => 0,
    }
}

fn shape_byte(name: &str) -> u8 {
    match name {
        "circle" => 0,
        "square" => 1,
        "diamond" => 2,
        "hexagon" => 3,
        "triangle" => 4,
        _ => 255,
    }
}

fn pack(arena: &Arena, view: &View, prepared: &Prepared, columns: &resolve::Columns) -> Packed {
    let mut ids = Vec::new();
    for node_index in &prepared.node_order {
        ids.push(view.nodes[*node_index as usize].id.clone());
    }
    let mut id_index: BTreeMap<&str, u32> = BTreeMap::new();
    for (index, id) in ids.iter().enumerate() {
        id_index.insert(id.as_str(), index as u32);
    }
    let mut x = Vec::new();
    let mut y = Vec::new();
    let mut size = Vec::new();
    let mut color = Vec::new();
    let mut shape = Vec::new();
    let mut flags = Vec::new();
    for (row, id) in ids.iter().enumerate() {
        let color_at = columns.nodes.color[row] as usize;
        let shape_at = columns.nodes.shape[row] as usize;
        color.push(pack_hex(&columns.strings[color_at]));
        shape.push(shape_byte(&columns.strings[shape_at]));
        let mut flag = u8::from(arena.nodes.get(id).is_some_and(|node| node.pinned));
        if columns.nodes.hidden[row] != 0 {
            flag |= 2;
        }
        if columns.nodes.is_proposed[row] != 0 {
            flag |= 4;
        }
        flags.push(flag);
        x.push(columns.nodes.x[row] as f32);
        y.push(columns.nodes.y[row] as f32);
        size.push(columns.nodes.size[row] as f32);
    }
    let mut index = Vec::new();
    let mut edge_ids = Vec::new();
    for edge_index in &prepared.edge_order {
        let edge = &view.edges[*edge_index as usize];
        edge_ids.push(edge.id.clone());
        index.push(id_index[edge.source.as_str()]);
        index.push(id_index[edge.target.as_str()]);
    }
    Packed { ids, edge_ids, x, y, size, color, index, shape, flags }
}

/// Brings the columns up to date with node positions, pins, and edges. When the node set has
/// changed since the columns were packed, it first repaints with the last resolved spec and
/// theme, so the new rows are styled and the old rows keep their style. Only an arena that
/// was never resolved gets position-only columns, with style fields left at zero.
fn write_position_columns(arena: &mut Arena) -> Result<(), String> {
    repaint_stale(arena)?;
    let ids: Vec<String> = arena.nodes.keys().cloned().collect();
    let same = arena.columns.as_ref().is_some_and(|columns| columns.ids == ids);
    if !same {
        arena.columns = Some(Packed {
            ids: ids.clone(),
            edge_ids: Vec::new(),
            x: vec![0.0; ids.len()],
            y: vec![0.0; ids.len()],
            size: vec![0.0; ids.len()],
            color: vec![0; ids.len()],
            index: Vec::new(),
            shape: vec![0; ids.len()],
            flags: vec![0; ids.len()],
        });
    }
    let id_index: BTreeMap<&str, u32> = ids.iter().enumerate().map(|(index, id)| (id.as_str(), index as u32)).collect();
    let mut edge_ids = Vec::new();
    let mut index = Vec::new();
    let owned = edge_records(arena);
    let refs = edge_refs(&owned);
    let id_refs: Vec<&str> = ids.iter().map(String::as_str).collect();
    let order = order::canonical_order(&id_refs, &refs);
    for edge_index in &order.edge_order {
        let (id, source, target) = refs[*edge_index as usize];
        if let (Some(&u), Some(&v)) = (id_index.get(source), id_index.get(target)) {
            edge_ids.push(id.to_string());
            index.push(u);
            index.push(v);
        }
    }
    let columns = arena.columns.as_mut().expect("columns");
    columns.edge_ids = edge_ids;
    columns.index = index;
    for (row, id) in ids.iter().enumerate() {
        let node = &arena.nodes[id];
        columns.x[row] = node.x as f32;
        columns.y[row] = node.y as f32;
        let mut flag = columns.flags[row] & !1;
        if node.pinned {
            flag |= 1;
        }
        columns.flags[row] = flag;
    }
    Ok(())
}
