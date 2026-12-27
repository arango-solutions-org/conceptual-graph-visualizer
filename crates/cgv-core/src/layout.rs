//! Scalable layouts. Pairwise `forceAtlas2`, circular, and grid stay in `order.rs` so their
//! recorded answers do not move. This module adds ForceAtlas2 with a Barnes-Hut quadtree
//! (`barnesHut`, and `linLog` for its LinLog mode with hub dissuasion), anchored radial
//! expansion, and a layered hierarchy.

use std::collections::{BTreeMap, BTreeSet};

use crate::order::{self, Algorithm};

/// Ticks in a cold run. ForceAtlas2 sets its own speed and starts slowly, so it needs more
/// ticks than a cooling layout: below about 100, graphs of a few hundred nodes have not pulled
/// together yet, and past that the shape improves little.
pub(crate) const FORCE_ITERATIONS: u32 = 100;
pub(crate) const THETA: f64 = 1.2;
/// A warm run, for a layout that is already on screen: a tenth of the cold starting
/// temperature, cooling to zero over this many ticks.
pub(crate) const WARM_TICKS: u32 = 10;
pub(crate) const WARM_HEAT: f64 = 0.1;
/// ForceAtlas2 settings, as Gephi ships them for graphs under 100 nodes: repulsion `kr`,
/// gravity toward the origin, and how much swinging the adaptive speed tolerates.
const SCALING_RATIO: f64 = 2.0;
const GRAVITY: f64 = 1.0;
const JITTER_TOLERANCE: f64 = 1.0;
/// Canvas units per ForceAtlas2 unit. ForceAtlas2 settles an edge between two leaves at about
/// three of its own units; this brings that near the ring spacing radial expansion uses. A power
/// of two, so converting to and from ForceAtlas2 units is exact.
const UNIT: f64 = 32.0;
/// Separation passes on the last tick of a run, at most. Crowded nodes push each other into
/// their neighbours, so one pass is not enough.
const LAST_SEPARATIONS: u32 = 200;
const RING: f64 = 64.0;
const OUTER_RING: f64 = 128.0;

#[derive(Clone, Copy)]
pub(crate) struct ForceOptions {
    pub lin_log: bool,
    pub dissuade_hubs: bool,
    /// ForceAtlas2's strong gravity: the pull toward the origin grows with distance, so nodes
    /// with no edges stay near the rest instead of drifting far out.
    pub strong_gravity: bool,
    pub theta: f64,
    pub iterations: u32,
}

impl ForceOptions {
    pub(crate) fn barnes_hut() -> Self {
        Self { lin_log: false, dissuade_hubs: false, strong_gravity: false, theta: THETA, iterations: FORCE_ITERATIONS }
    }

    pub(crate) fn lin_log() -> Self {
        Self { lin_log: true, dissuade_hubs: true, strong_gravity: false, theta: THETA, iterations: FORCE_ITERATIONS }
    }

    pub(crate) fn for_algorithm(algorithm: Algorithm) -> Self {
        if algorithm == Algorithm::LinLog {
            Self::lin_log()
        } else {
            Self::barnes_hut()
        }
    }
}

/// How long a simulation runs and how far a node may move in one tick. The limit at tick `t`
/// is `radius / 4 * heat * (1 - t / span)`; at `t >= span` nothing moves. On a cold run the
/// limit hardly binds, since ForceAtlas2's own speed is lower; on a warm run it keeps the
/// layout from jumping.
#[derive(Clone, Copy)]
pub(crate) struct Schedule {
    pub span: u32,
    pub heat: f64,
}

impl Schedule {
    /// The full run that a fresh layout gets.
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
    /// How much room each node needs, as a radius in canvas units. Empty lets nodes overlap.
    pub room: Vec<f64>,
    /// Which nodes stay put even when they overlap at the end of a run. The other `fixed` ones
    /// are only held while newcomers are placed. Empty means every fixed node stays put.
    pub pinned: Vec<bool>,
    pub radius: f64,
    /// Each node's force on the previous tick, in ForceAtlas2 units. Swinging is measured
    /// against it.
    pub prev_fx: Vec<f64>,
    pub prev_fy: Vec<f64>,
    /// ForceAtlas2's global speed and how far it trusts the speed to rise.
    pub speed: f64,
    pub efficiency: f64,
}

impl Working {
    /// Starts the adaptive speed over, as a new ForceAtlas2 run does.
    pub(crate) fn restart_speed(&mut self) {
        let n = self.x.len();
        self.prev_fx = vec![0.0; n];
        self.prev_fy = vec![0.0; n];
        self.speed = 1.0;
        self.efficiency = 1.0;
    }
}

pub(crate) struct Mulberry32(pub(crate) u32);

impl Mulberry32 {
    pub(crate) fn next(&mut self) -> f64 {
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

pub(crate) fn round4(v: f64) -> f64 {
    (v * 10_000.0 + 0.5).floor() / 10_000.0 + 0.0
}

fn length(dx: f64, dy: f64) -> f64 {
    (dx * dx + dy * dy).sqrt().max(0.01)
}

fn length_or_zero(dx: f64, dy: f64) -> f64 {
    (dx * dx + dy * dy).sqrt()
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

/// Advances a ForceAtlas2 simulation by up to `ticks` iterations, starting at `from_tick`
/// (0-based) of `schedule`.
///
/// The forces and the adaptive speed follow ForceAtlas2 (Jacomy et al., 2014) as Gephi
/// implements it:
/// - Each node has mass `degree + 1`.
/// - Repulsion is `kr * m1 * m2 / d`, approximated with a Barnes-Hut quadtree.
/// - Gravity is `g * m` toward the origin, or `g * m * d` with strong gravity.
/// - Attraction along an edge is `d`, or `log(1 + d)` in LinLog mode. With hub dissuasion,
///   both ends of an edge are pulled by the source's share, divided by the source's mass.
/// - Each tick, the global speed rises or falls with how much the nodes swing. A node that
///   swings moves less.
///
/// The arena needs a run that ends, so the schedule adds one thing ForceAtlas2 does not have:
/// a node never moves further in one tick than `radius / 4 * heat`, and that limit cools to
/// zero at the end of the schedule. Ticks past the end would move nothing, so they are not run.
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
    let mass: Vec<f64> = working.degrees.iter().map(|d| f64::from(*d) + 1.0).collect();
    // Hub dissuasion keeps the total attraction the same by scaling it by the mean mass.
    let compensation = if options.dissuade_hubs { mass.iter().sum::<f64>() / n as f64 } else { 1.0 };
    let mut x: Vec<f64> = working.x.iter().map(|v| v / UNIT).collect();
    let mut y: Vec<f64> = working.y.iter().map(|v| v / UNIT).collect();
    let mut fx = vec![0.0f64; n];
    let mut fy = vec![0.0f64; n];
    for step in 0..ticks {
        let tick = from_tick.saturating_add(step);
        if tick >= schedule.span {
            break;
        }
        let limit = (working.radius * 0.25) * schedule.heat_at(tick) / UNIT;
        fx.fill(0.0);
        fy.fill(0.0);
        repel(&x, &y, &mass, options.theta, &mut fx, &mut fy);
        for i in 0..n {
            let pull = if options.strong_gravity { GRAVITY * mass[i] } else { GRAVITY * mass[i] / length(x[i], y[i]) };
            fx[i] -= x[i] * pull;
            fy[i] -= y[i] * pull;
        }
        for &(u, v) in &working.pairs {
            let dx = x[u] - x[v];
            let dy = y[u] - y[v];
            let mut factor = if options.lin_log {
                let d = length(dx, dy);
                libm::log(1.0 + d) / d
            } else {
                1.0
            };
            factor *= compensation;
            if options.dissuade_hubs {
                factor /= mass[u];
            }
            fx[u] -= dx * factor;
            fy[u] -= dy * factor;
            fx[v] += dx * factor;
            fy[v] += dy * factor;
        }
        adjust_speed(working, &mass, &fx, &fy);
        if limit > 0.0 {
            for i in 0..n {
                if working.fixed[i] {
                    continue;
                }
                let swing = mass[i] * length_or_zero(working.prev_fx[i] - fx[i], working.prev_fy[i] - fy[i]);
                let factor = working.speed / (1.0 + (working.speed * swing).sqrt());
                let mut mx = fx[i] * factor;
                let mut my = fy[i] * factor;
                let moved = length_or_zero(mx, my);
                if moved > limit {
                    mx *= limit / moved;
                    my *= limit / moved;
                }
                x[i] += mx;
                y[i] += my;
            }
        }
        if !working.room.is_empty() {
            // One pass a tick spreads nodes as the layout forms. The last tick finishes the job.
            let last = tick + 1 >= schedule.span;
            let passes = if last { LAST_SEPARATIONS } else { 1 };
            let mut part = |fixed: &[bool]| (0..passes).all(|_| separate(&mut x, &mut y, &working.room, fixed));
            part(&working.fixed);
            // Held nodes can overlap too: one of them may have grown, or newcomers may have found
            // no room between them. Those that still do give way, and the others stay.
            if last && working.pinned.len() == n {
                part(&working.pinned);
            }
        }
        working.prev_fx.copy_from_slice(&fx);
        working.prev_fy.copy_from_slice(&fy);
    }
    for i in 0..n {
        if !working.fixed[i] {
            working.x[i] = x[i] * UNIT;
            working.y[i] = y[i] * UNIT;
        } else if x[i] != working.x[i] / UNIT || y[i] != working.y[i] / UNIT {
            // A held node that gave way. Published as it is, so rounded here.
            working.x[i] = round4(x[i] * UNIT);
            working.y[i] = round4(y[i] * UNIT);
        }
    }
}

/// Moves nodes that overlap apart until they touch, and says whether any did. `x` and `y` are
/// in ForceAtlas2 units and `room` in canvas units. A fixed node stays put and the other one
/// makes all the way. Pairs are visited in index order, so the result is always the same.
///
/// Gephi prevents overlap by changing the forces instead. That needs a long run to come out
/// clean, and a run here ends after a set number of ticks.
fn separate(x: &mut [f64], y: &mut [f64], room: &[f64], fixed: &[bool]) -> bool {
    let widest = room.iter().fold(0.0f64, |a, b| a.max(*b)) / UNIT;
    if widest <= 0.0 {
        return false;
    }
    // Two nodes that overlap are in the same or neighbouring cells of a grid this coarse.
    let cell = 2.0 * widest;
    let at = |x: f64, y: f64| ((x / cell).floor() as i64, (y / cell).floor() as i64);
    let mut grid: BTreeMap<(i64, i64), Vec<usize>> = BTreeMap::new();
    for i in 0..x.len() {
        grid.entry(at(x[i], y[i])).or_default().push(i);
    }
    let mut moved = false;
    for i in 0..x.len() {
        let (cx, cy) = at(x[i], y[i]);
        for gx in cx - 1..=cx + 1 {
            for gy in cy - 1..=cy + 1 {
                for &j in grid.get(&(gx, gy)).map_or(&[][..], Vec::as_slice) {
                    if j <= i || (fixed[i] && fixed[j]) {
                        continue;
                    }
                    let need = (room[i] + room[j]) / UNIT;
                    let (dx, dy) = (x[j] - x[i], y[j] - y[i]);
                    let d = length_or_zero(dx, dy);
                    // A gap this small is rounding, and chasing it would never end.
                    if d >= need - 1e-6 {
                        continue;
                    }
                    // Two nodes in the same place part along the x axis.
                    let (ux, uy) = if d > 1e-9 { (dx / d, dy / d) } else { (1.0, 0.0) };
                    let push = need - d;
                    let (a, b) = match (fixed[i], fixed[j]) {
                        (true, _) => (0.0, push),
                        (_, true) => (push, 0.0),
                        _ => (push / 2.0, push / 2.0),
                    };
                    x[i] -= ux * a;
                    y[i] -= uy * a;
                    x[j] += ux * b;
                    y[j] += uy * b;
                    moved = true;
                }
            }
        }
    }
    moved
}

/// Moves every free node a little, so that none are exactly in line.
pub(crate) fn nudge(working: &mut Working, seed: u32) {
    const REACH: f64 = 10.0;
    let mut rand = Mulberry32(seed);
    for i in 0..working.x.len() {
        let (dx, dy) = (rand.next() - 0.5, rand.next() - 0.5);
        if !working.fixed[i] {
            working.x[i] += dx * 2.0 * REACH;
            working.y[i] += dy * 2.0 * REACH;
        }
    }
}

/// `separate`, in canvas units, until no node overlaps another or it has tried enough.
pub(crate) fn spread(x: &mut [f64], y: &mut [f64], room: &[f64], fixed: &[bool]) {
    let scale = |values: &mut [f64], by: f64| values.iter_mut().for_each(|v| *v *= by);
    // UNIT is a power of two, so scaling there and back changes nothing.
    scale(x, 1.0 / UNIT);
    scale(y, 1.0 / UNIT);
    for _ in 0..LAST_SEPARATIONS {
        if !separate(x, y, room, fixed) {
            break;
        }
    }
    scale(x, UNIT);
    scale(y, UNIT);
}

/// ForceAtlas2's global speed: raise it while the nodes move together (traction), lower it when
/// they oscillate (swinging). Fixed nodes do not count.
fn adjust_speed(working: &mut Working, mass: &[f64], fx: &[f64], fy: &[f64]) {
    let n = fx.len();
    let mut swinging = 0.0;
    let mut traction = 0.0;
    for i in 0..n {
        if working.fixed[i] {
            continue;
        }
        let (px, py) = (working.prev_fx[i], working.prev_fy[i]);
        swinging += mass[i] * length_or_zero(px - fx[i], py - fy[i]);
        traction += 0.5 * mass[i] * length_or_zero(px + fx[i], py + fy[i]);
    }
    if swinging <= 0.0 || traction <= 0.0 {
        return;
    }
    let nf = n as f64;
    let estimated = 0.05 * nf.sqrt();
    let jitter_floor = estimated.sqrt();
    let mut jitter = JITTER_TOLERANCE * jitter_floor.max((estimated * traction / (nf * nf)).min(10.0));
    if swinging / traction > 2.0 {
        if working.efficiency > 0.05 {
            working.efficiency *= 0.5;
        }
        jitter = jitter.max(JITTER_TOLERANCE);
    }
    let target = jitter * working.efficiency * traction / swinging;
    if swinging > jitter * traction {
        if working.efficiency > 0.05 {
            working.efficiency *= 0.7;
        }
    } else if working.speed < 1000.0 {
        working.efficiency *= 1.3;
    }
    working.speed += (target - working.speed).min(0.5 * working.speed);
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
            room: Vec::new(),
            pinned: Vec::new(),
            radius,
            prev_fx: vec![0.0],
            prev_fy: vec![0.0],
            speed: 1.0,
            efficiency: 1.0,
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
    Working {
        ids: sorted.into_iter().map(str::to_string).collect(),
        x,
        y,
        fixed: held,
        pairs,
        degrees,
        room: Vec::new(),
        pinned: Vec::new(),
        radius,
        prev_fx: vec![0.0; n],
        prev_fy: vec![0.0; n],
        speed: 1.0,
        efficiency: 1.0,
    }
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
pub(crate) fn longest_path_depths(preds: &[Vec<usize>]) -> Vec<i32> {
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

    fn set_body(&mut self, body: usize, x: f64, y: f64, mass: f64) {
        self.body = Some(body);
        self.mass = mass;
        self.com_x = x;
        self.com_y = y;
    }

    fn add_mass(&mut self, x: f64, y: f64, mass: f64) {
        let next = self.mass + mass;
        self.com_x = (self.com_x * self.mass + x * mass) / next;
        self.com_y = (self.com_y * self.mass + y * mass) / next;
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

/// A body: its position and mass.
type Body = (f64, f64, f64);

/// How often a cell may be split. Halving the widest square that callers can ask for this many
/// times leaves less than a hundredth of a unit, so only bodies at one spot are ever this deep.
const DEEPEST: usize = 48;

fn insert(cells: &mut Vec<Cell>, idx: usize, depth: usize, body: usize, bodies: &[Body]) {
    let (bx, by, bm) = bodies[body];
    if cells[idx].is_empty() {
        cells[idx].set_body(body, bx, by, bm);
        return;
    }
    if cells[idx].children.is_none() {
        if cells[idx].half < 1.0e-3 || depth >= DEEPEST {
            cells[idx].add_mass(bx, by, bm);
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
            let k = quadrant(cx, cy, bodies[existing].0, bodies[existing].1);
            insert(cells, kids[k], depth + 1, existing, bodies);
        }
    }
    let (cx, cy) = (cells[idx].cx, cells[idx].cy);
    cells[idx].add_mass(bx, by, bm);
    let child = cells[idx].children.expect("split")[quadrant(cx, cy, bx, by)];
    insert(cells, child, depth + 1, body, bodies);
}

/// Adds ForceAtlas2 repulsion, `kr * m1 * m2 / d`, to `fx` and `fy`. A cell that is small and
/// far enough away (`width / d < theta`) acts as one body at its centre of mass.
fn repel(x: &[f64], y: &[f64], mass: &[f64], theta: f64, fx: &mut [f64], fy: &mut [f64]) {
    let n = x.len();
    if n == 0 {
        return;
    }
    let mut min_x = x[0];
    let mut max_x = x[0];
    let mut min_y = y[0];
    let mut max_y = y[0];
    for i in 1..n {
        min_x = min_x.min(x[i]);
        max_x = max_x.max(x[i]);
        min_y = min_y.min(y[i]);
        max_y = max_y.max(y[i]);
    }
    let cx = (min_x + max_x) / 2.0;
    let cy = (min_y + max_y) / 2.0;
    let half = ((max_x - min_x).max(max_y - min_y) / 2.0 + 1.0).max(1.0);
    let mut cells = vec![Cell::new(cx, cy, half)];
    let bodies: Vec<Body> = (0..n).map(|i| (x[i], y[i], mass[i])).collect();
    for body in 0..n {
        insert(&mut cells, 0, 0, body, &bodies);
    }
    for i in 0..n {
        walk(&cells, 0, i, bodies[i], theta, (&mut fx[i], &mut fy[i]));
    }
}

fn walk(cells: &[Cell], idx: usize, body: usize, at: Body, theta: f64, force: (&mut f64, &mut f64)) {
    let (x, y, own) = at;
    let cell = &cells[idx];
    if cell.mass <= 0.0 {
        return;
    }
    let mut mass = cell.mass;
    if cell.body == Some(body) {
        mass -= own;
    }
    let dx = x - cell.com_x;
    let dy = y - cell.com_y;
    let dist = length(dx, dy);
    let inside = (x - cell.cx).abs() <= cell.half && (y - cell.cy).abs() <= cell.half;
    if let Some(kids) = cell.children {
        if inside || (cell.half * 2.0) / dist >= theta {
            for child in kids {
                walk(cells, child, body, at, theta, (&mut *force.0, &mut *force.1));
            }
            return;
        }
    }
    if mass <= 0.0 {
        return;
    }
    // The force is `kr * m1 * m2 / d` along the unit vector `(dx, dy) / d`.
    let factor = SCALING_RATIO * own * mass / (dist * dist);
    *force.0 += dx * factor;
    *force.1 += dy * factor;
}

#[cfg(test)]
mod tests {
    use super::{force_ticks, longest_path_depths, repel, working_layout, ForceOptions, Schedule, SCALING_RATIO, UNIT};

    #[test]
    fn bodies_at_one_spot_or_beyond_any_number_end_the_splitting() {
        for x in [[1.0e12, 1.0e12, -1.0e12], [1.7e308, 1.7e308, -1.7e308], [f64::INFINITY, f64::INFINITY, 0.0]] {
            let n = x.len();
            let (mut fx, mut fy) = (vec![0.0; n], vec![0.0; n]);
            repel(&x, &vec![0.0; n], &vec![1.0; n], 1.2, &mut fx, &mut fy);
        }
    }

    /// Two linked leaves, run long enough to come to rest. Returns their distance in
    /// ForceAtlas2 units.
    fn pair_distance(options: ForceOptions) -> f64 {
        let mut working = working_layout(&["a", "b"], &[("e", "a", "b")], 42, None);
        force_ticks(&mut working, 0, 2_000, &options, Schedule::cold(2_000));
        let dx = working.x[0] - working.x[1];
        let dy = working.y[0] - working.y[1];
        (dx * dx + dy * dy).sqrt() / UNIT
    }

    #[test]
    fn two_leaves_settle_where_forceatlas2_forces_balance() {
        // Each leaf has mass 2 and sits d / 2 from the origin. Outward: repulsion
        // 2 * 2 * 2 / d. Inward: attraction d and gravity 2. They balance at d = 2.
        let linear = pair_distance(ForceOptions::barnes_hut());
        assert!((linear - 2.0).abs() < 1e-3, "{linear}");
        // LinLog attraction is log(1 + d): 8 / d = log(1 + d) + 2.
        let lin_log = pair_distance(ForceOptions::lin_log());
        let balance = 8.0 / lin_log - libm::log(1.0 + lin_log) - 2.0;
        assert!(balance.abs() < 1e-3, "{lin_log}: {balance}");
    }

    #[test]
    fn strong_gravity_keeps_a_node_with_no_edges_near_the_rest() {
        // A 6 by 5 grid and one node with no edges. With ordinary gravity the grid's repulsion
        // pushes the loner far out; strong gravity pulls harder the further it goes.
        let ids: Vec<String> = (0..31).map(|i| format!("n{i:02}")).collect();
        let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
        let mut pairs = Vec::new();
        for i in 0..30 {
            if i % 6 != 5 {
                pairs.push((i, i + 1));
            }
            if i + 6 < 30 {
                pairs.push((i, i + 6));
            }
        }
        let names: Vec<String> = (0..pairs.len()).map(|k| format!("e{k:02}")).collect();
        let edges: Vec<(&str, &str, &str)> =
            pairs.iter().enumerate().map(|(k, (u, v))| (names[k].as_str(), refs[*u], refs[*v])).collect();
        let reach = |strong_gravity: bool| {
            let options = ForceOptions { strong_gravity, ..ForceOptions::barnes_hut() };
            let mut working = working_layout(&refs, &edges, 42, None);
            force_ticks(&mut working, 0, 1_000, &options, Schedule::cold(1_000));
            let n = working.ids.len();
            let (cx, cy) = (working.x.iter().sum::<f64>() / n as f64, working.y.iter().sum::<f64>() / n as f64);
            let away = |i: usize| ((working.x[i] - cx).powi(2) + (working.y[i] - cy).powi(2)).sqrt();
            let loner = working.ids.iter().position(|id| id == "n30").unwrap();
            let ring = (0..n).filter(|i| *i != loner).map(away).fold(0.0, f64::max);
            away(loner) / ring
        };
        let plain = reach(false);
        let strong = reach(true);
        assert!(plain > 3.0, "{plain}");
        assert!(strong < 2.0, "{strong}");
    }

    /// A hub with `leaves` neighbours, each node needing `room` canvas units around it.
    fn crowded_star(leaves: usize, room: f64) -> super::Working {
        let ids: Vec<String> = (0..=leaves).map(|i| format!("n{i:03}")).collect();
        let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
        let names: Vec<String> = (1..=leaves).map(|i| format!("e{i:03}")).collect();
        let edges: Vec<(&str, &str, &str)> = (1..=leaves).map(|i| (names[i - 1].as_str(), refs[0], refs[i])).collect();
        let mut working = working_layout(&refs, &edges, 42, None);
        if room > 0.0 {
            working.room = vec![room; leaves + 1];
        }
        working
    }

    fn overlaps(working: &super::Working, room: f64) -> usize {
        let n = working.ids.len();
        let near = |i: usize, j: usize| {
            let (dx, dy) = (working.x[i] - working.x[j], working.y[i] - working.y[j]);
            (dx * dx + dy * dy).sqrt() < 2.0 * room - 0.01
        };
        (0..n).map(|i| (i + 1..n).filter(|j| near(i, *j)).count()).sum()
    }

    #[test]
    fn nodes_with_room_end_a_run_without_overlapping() {
        let options = ForceOptions { strong_gravity: true, ..ForceOptions::barnes_hut() };
        let run = |room: f64| {
            let mut working = crowded_star(120, room);
            force_ticks(&mut working, 0, 100, &options, Schedule::cold(100));
            overlaps(&working, 60.0)
        };
        assert!(run(0.0) > 0, "the plain layout should overlap, or this shows nothing");
        assert_eq!(run(60.0), 0);
    }

    #[test]
    fn separating_moves_a_fixed_node_not_at_all_and_parts_nodes_in_one_place() {
        let mut working = crowded_star(2, 20.0);
        working.x = vec![7.0; 3];
        working.y = vec![3.0; 3];
        working.fixed[1] = true;
        force_ticks(&mut working, 0, 10, &ForceOptions::barnes_hut(), Schedule::warm());
        assert_eq!((working.x[1], working.y[1]), (7.0, 3.0));
        assert_eq!(overlaps(&working, 20.0), 0);
    }

    #[test]
    fn barnes_hut_repulsion_with_a_tiny_theta_is_the_pairwise_sum() {
        let mut seed = 0x1234_5678_u32;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            f64::from(seed % 10_000) / 100.0
        };
        let n = 60;
        let x: Vec<f64> = (0..n).map(|_| next()).collect();
        let y: Vec<f64> = (0..n).map(|_| next()).collect();
        let mass: Vec<f64> = (0..n).map(|_| 1.0 + (next() as u32 % 5) as f64).collect();
        let mut fx = vec![0.0; n];
        let mut fy = vec![0.0; n];
        repel(&x, &y, &mass, 1e-9, &mut fx, &mut fy);
        for i in 0..n {
            let (mut ex, mut ey) = (0.0, 0.0);
            for j in 0..n {
                if i == j {
                    continue;
                }
                let (dx, dy) = (x[i] - x[j], y[i] - y[j]);
                let d2 = dx * dx + dy * dy;
                ex += dx * SCALING_RATIO * mass[i] * mass[j] / d2;
                ey += dy * SCALING_RATIO * mass[i] * mass[j] / d2;
            }
            assert!((fx[i] - ex).abs() < 1e-9 * ex.abs().max(1.0), "{i}: {} vs {ex}", fx[i]);
            assert!((fy[i] - ey).abs() < 1e-9 * ey.abs().max(1.0), "{i}: {} vs {ey}", fy[i]);
        }
    }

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
