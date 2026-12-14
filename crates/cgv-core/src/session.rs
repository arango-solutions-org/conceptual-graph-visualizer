//! A graph kept inside the module between repaints.
//!
//! `open` reads the graph and ontology once and prepares everything that does not depend on
//! the display spec. Each repaint then sends only the spec. Positions are kept too: the first
//! repaint lays the graph out, later ones reuse that layout unless the spec asks for a
//! different algorithm or seed, so a repaint never moves anything.
//!
//! Handles are plain numbers so they pass through the same text-in, text-out entry point as
//! everything else. A caller that never closes a handle leaks that graph until the process
//! or page ends.

use std::collections::BTreeMap;
use std::sync::Mutex;

use crate::ontology::Ontology;
use crate::order::Algorithm;
use crate::resolve::{self, Point, Prepared, Rows, Spec, View};

enum Positions {
    /// Not laid out yet.
    None,
    /// Given by the caller; kept until cleared.
    Set(Vec<Point>),
    /// The seeded layout for this algorithm and seed.
    Computed(Algorithm, u32, Vec<Point>),
}

struct Session {
    view: View,
    ontology: Ontology,
    prepared: Prepared,
    positions: Positions,
}

struct Registry {
    next: u32,
    open: BTreeMap<u32, Session>,
}

static REGISTRY: Mutex<Registry> = Mutex::new(Registry { next: 1, open: BTreeMap::new() });

fn registry() -> std::sync::MutexGuard<'static, Registry> {
    REGISTRY.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn missing(handle: u32) -> String {
    format!("no open graph with handle {handle}")
}

/// What `open` tells the caller: the handle, and which input node and edge each canonical
/// position is, so later answers need not repeat any id.
pub struct Opened {
    pub handle: u32,
    pub node_order: Vec<u32>,
    pub edge_order: Vec<u32>,
    pub dropped_edges: u32,
}

pub fn open(view: View, ontology: Ontology) -> Opened {
    let prepared = Prepared::new(&view, &ontology);
    let mut registry = registry();
    let handle = registry.next;
    registry.next += 1;
    let opened = Opened {
        handle,
        node_order: prepared.node_order.clone(),
        edge_order: prepared.edge_order.clone(),
        dropped_edges: prepared.dropped_edges,
    };
    registry.open.insert(handle, Session { view, ontology, prepared, positions: Positions::None });
    opened
}

pub fn close(handle: u32) -> bool {
    registry().open.remove(&handle).is_some()
}

/// Pins every node where the caller says; `None` goes back to the spec's seeded layout.
pub fn set_positions(handle: u32, by_id: Option<&BTreeMap<String, Point>>) -> Result<(), String> {
    let mut registry = registry();
    let session = registry.open.get_mut(&handle).ok_or_else(|| missing(handle))?;
    session.positions = match by_id {
        Some(map) => Positions::Set(session.prepared.positions_from(&session.view, map)),
        None => Positions::None,
    };
    Ok(())
}

/// Resolves the open graph against `spec` and hands the rows to `shape` while the graph is
/// still borrowed, so the caller can turn them into either answer shape.
pub fn resolve<T>(
    handle: u32,
    spec: &Spec,
    theme: Option<&str>,
    shape: impl FnOnce(Rows, &View, &Prepared) -> T,
) -> Result<T, String> {
    let mut registry = registry();
    let session = registry.open.get_mut(&handle).ok_or_else(|| missing(handle))?;
    if !matches!(session.positions, Positions::Set(_)) {
        let (algorithm, seed) = resolve::layout_choice(spec)?;
        let current = matches!(&session.positions, Positions::Computed(a, s, _) if *a == algorithm && *s == seed);
        if !current {
            let laid_out = session.prepared.layout(&session.view, algorithm, seed);
            session.positions = Positions::Computed(algorithm, seed, laid_out);
        }
    }
    let points: &[Point] = match &session.positions {
        Positions::Set(points) | Positions::Computed(_, _, points) => points,
        Positions::None => &[],
    };
    let rows = resolve::resolve_rows(spec, &session.view, &session.ontology, &session.prepared, points, theme)?;
    Ok(shape(rows, &session.view, &session.prepared))
}
