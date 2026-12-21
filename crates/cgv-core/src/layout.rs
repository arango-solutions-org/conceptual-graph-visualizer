//! Scalable layouts. Pairwise `forceAtlas2`, circular, and grid stay in `order.rs` so their
//! recorded answers do not move. This module adds Barnes-Hut ForceAtlas2 (optional LinLog and
//! hub dissuasion), anchored radial expansion, and a layered hierarchy.

use std::collections::{BTreeMap, BTreeSet};

use crate::order::{self, Algorithm};

pub(crate) const FORCE_ITERATIONS: u32 = 25;
pub(crate) const THETA: f64 = 1.2;
/// A warm run, for a layout that is already on screen: a tenth of the cold starting
/// temperature, cooling to zero over this many ticks.
pub(crate) const WARM_TICKS: u32 = 10;
pub(crate) const WARM_HEAT: f64 = 0.1;
const RING: f64 = 64.0;
const OUTER_RING: f64 = 128.0;

#[derive(Clone, Copy)]
pub(crate) struct ForceOptions {
    pub lin_log: bool,
    pub dissuade_hubs: bool,
    pub theta: f64,
    pub iterations: u32,
}

impl ForceOptions {
    pub(crate) fn barnes_hut() -> Self {
        Self { lin_log: false, dissuade_hubs: false, theta: THETA, iterations: FORCE_ITERATIONS }
    }

    pub(crate) fn lin_log() -> Self {
        Self { lin_log: true, dissuade_hubs: true, theta: THETA, iterations: FORCE_ITERATIONS }
    }

    pub(crate) fn for_algorithm(algorithm: Algorithm) -> Self {
        if algorithm == Algorithm::LinLog {
            Self::lin_log()
        } else {
            Self::barnes_hut()
        }
    }
}

/// How hot a simulation runs and for how long. The step limit at tick `t` is
/// `radius / 4 * heat * (1 - t / span)`; at `t >= span` nothing moves.
#[derive(Clone, Copy)]
pub(crate) struct Schedule {
    pub span: u32,
    pub heat: f64,
}

impl Schedule {
    /// The full run that a fresh layout gets. `heat` is 1, so the arithmetic is the same as
    /// before schedules existed and recorded answers do not move.
    pub(crate) fn cold(span: u32) -> Self {
        Self { span: span.max(1), heat: 1.0 }
    }

    /// A short, cool run that lets a settled layout respond to a change without scattering it.
    pub(crate) fn warm() -> Self {
        Self { span: WARM_TICKS, heat: WARM_HEAT }
    }

    /// The fraction of the cold starting temperature left at `tick`.
    pub(crate) fn heat_at(&self, tick: u32) -> f64 {
        let cooled = 1.0 - (tick as f64 / f64::from(self.span));
        cooled.max(0.0) * self.heat
    }
}

/// Working coordinates for one progressive simulation. `fixed` nodes are not moved.
pub(crate) struct Working {
    pub ids: Vec<String>,
    pub x: Vec<f64>,
    pub y: Vec<f64>,
    pub fixed: Vec<bool>,
    pub pairs: Vec<(usize, usize)>,
    pub degrees: Vec<u32>,
    pub radius: f64,
}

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

fn place_ring<'a>(
    pos: &mut BTreeMap<&'a str, (f64, f64)>,
    members: &[&'a str],
    cx: f64,
    cy: f64,
    radius: f64,
    turn: f64,
) {
    let count = members.len();
    if count == 0 {
        return;
    }
    let tau = 2.0 * core::f64::consts::PI;
    let nf = count as f64;
    for (i, id) in members.iter().enumerate() {
        let angle = tau * ((i as f64 + turn) / nf);
        let x = round4(cx + libm::cos(angle) * radius);
        let y = round4(cy + libm::sin(angle) * radius);
        pos.insert(*id, (x, y));
    }
}

fn round4(v: f64) -> f64 {
    (v * 10_000.0 + 0.5).floor() / 10_000.0 + 0.0
}

fn length(dx: f64, dy: f64) -> f64 {
    (dx * dx + dy * dy).sqrt().max(0.01)
}

/// `None` for the three Phase 0 algorithms, which `order::layout` still runs itself.
pub(crate) fn dispatch(
    ids: &[&str],
    edges: &[(&str, &str, &str)],
    algorithm: Algorithm,
    seed: u32,
) -> Option<Vec<(String, f64, f64)>> {
    match algorithm {
        Algorithm::Force | Algorithm::Circular | Algorithm::Grid => None,
        Algorithm::BarnesHut => Some(barnes_hut(ids, edges, seed, ForceOptions::barnes_hut(), None)),
        Algorithm::LinLog => Some(barnes_hut(ids, edges, seed, ForceOptions::lin_log(), None)),
        Algorithm::Radial => Some(anchored_radial(ids, edges, &[], seed, None)),
        Algorithm::LayeredDag => Some(layered_dag(ids, edges, None)),
    }
}

pub(crate) fn barnes_hut(
    ids: &[&str],
    edges: &[(&str, &str, &str)],
    seed: u32,
    options: ForceOptions,
    fixed: Option<&BTreeMap<String, (f64, f64)>>,
) -> Vec<(String, f64, f64)> {
    let mut working = working_layout(ids, edges, seed, fixed);
    force_ticks(&mut working, 0, options.iterations, &options, Schedule::cold(options.iterations));
    publish(&working)
}

/// Advances a simulation by up to `ticks` iterations starting at `from_tick` (0-based) of
/// `schedule`. Ticks past the end of the schedule would move nothing, so they are not run.
pub(crate) fn force_ticks(
    working: &mut Working,
    from_tick: u32,
    ticks: u32,
    options: &ForceOptions,
    schedule: Schedule,
) {
    let n = working.x.len();
    if n < 2 || ticks == 0 {
        return;
    }
    let nf = n as f64;
    let area = (working.radius * 2.0) * (working.radius * 2.0);
    let k = (area / nf).sqrt();
    let mut dx_acc = vec![0.0f64; n];
    let mut dy_acc = vec![0.0f64; n];
    for step in 0..ticks {
        let tick = from_tick.saturating_add(step);
        if tick >= schedule.span {
            break;
        }
        let temp = (working.radius * 0.25) * schedule.heat_at(tick);
        dx_acc.fill(0.0);
        dy_acc.fill(0.0);
        repel(working, k, options.theta, &mut dx_acc, &mut dy_acc);
        for &(u, v) in &working.pairs {
            let dx = working.x[u] - working.x[v];
            let dy = working.y[u] - working.y[v];
            let dist = length(dx, dy);
            let base = if options.lin_log { libm::log(1.0 + dist) } else { (dist * dist) / k };
            let fx = (dx / dist) * base;
            let fy = (dy / dist) * base;
            let du = if options.dissuade_hubs { f64::from(working.degrees[u]).max(1.0) } else { 1.0 };
            let dv = if options.dissuade_hubs { f64::from(working.degrees[v]).max(1.0) } else { 1.0 };
            dx_acc[u] -= fx / du;
            dy_acc[u] -= fy / du;
            dx_acc[v] += fx / dv;
            dy_acc[v] += fy / dv;
        }
        if temp == 0.0 {
            continue;
        }
        for i in 0..n {
            if working.fixed[i] {
                continue;
            }
            let dist = length(dx_acc[i], dy_acc[i]);
            let step_len = dist.min(temp);
            working.x[i] += (dx_acc[i] / dist) * step_len;
            working.y[i] += (dy_acc[i] / dist) * step_len;
        }
    }
}

pub(crate) fn publish(working: &Working) -> Vec<(String, f64, f64)> {
    working
        .ids
        .iter()
        .enumerate()
        .map(|(i, id)| {
            if working.fixed[i] {
                (id.clone(), working.x[i], working.y[i])
            } else {
                (id.clone(), round4(working.x[i]), round4(working.y[i]))
            }
        })
        .collect()
}

pub(crate) fn working_layout(
    ids: &[&str],
    edges: &[(&str, &str, &str)],
    seed: u32,
    fixed: Option<&BTreeMap<String, (f64, f64)>>,
) -> Working {
    let order = order::canonical_order(ids, edges);
    let sorted: Vec<&str> = order.node_order.iter().map(|i| ids[*i as usize]).collect();
    let n = sorted.len();
    let nf = n as f64;
    let radius = 100f64.max(nf * 18.0);
    let mut x = vec![0.0f64; n];
    let mut y = vec![0.0f64; n];
    let mut held = vec![false; n];
    if n == 1 {
        if let Some((px, py)) = fixed.and_then(|m| m.get(sorted[0])) {
            x[0] = *px;
            y[0] = *py;
            held[0] = true;
        }
        return Working {
            ids: sorted.into_iter().map(str::to_string).collect(),
            x,
            y,
            fixed: held,
            pairs: Vec::new(),
            degrees: vec![0],
            radius,
        };
    }
    if n > 1 {
        let tau = 2.0 * core::f64::consts::PI;
        let mut rand = Mulberry32(seed);
        for i in 0..n {
            let angle = tau * i as f64 / nf;
            let jx = (rand.next() - 0.5) * 10.0;
            let jy = (rand.next() - 0.5) * 10.0;
            if let Some((px, py)) = fixed.and_then(|m| m.get(sorted[i])) {
                x[i] = *px;
                y[i] = *py;
                held[i] = true;
            } else {
                x[i] = libm::cos(angle) * radius + jx;
                y[i] = libm::sin(angle) * radius + jy;
            }
        }
    }
    let index: BTreeMap<&str, usize> = sorted.iter().enumerate().map(|(i, id)| (*id, i)).collect();
    let mut pairs = Vec::new();
    let mut degrees = vec![0u32; n];
    for edge_index in &order.edge_order {
        let (_, source, target) = edges[*edge_index as usize];
        let (Some(&u), Some(&v)) = (index.get(source), index.get(target)) else { continue };
        if u == v {
            continue;
        }
        pairs.push((u, v));
        degrees[u] += 1;
        degrees[v] += 1;
    }
    Working { ids: sorted.into_iter().map(str::to_string).collect(), x, y, fixed: held, pairs, degrees, radius }
}

/// Places nodes that are absent from `fixed` on rings around `anchors`.
/// An empty anchor list uses the first canonical node as the hub, at the origin when it is not fixed.
pub(crate) fn anchored_radial(
    ids: &[&str],
    edges: &[(&str, &str, &str)],
    anchors: &[&str],
    seed: u32,
    fixed: Option<&BTreeMap<String, (f64, f64)>>,
) -> Vec<(String, f64, f64)> {
    let order = order::canonical_order(ids, edges);
    let sorted: Vec<&str> = order.node_order.iter().map(|i| ids[*i as usize]).collect();
    if sorted.is_empty() {
        return Vec::new();
    }
    let mut pos: BTreeMap<&str, (f64, f64)> = BTreeMap::new();
    if let Some(fixed) = fixed {
        for id in &sorted {
            if let Some(point) = fixed.get(*id) {
                pos.insert(*id, *point);
            }
        }
    }
    let present: BTreeSet<&str> = sorted.iter().copied().collect();
    let mut anchor_list: Vec<&str> = anchors.iter().copied().filter(|id| present.contains(id)).collect();
    if anchor_list.is_empty() {
        anchor_list.push(sorted[0]);
    }
    let tau = 2.0 * core::f64::consts::PI;
    let missing: Vec<&str> = anchor_list.iter().copied().filter(|id| !pos.contains_key(id)).collect();
    if missing.len() == 1 {
        pos.insert(missing[0], (0.0, 0.0));
    } else {
        let nf = missing.len() as f64;
        for (i, id) in missing.iter().enumerate() {
            let angle = tau * (i as f64 / nf);
            pos.insert(*id, (round4(libm::cos(angle) * 100.0), round4(libm::sin(angle) * 100.0)));
        }
    }
    let mut linked: BTreeSet<(&str, &str)> = BTreeSet::new();
    for edge_index in &order.edge_order {
        let (_, source, target) = edges[*edge_index as usize];
        linked.insert((source, target));
        linked.insert((target, source));
    }
    let connected = |a: &str, b: &str| linked.contains(&(a, b));
    let mut groups: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    let mut rest = Vec::new();
    for id in &sorted {
        if pos.contains_key(id) {
            continue;
        }
        let anchor = anchor_list.iter().copied().find(|anchor| connected(id, anchor));
        if let Some(anchor) = anchor {
            groups.entry(anchor).or_default().push(*id);
        } else {
            rest.push(*id);
        }
    }
    let turn = f64::from(seed % 360) / 360.0;
    for (anchor, members) in &groups {
        let (cx, cy) = pos[anchor];
        place_ring(&mut pos, members, cx, cy, RING, turn);
    }
    place_ring(&mut pos, &rest, 0.0, 0.0, OUTER_RING, turn);
    sorted
        .into_iter()
        .map(|id| {
            let (x, y) = pos[id];
            (id.to_string(), x, y)
        })
        .collect()
}

/// Longest-path layering. Cycles stop at the back edge. Within a layer, ids run left to right.
pub(crate) fn layered_dag(
    ids: &[&str],
    edges: &[(&str, &str, &str)],
    fixed: Option<&BTreeMap<String, (f64, f64)>>,
) -> Vec<(String, f64, f64)> {
    let order = order::canonical_order(ids, edges);
    let sorted: Vec<&str> = order.node_order.iter().map(|i| ids[*i as usize]).collect();
    let n = sorted.len();
    if n == 0 {
        return Vec::new();
    }
    let index: BTreeMap<&str, usize> = sorted.iter().enumerate().map(|(i, id)| (*id, i)).collect();
    let mut preds: Vec<Vec<usize>> = vec![Vec::new(); n];
    for edge_index in &order.edge_order {
        let (_, source, target) = edges[*edge_index as usize];
        let (Some(&u), Some(&v)) = (index.get(source), index.get(target)) else { continue };
        if u != v {
            preds[v].push(u);
        }
    }
    for list in &mut preds {
        list.sort_unstable();
        list.dedup();
    }
    let depth = longest_path_depths(&preds);
    let mut layers: BTreeMap<i32, Vec<usize>> = BTreeMap::new();
    for (i, layer) in depth.iter().enumerate() {
        layers.entry(*layer).or_default().push(i);
    }
    let mut x = vec![0.0f64; n];
    let mut y = vec![0.0f64; n];
    for (layer, members) in layers {
        for (rank, i) in members.iter().enumerate() {
            x[*i] = round4(rank as f64 * 100.0);
            y[*i] = round4(f64::from(layer) * 100.0);
        }
    }
    sorted
        .into_iter()
        .enumerate()
        .map(|(i, id)| {
            if let Some((px, py)) = fixed.and_then(|m| m.get(id)) {
                (id.to_string(), *px, *py)
            } else {
                (id.to_string(), x[i], y[i])
            }
        })
        .collect()
}

/// Each node's longest path from a root, walking predecessors in index order. A predecessor
/// still on the walk (a back edge) counts as depth 0. The walk keeps its own stack, so a long
/// chain cannot overflow the thread or WebAssembly stack.
fn longest_path_depths(preds: &[Vec<usize>]) -> Vec<i32> {
    const NEW: u8 = 0;
    const ON_WALK: u8 = 1;
    const DONE: u8 = 2;
    let n = preds.len();
    let mut state = vec![NEW; n];
    let mut depth = vec![0i32; n];
    // (node, next predecessor to visit, deepest predecessor depth + 1 so far)
    let mut stack: Vec<(usize, usize, i32)> = Vec::new();
    for root in 0..n {
        if state[root] != NEW {
            continue;
        }
        state[root] = ON_WALK;
        stack.push((root, 0, 0));
        while let Some(top) = stack.last_mut() {
            let (node, next, best) = *top;
            if let Some(&pred) = preds[node].get(next) {
                top.1 += 1;
                match state[pred] {
                    DONE => top.2 = best.max(depth[pred] + 1),
                    ON_WALK => top.2 = best.max(1),
                    _ => {
                        state[pred] = ON_WALK;
                        stack.push((pred, 0, 0));
                    }
                }
            } else {
                stack.pop();
                state[node] = DONE;
                depth[node] = best;
                if let Some(parent) = stack.last_mut() {
                    parent.2 = parent.2.max(best + 1);
                }
            }
        }
    }
    depth
}

struct Cell {
    cx: f64,
    cy: f64,
    half: f64,
    mass: f64,
    com_x: f64,
    com_y: f64,
    body: Option<usize>,
    children: Option<[usize; 4]>,
}

impl Cell {
    fn new(cx: f64, cy: f64, half: f64) -> Self {
        Self { cx, cy, half, mass: 0.0, com_x: 0.0, com_y: 0.0, body: None, children: None }
    }

    fn is_empty(&self) -> bool {
        self.mass == 0.0 && self.body.is_none() && self.children.is_none()
    }

    fn set_body(&mut self, body: usize, x: f64, y: f64) {
        self.body = Some(body);
        self.mass = 1.0;
        self.com_x = x;
        self.com_y = y;
    }

    fn add_mass(&mut self, x: f64, y: f64) {
        let next = self.mass + 1.0;
        self.com_x = (self.com_x * self.mass + x) / next;
        self.com_y = (self.com_y * self.mass + y) / next;
        self.mass = next;
    }
}

fn quadrant(cx: f64, cy: f64, x: f64, y: f64) -> usize {
    let east = x >= cx;
    let south = y >= cy;
    match (east, south) {
        (false, false) => 0,
        (true, false) => 1,
        (false, true) => 2,
        (true, true) => 3,
    }
}

fn quadrant_offset(child: usize, half: f64) -> (f64, f64) {
    match child {
        0 => (-half, -half),
        1 => (half, -half),
        2 => (-half, half),
        _ => (half, half),
    }
}

fn insert(cells: &mut Vec<Cell>, idx: usize, body: usize, pos: &[(f64, f64)]) {
    if cells[idx].is_empty() {
        cells[idx].set_body(body, pos[body].0, pos[body].1);
        return;
    }
    if cells[idx].children.is_none() {
        if cells[idx].half < 1.0e-3 {
            cells[idx].add_mass(pos[body].0, pos[body].1);
            return;
        }
        let existing = cells[idx].body.take();
        let (cx, cy, half) = (cells[idx].cx, cells[idx].cy, cells[idx].half / 2.0);
        let mut kids = [0usize; 4];
        for (child, slot) in kids.iter_mut().enumerate() {
            let (ox, oy) = quadrant_offset(child, half);
            *slot = cells.len();
            cells.push(Cell::new(cx + ox, cy + oy, half));
        }
        cells[idx].children = Some(kids);
        if let Some(existing) = existing {
            let k = quadrant(cx, cy, pos[existing].0, pos[existing].1);
            insert(cells, kids[k], existing, pos);
        }
    }
    let (cx, cy) = (cells[idx].cx, cells[idx].cy);
    cells[idx].add_mass(pos[body].0, pos[body].1);
    let child = cells[idx].children.expect("split")[quadrant(cx, cy, pos[body].0, pos[body].1)];
    insert(cells, child, body, pos);
}

fn repel(working: &Working, k: f64, theta: f64, dx_acc: &mut [f64], dy_acc: &mut [f64]) {
    let n = working.x.len();
    if n == 0 {
        return;
    }
    let mut min_x = working.x[0];
    let mut max_x = working.x[0];
    let mut min_y = working.y[0];
    let mut max_y = working.y[0];
    for i in 1..n {
        min_x = min_x.min(working.x[i]);
        max_x = max_x.max(working.x[i]);
        min_y = min_y.min(working.y[i]);
        max_y = max_y.max(working.y[i]);
    }
    let cx = (min_x + max_x) / 2.0;
    let cy = (min_y + max_y) / 2.0;
    let half = ((max_x - min_x).max(max_y - min_y) / 2.0 + 1.0).max(1.0);
    let mut cells = vec![Cell::new(cx, cy, half)];
    let pos: Vec<(f64, f64)> = (0..n).map(|i| (working.x[i], working.y[i])).collect();
    for body in 0..n {
        insert(&mut cells, 0, body, &pos);
    }
    for i in 0..n {
        walk(&cells, 0, i, (working.x[i], working.y[i]), (theta, k), (&mut dx_acc[i], &mut dy_acc[i]));
    }
}

fn walk(cells: &[Cell], idx: usize, body: usize, at: (f64, f64), scale: (f64, f64), force: (&mut f64, &mut f64)) {
    let (x, y) = at;
    let (theta, k) = scale;
    let (mass0, occupant, com_x, com_y, half, cx, cy, children) = {
        let cell = &cells[idx];
        (cell.mass, cell.body, cell.com_x, cell.com_y, cell.half, cell.cx, cell.cy, cell.children)
    };
    if mass0 <= 0.0 {
        return;
    }
    let mut mass = mass0;
    if occupant == Some(body) {
        mass -= 1.0;
    }
    let dx = x - com_x;
    let dy = y - com_y;
    let dist = length(dx, dy);
    let inside = (x - cx).abs() <= half && (y - cy).abs() <= half;
    if let Some(kids) = children {
        if inside || (half * 2.0) / dist >= theta {
            for child in kids {
                walk(cells, child, body, at, scale, (&mut *force.0, &mut *force.1));
            }
            return;
        }
    }
    if mass <= 0.0 {
        return;
    }
    let magnitude = (k * k) * mass / dist;
    *force.0 += (dx / dist) * magnitude;
    *force.1 += (dy / dist) * magnitude;
}

#[cfg(test)]
mod tests {
    use super::longest_path_depths;

    /// The recursive walk `layered_dag` used before; kept here as the reference.
    fn recursive(preds: &[Vec<usize>]) -> Vec<i32> {
        fn walk(i: usize, preds: &[Vec<usize>], state: &mut [u8], depth: &mut [i32]) -> i32 {
            match state[i] {
                2 => depth[i],
                1 => 0,
                _ => {
                    state[i] = 1;
                    let mut d = 0;
                    for &p in &preds[i] {
                        d = d.max(walk(p, preds, state, depth) + 1);
                    }
                    state[i] = 2;
                    depth[i] = d;
                    d
                }
            }
        }
        let mut state = vec![0u8; preds.len()];
        let mut depth = vec![0i32; preds.len()];
        for i in 0..preds.len() {
            walk(i, preds, &mut state, &mut depth);
        }
        depth
    }

    #[test]
    fn iterative_depths_match_the_recursive_walk_with_cycles() {
        let mut seed = 0x2545_f491_u32;
        let mut next = |bound: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed as usize % bound
        };
        for _ in 0..500 {
            let n = 1 + next(12);
            let mut preds: Vec<Vec<usize>> = vec![Vec::new(); n];
            for _ in 0..next(3 * n + 1) {
                let (u, v) = (next(n), next(n));
                if u != v {
                    preds[v].push(u);
                }
            }
            for list in &mut preds {
                list.sort_unstable();
                list.dedup();
            }
            assert_eq!(longest_path_depths(&preds), recursive(&preds), "preds {preds:?}");
        }
    }

    #[test]
    fn a_long_chain_walked_from_its_far_end_does_not_recurse() {
        // Node i's predecessor is i + 1, so the walk from node 0 is 200,000 deep.
        let n = 200_000;
        let preds: Vec<Vec<usize>> = (0..n).map(|i| if i + 1 < n { vec![i + 1] } else { Vec::new() }).collect();
        let depth = longest_path_depths(&preds);
        assert_eq!(depth[0], (n - 1) as i32);
        assert_eq!(depth[n - 1], 0);
    }
}
