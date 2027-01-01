//! The contract core: the rules every surface must agree on, as one Rust crate.
//!
//! `call` is the whole foreign interface: an operation name and a JSON document in, a JSON
//! document out. The WebAssembly, Python and command-line wrappers are each a few lines
//! around it, so all three run exactly this code.

pub mod arena;
mod arrange;
pub mod detail;
pub mod fabric;
pub mod icons;
pub mod identity;
mod layout;
pub mod menu;
pub mod ontology;
pub mod order;
pub mod palette;
pub mod project;
pub mod resolve;
pub mod rules;
pub mod schema;
pub mod session;
pub mod settings;
mod sparql;
pub mod summary;
pub mod themes;
pub mod validate;

use std::borrow::Cow;

use serde::Deserialize;
use serde_json::{json, Map, Value};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Deserialize)]
struct SparqlIn {
    text: String,
    #[serde(default)]
    shorten: bool,
}

#[derive(Deserialize)]
struct ValidateIn {
    spec: Value,
    #[serde(default)]
    ontology: Option<ontology::Ontology>,
}

/// Ids are borrowed from the input text where they need no unescaping.
#[derive(Deserialize)]
struct GraphIn<'a> {
    #[serde(borrow)]
    nodes: Vec<Cow<'a, str>>,
    #[serde(borrow, default)]
    edges: Vec<(Cow<'a, str>, Cow<'a, str>, Cow<'a, str>)>,
    #[serde(default)]
    algorithm: Option<String>,
    #[serde(default)]
    seed: Option<i64>,
    /// Optional Barnes-Hut switches. Ignored by pairwise `forceAtlas2`, circular, and grid.
    #[serde(default, rename = "linLog")]
    lin_log: Option<bool>,
    #[serde(default, rename = "dissuadeHubs")]
    dissuade_hubs: Option<bool>,
    #[serde(default, rename = "strongGravity")]
    strong_gravity: Option<bool>,
    #[serde(default)]
    theta: Option<f64>,
}

#[derive(Deserialize)]
struct ArrangeNodeIn<'a> {
    #[serde(borrow)]
    id: Cow<'a, str>,
    /// The radius of the room the node needs.
    room: f64,
    /// Where the node is pinned, if it is.
    #[serde(default)]
    pin: Option<resolve::Point>,
}

#[derive(Deserialize)]
struct ArrangeIn<'a> {
    #[serde(borrow)]
    nodes: Vec<ArrangeNodeIn<'a>>,
    #[serde(borrow, default)]
    edges: Vec<(Cow<'a, str>, Cow<'a, str>, Cow<'a, str>)>,
    algorithm: String,
    #[serde(default)]
    seed: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RootIn {
    sub_class_edges: Vec<ontology::SubClassEdge>,
    class_iri: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MintIn {
    root_class: String,
    #[serde(default)]
    identity_keys: Vec<String>,
    #[serde(default)]
    attributes: Map<String, Value>,
    #[serde(default)]
    tenant_id: Option<String>,
    #[serde(default)]
    ephemeral_seed: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EdgeIdIn {
    property_iri: String,
    source_id: String,
    target_id: String,
    #[serde(default)]
    discriminator: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolveIn {
    spec: resolve::Spec,
    view: resolve::View,
    ontology: ontology::Ontology,
    #[serde(default)]
    theme: Option<String>,
    #[serde(default)]
    frozen_positions: Option<std::collections::BTreeMap<String, resolve::Point>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TermsIn {
    ontology: ontology::Ontology,
    #[serde(default)]
    class_iri: Option<String>,
}

#[derive(Deserialize)]
struct OpenIn {
    view: resolve::View,
    ontology: ontology::Ontology,
}

#[derive(Deserialize)]
struct HandleIn {
    handle: u32,
}

#[derive(Deserialize)]
struct PositionsIn {
    handle: u32,
    #[serde(default)]
    positions: Option<std::collections::BTreeMap<String, resolve::Point>>,
}

#[derive(Deserialize)]
struct RepaintIn {
    handle: u32,
    spec: resolve::Spec,
    #[serde(default)]
    theme: Option<String>,
    /// "columns" (the default) or "objects".
    #[serde(default)]
    shape: Option<String>,
}

#[derive(Deserialize)]
struct LayersIn {
    layers: Vec<Value>,
    ontology: ontology::Ontology,
}

#[derive(Deserialize)]
struct OntologyIn {
    ontology: ontology::Ontology,
}

#[derive(Deserialize)]
struct ThemeIn {
    theme: Value,
    ontology: ontology::Ontology,
}

#[derive(Deserialize)]
struct StatusIn {
    #[serde(default)]
    meta: Value,
    #[serde(default)]
    refused: Value,
}

#[derive(Deserialize)]
struct DescribeIn {
    ontology: ontology::Ontology,
    #[serde(default)]
    node: Option<detail::NodeIn>,
    #[serde(default)]
    edge: Option<detail::EdgeIn>,
}

#[derive(Deserialize)]
struct PaletteIn {
    ontology: ontology::Ontology,
    #[serde(default)]
    theme: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EffectiveClassIn {
    ontology: ontology::Ontology,
    asserted_classes: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeysIn {
    ontology: ontology::Ontology,
    class_iri: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubclassIn {
    ontology: ontology::Ontology,
    candidate_class: String,
    ancestor_class: String,
}

fn parse<'a, T: Deserialize<'a>>(input: &'a str) -> Result<T, String> {
    serde_json::from_str(input).map_err(|e| format!("bad input: {e}"))
}

fn edge_refs<'b>(edges: &'b [(Cow<'_, str>, Cow<'_, str>, Cow<'_, str>)]) -> Vec<(&'b str, &'b str, &'b str)> {
    edges.iter().map(|(i, s, t)| (i.as_ref(), s.as_ref(), t.as_ref())).collect()
}

/// Writes a result straight to JSON text, without building an intermediate tree.
fn text<T: serde::Serialize>(value: &T) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| e.to_string())
}

fn dispatch(op: &str, input: &str) -> Result<String, String> {
    match op {
        "version" => text(&VERSION),
        "specSchema" => Ok(validate::SPEC_SCHEMA_JSON.to_string()),
        "validateSpec" => {
            let v: ValidateIn = parse(input)?;
            let result = validate::validate_spec(&v.spec, v.ontology.as_ref());
            text(&result)
        }
        "layerSpecs" => {
            let l: LayersIn = parse(input)?;
            text(&themes::layer_specs(&l.layers, &l.ontology)?)
        }
        "openTheme" => {
            let t: ThemeIn = parse(input)?;
            text(&themes::open_theme(&t.theme, &t.ontology))
        }
        "ontologyLook" => {
            let o: OntologyIn = parse(input)?;
            text(&themes::ontology_look(&o.ontology))
        }
        "graphStatus" => {
            let v: StatusIn = parse(input)?;
            text(&detail::graph_status(&v.meta, &v.refused))
        }
        "describeElement" => {
            let v: DescribeIn = parse(input)?;
            match (v.node, v.edge) {
                (Some(node), None) => text(&detail::describe_node(&v.ontology, node)),
                (None, Some(edge)) => text(&detail::describe_edge(&v.ontology, edge)),
                _ => Err("describeElement takes a node or an edge".to_string()),
            }
        }
        "describeSparql" => {
            let q: SparqlIn = parse(input)?;
            text(&sparql::for_reader(&q.text, q.shorten))
        }
        "identityKeys" => {
            let k: KeysIn = parse(input)?;
            text(&project::identity_keys(&k.ontology, &k.class_iri))
        }
        "classSummary" => text(&summary::class_summary(&parse(input)?)),
        "typeLinks" => text(&summary::type_links(&parse(input)?)),
        "fabricRelations" => text(&fabric::relations(&parse(input)?)),
        "projectCdfEnvelope" => text(&fabric::project(parse(input)?, &identity::Rounded::of(input))),
        "widenFabricQuery" => text(&fabric::widen(parse(input)?)),
        "projectSparqlResult" => text(&project::project(parse(input)?, &identity::Rounded::of(input))),
        "canonicalOrder" => {
            let g: GraphIn = parse(input)?;
            let nodes: Vec<&str> = g.nodes.iter().map(AsRef::as_ref).collect();
            let o = order::canonical_order(&nodes, &edge_refs(&g.edges));
            text(&json!({ "nodeOrder": o.node_order, "edgeOrder": o.edge_order, "droppedEdges": o.dropped_edges }))
        }
        "layout" => {
            let g: GraphIn = parse(input)?;
            let name = g.algorithm.as_deref().unwrap_or("forceAtlas2");
            let algorithm =
                order::Algorithm::parse(name).ok_or_else(|| format!("unknown layout algorithm \"{name}\""))?;
            let nodes: Vec<&str> = g.nodes.iter().map(AsRef::as_ref).collect();
            let edges = edge_refs(&g.edges);
            let seed = g.seed.unwrap_or(42) as u32;
            let placed = if matches!(algorithm, order::Algorithm::BarnesHut | order::Algorithm::LinLog)
                && (g.lin_log.is_some() || g.dissuade_hubs.is_some() || g.strong_gravity.is_some() || g.theta.is_some())
            {
                let lin_log = g.lin_log.unwrap_or(algorithm == order::Algorithm::LinLog);
                let dissuade_hubs = g.dissuade_hubs.unwrap_or(algorithm == order::Algorithm::LinLog);
                let theta = g.theta.filter(|t| *t > 0.0).unwrap_or(layout::THETA);
                layout::barnes_hut(
                    &nodes,
                    &edges,
                    seed,
                    layout::ForceOptions {
                        lin_log,
                        dissuade_hubs,
                        strong_gravity: g.strong_gravity.unwrap_or(false),
                        theta,
                        iterations: layout::FORCE_ITERATIONS,
                    },
                    None,
                )
            } else {
                order::layout(&nodes, &edges, algorithm, seed)
            };
            let ids: Vec<&str> = placed.iter().map(|(id, _, _)| id.as_str()).collect();
            let xy: Vec<f64> = placed.iter().flat_map(|(_, x, y)| [*x, *y]).collect();
            text(&json!({ "ids": ids, "xy": xy }))
        }
        "findRootClass" => {
            let r: RootIn = parse(input)?;
            let edges: Vec<(String, String)> =
                r.sub_class_edges.into_iter().map(|e| (e.sub_class, e.super_class)).collect();
            text(&identity::find_root_class(&edges, &r.class_iri))
        }
        "mintConceptualId" => {
            let m: MintIn = parse(input)?;
            let (id, kind) = identity::mint_conceptual_id(
                &m.root_class,
                &m.identity_keys,
                &m.attributes,
                m.tenant_id.as_deref(),
                m.ephemeral_seed.as_deref(),
                &identity::Rounded::of(input),
            );
            text(&json!({ "id": id, "identityKind": kind }))
        }
        "mintConceptualEdgeId" => {
            let e: EdgeIdIn = parse(input)?;
            text(&identity::mint_conceptual_edge_id(
                &e.property_iri,
                &e.source_id,
                &e.target_id,
                e.discriminator.as_deref(),
            ))
        }
        // What `arrangeArena` does, for a graph that is not in an arena.
        "arrange" => {
            let a: ArrangeIn = parse(input)?;
            let how = arrange::Arrangement::parse(&a.algorithm)?;
            if let Some(node) = a.nodes.iter().find(|node| node.room <= 0.0) {
                return Err(format!("node {} needs a room above 0", node.id));
            }
            let items: Vec<arrange::Item> = a
                .nodes
                .iter()
                .map(|node| arrange::Item {
                    id: &node.id,
                    room: node.room,
                    pin: node.pin.as_ref().map(|at| (at.x, at.y)),
                })
                .collect();
            let edges: Vec<(&str, &str, &str)> =
                a.edges.iter().map(|(id, s, t)| (id.as_ref(), s.as_ref(), t.as_ref())).collect();
            let placed = arrange::arrange(&items, &edges, how, a.seed.unwrap_or(42) as u32);
            let ids: Vec<&str> = placed.iter().map(|(id, _, _)| id.as_str()).collect();
            let xy: Vec<f64> = placed.iter().flat_map(|(_, x, y)| [*x, *y]).collect();
            text(&json!({ "ids": ids, "xy": xy }))
        }
        "resolveVisualState" => {
            let r: ResolveIn = parse(input)?;
            let options = resolve::Options { theme: r.theme, frozen_positions: r.frozen_positions };
            let state = resolve::resolve_visual_state(&r.spec, &r.view, &r.ontology, &options)?;
            text(&state)
        }
        "resolveColumns" => {
            let r: ResolveIn = parse(input)?;
            let options = resolve::Options { theme: r.theme, frozen_positions: r.frozen_positions };
            let (rows, prepared) = resolve::resolve_once(&r.spec, &r.view, &r.ontology, &options)?;
            text(&rows.into_columns(Some(&prepared)))
        }
        "openGraph" => {
            let o: OpenIn = parse(input)?;
            let opened = session::open(o.view, o.ontology);
            text(&json!({
                "handle": opened.handle,
                "nodeOrder": opened.node_order,
                "edgeOrder": opened.edge_order,
                "droppedEdges": opened.dropped_edges,
            }))
        }
        "setPositions" => {
            let p: PositionsIn = parse(input)?;
            session::set_positions(p.handle, p.positions.as_ref())?;
            text(&true)
        }
        "resolveGraph" => {
            let r: RepaintIn = parse(input)?;
            match r.shape.as_deref().unwrap_or("columns") {
                "columns" => session::resolve(r.handle, &r.spec, r.theme.as_deref(), |rows, _, _| {
                    text(&rows.into_columns(None))
                })?,
                "objects" => session::resolve(r.handle, &r.spec, r.theme.as_deref(), |rows, view, prepared| {
                    text(&rows.into_state(view, prepared))
                })?,
                other => Err(format!("unknown answer shape \"{other}\"")),
            }
        }
        "closeGraph" => {
            let h: HandleIn = parse(input)?;
            text(&session::close(h.handle))
        }
        "openArena" => text(&arena::open(input)?),
        "applyDelta" => text(&arena::apply_delta(input)?),
        "pinPositions" => text(&arena::pin_positions(input)?),
        "unpinNodes" => text(&arena::unpin_nodes(input)?),
        "collapseNeighborhood" => text(&arena::collapse_neighborhood(input)?),
        "resolveArena" => text(&arena::resolve_arena(input)?),
        "arrangeArena" => text(&arena::arrange_arena(input)?),
        "stepLayout" => text(&arena::step_layout(input)?),
        "describeArena" => text(&arena::describe(input)?),
        "arenaColumns" => text(&arena::columns_json(input)?),
        "closeArena" => text(&arena::close(input)?),
        "rememberView" => text(&arena::remember_view(input)?),
        "undoArena" => text(&arena::undo(input)?),
        "redoArena" => text(&arena::redo(input)?),
        "treeColorsPalette" => {
            let p: PaletteIn = parse(input)?;
            let name = p.theme.as_deref().unwrap_or("dark");
            let theme = palette::Theme::parse(name).ok_or_else(|| format!("unknown theme \"{name}\""))?;
            let index = ontology::OntologyIndex::new(&p.ontology);
            text(&palette::tree_colors_palette(&index, theme))
        }
        "iconNames" => text(&icons::names().collect::<Vec<_>>()),
        "ruleTerms" => {
            let t: TermsIn = parse(input)?;
            let index = ontology::OntologyIndex::new(&t.ontology);
            text(&rules::rule_terms(&index, t.class_iri.as_deref()))
        }
        "styleSettings" => text(&settings::style_settings(&parse(input)?)?),
        "resolveEffectiveClass" => {
            let c: EffectiveClassIn = parse(input)?;
            let index = ontology::OntologyIndex::new(&c.ontology);
            let asserted: Vec<&str> = c.asserted_classes.iter().map(String::as_str).collect();
            text(&index.resolve_effective_class(&asserted))
        }
        "isSubclassOf" => {
            let s: SubclassIn = parse(input)?;
            let index = ontology::OntologyIndex::new(&s.ontology);
            text(&index.is_subclass_of(&s.candidate_class, &s.ancestor_class))
        }
        "legalProperties" => {
            let k: KeysIn = parse(input)?;
            let index = ontology::OntologyIndex::new(&k.ontology);
            text(&menu::legal_properties(&index, &k.class_iri))
        }
        "contextMenu" => text(&menu::context_menu(&parse(input)?)),
        other => Err(format!("unknown operation \"{other}\"")),
    }
}

/// Runs one operation. Always returns JSON: `{"ok": <result>}` or `{"error": "<message>"}`.
pub fn call(op: &str, input: &str) -> String {
    match dispatch(op, input) {
        Ok(result) => format!("{{\"ok\":{result}}}"),
        Err(message) => json!({ "error": message }).to_string(),
    }
}
