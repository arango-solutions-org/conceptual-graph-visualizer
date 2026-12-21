//! Canonical graph order and the seeded layout that is keyed on it.
//!
//! Order is by Unicode code point, which is what Rust `str` comparison and Python `sorted`
//! both do. JavaScript's `localeCompare` (ICU collation) and its `<` (UTF-16 code units) are
//! each a different order.

use std::collections::{BTreeMap, BTreeSet};

pub struct CanonicalOrder {
    /// Indices into the input nodes, in canonical order.
    pub node_order: Vec<u32>,
    /// Indices into the input edges that survive, in canonical order.
    pub edge_order: Vec<u32>,
    /// Edges dropped because an endpoint is not among the nodes.
    pub dropped_edges: u32,
}

/// Takes ids only and returns permutations, so callers reorder their own objects and no
/// node payload has to cross a language boundary.
pub fn canonical_order(nodes: &[&str], edges: &[(&str, &str, &str)]) -> CanonicalOrder {
    let mut node_order: Vec<u32> = (0..nodes.len() as u32).collect();
    node_order.sort_by(|a, b| nodes[*a as usize].cmp(nodes[*b as usize]));

    let present: BTreeSet<&str> = nodes.iter().copied().collect();
    let mut edge_order: Vec<u32> = (0..edges.len() as u32)
        .filter(|i| {
            let (_, s, t) = edges[*i as usize];
            present.contains(s) && present.contains(t)
        })
        .collect();
    let dropped_edges = (edges.len() - edge_order.len()) as u32;
    edge_order.sort_by(|a, b| edges[*a as usize].cmp(&edges[*b as usize]));

    CanonicalOrder { node_order, edge_order, dropped_edges }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Algorithm {
    Force,
    Circular,
    Grid,
    /// ForceAtlas2 with a Barnes-Hut quadtree, O(N log N) a tick. Distinct from `Force`, the
    /// pairwise seeded layout whose recorded answers stay as they are.
    BarnesHut,
    /// ForceAtlas2 in LinLog mode, with hub dissuasion.
    LinLog,
    /// Places unplaced neighbors on a ring around anchor seeds.
    Radial,
    /// Longest-path layers for a hierarchy.
    LayeredDag,
}

impl Algorithm {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "forceAtlas2" => Some(Self::Force),
            "circular" => Some(Self::Circular),
            "grid" => Some(Self::Grid),
            "barnesHut" => Some(Self::BarnesHut),
            "linLog" => Some(Self::LinLog),
            "radial" => Some(Self::Radial),
            "layeredDag" => Some(Self::LayeredDag),
            _ => None,
        }
    }
}

/// Mulberry32, bit-for-bit the generator in `packages/core/src/layout.ts`.
struct Mulberry32(u32);

impl Mulberry32 {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let a = self.0;
        let mut t = (a ^ (a >> 15)).wrapping_mul(1 | a);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }
}

/// Round to four decimals, halves up, never returning negative zero.
fn round4(v: f64) -> f64 {
    (v * 10_000.0 + 0.5).floor() / 10_000.0 + 0.0
}

/// `sqrt(x² + y²)`: only correctly rounded IEEE operations, so every platform agrees.
fn length(dx: f64, dy: f64) -> f64 {
    (dx * dx + dy * dy).sqrt().max(0.01)
}

/// Port of `computeDeterministicLayout`. `ids` and `edges` may arrive in any order.
/// Returns canonical ids with their coordinates.
///
/// `sin` and `cos` go through the `libm` crate (software implementations) so a native build
/// and a WebAssembly build produce the same bits; the platform versions are not required to
/// agree with each other. Square root, floor and ceil are exact everywhere, so those use the
/// hardware instruction.
pub fn layout(ids: &[&str], edges: &[(&str, &str, &str)], algorithm: Algorithm, seed: u32) -> Vec<(String, f64, f64)> {
    // Pairwise force, circular, and grid stay in this function so their recorded answers do not move.
    // Barnes-Hut, LinLog, radial, and layeredDag are dispatched beside them.
    if let Some(placed) = crate::layout::dispatch(ids, edges, algorithm, seed) {
        return placed;
    }
    let order = canonical_order(ids, edges);
    let sorted: Vec<&str> = order.node_order.iter().map(|i| ids[*i as usize]).collect();
    let n = sorted.len();
    if n == 0 {
        return Vec::new();
    }
    if n == 1 {
        return vec![(sorted[0].to_string(), 0.0, 0.0)];
    }
    let nf = n as f64;

    if algorithm == Algorithm::Grid {
        let cols = nf.sqrt().ceil() as usize;
        return sorted
            .iter()
            .enumerate()
            .map(|(i, id)| (id.to_string(), round4((i % cols) as f64 * 100.0), round4((i / cols) as f64 * 100.0)))
            .collect();
    }

    let radius = 100f64.max(nf * 18.0);
    let tau = 2.0 * core::f64::consts::PI;

    if algorithm == Algorithm::Circular {
        return sorted
            .iter()
            .enumerate()
            .map(|(i, id)| {
                let angle = tau * i as f64 / nf;
                (id.to_string(), round4(libm::cos(angle) * radius), round4(libm::sin(angle) * radius))
            })
            .collect();
    }

    let mut rand = Mulberry32(seed);
    let mut x = vec![0.0f64; n];
    let mut y = vec![0.0f64; n];
    for i in 0..n {
        let angle = tau * i as f64 / nf;
        let jitter = (rand.next() - 0.5) * 10.0;
        x[i] = libm::cos(angle) * radius + jitter;
        y[i] = libm::sin(angle) * radius + (rand.next() - 0.5) * 10.0;
    }

    let index: BTreeMap<&str, usize> = sorted.iter().enumerate().map(|(i, id)| (*id, i)).collect();
    let pairs: Vec<(usize, usize)> = order
        .edge_order
        .iter()
        .filter_map(|i| {
            let (_, s, t) = edges[*i as usize];
            Some((*index.get(s)?, *index.get(t)?))
        })
        .filter(|(u, v)| u != v)
        .collect();

    let area = (radius * 2.0) * (radius * 2.0);
    let k = (area / nf).sqrt();
    let iterations = 25;
    let mut dx_acc = vec![0.0f64; n];
    let mut dy_acc = vec![0.0f64; n];

    for iter in 0..iterations {
        dx_acc.fill(0.0);
        dy_acc.fill(0.0);
        let temp = (radius * 0.25) * (1.0 - iter as f64 / iterations as f64);

        for i in 0..n {
            for j in (i + 1)..n {
                let dx = x[i] - x[j];
                let dy = y[i] - y[j];
                let dist = length(dx, dy);
                let force = (k * k) / dist;
                let fx = (dx / dist) * force;
                let fy = (dy / dist) * force;
                dx_acc[i] += fx;
                dy_acc[i] += fy;
                dx_acc[j] -= fx;
                dy_acc[j] -= fy;
            }
        }
        for &(u, v) in &pairs {
            let dx = x[u] - x[v];
            let dy = y[u] - y[v];
            let dist = length(dx, dy);
            let force = (dist * dist) / k;
            let fx = (dx / dist) * force;
            let fy = (dy / dist) * force;
            dx_acc[u] -= fx;
            dy_acc[u] -= fy;
            dx_acc[v] += fx;
            dy_acc[v] += fy;
        }
        for i in 0..n {
            let dist = length(dx_acc[i], dy_acc[i]);
            let step = dist.min(temp);
            x[i] += (dx_acc[i] / dist) * step;
            y[i] += (dy_acc[i] / dist) * step;
        }
    }

    sorted.iter().enumerate().map(|(i, id)| (id.to_string(), round4(x[i]), round4(y[i]))).collect()
}
