//! Arrangements of a whole graph in one step: radial, circular, grid, layered, and random.
//!
//! `order::layout` has layouts by some of the same names. Those place a graph for a first
//! drawing at a fixed spacing, and their recorded answers stay as they are. These are for
//! rearranging a graph on screen: they leave each node the room it needs, set the parts of a
//! graph that are not connected side by side, and hold pinned nodes where they are.
//!
//! The y axis points up, as the canvas draws it. Results depend only on ids, edges, room, pins,
//! and the seed, and go through `libm`, so every build gives the same bits.

use std::collections::BTreeMap;

use crate::layout::{longest_path_depths, round4, spread, Mulberry32};
use crate::order;

const TAU: f64 = 2.0 * core::f64::consts::PI;
/// Free space between one ring or layer and the next, for the edges to show in.
const LANE: f64 = 40.0;
/// Free space between parts of the graph that are not connected.
const PART_GAP: f64 = 40.0;
/// A ring of up to this many nodes, evenly spread, stays one ring. Others are staggered.
const ONE_RING: usize = 60;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Arrangement {
    /// Rings around the node with the most neighbours, by distance from it.
    Radial,
    /// One circle, in the order of the ids.
    Circular,
    /// Rows and columns, in the order of the ids.
    Grid,
    /// Rows by longest path, sources at the top.
    Layered,
    /// Scattered over a square.
    Random,
}

impl Arrangement {
    pub(crate) fn parse(name: &str) -> Result<Self, String> {
        match name {
            "radial" => Ok(Self::Radial),
            "circular" => Ok(Self::Circular),
            "grid" => Ok(Self::Grid),
            "layeredDag" => Ok(Self::Layered),
            "random" => Ok(Self::Random),
            other => Err(format!("unknown arrangement \"{other}\"; use radial, circular, grid, layeredDag, or random")),
        }
    }
}

type Points = Vec<(f64, f64)>;

/// A node to arrange: its id, the radius of the room it needs, and where it is pinned, if it is.
pub(crate) struct Item<'a> {
    pub id: &'a str,
    pub room: f64,
    pub pin: Option<(f64, f64)>,
}

/// Positions in the order of the ids. A pinned node keeps its place, and its slot in the
/// arrangement stays empty, so that pinning one node does not move the others.
pub(crate) fn arrange(
    items: &[Item],
    edges: &[(&str, &str, &str)],
    how: Arrangement,
    seed: u32,
) -> Vec<(String, f64, f64)> {
    let ids: Vec<&str> = items.iter().map(|item| item.id).collect();
    let order = order::canonical_order(&ids, edges);
    let sorted: Vec<&Item> = order.node_order.iter().map(|i| &items[*i as usize]).collect();
    let room: Vec<f64> = sorted.iter().map(|item| item.room).collect();
    let index: BTreeMap<&str, usize> = sorted.iter().enumerate().map(|(i, item)| (item.id, i)).collect();
    let mut links: Vec<(usize, usize)> = order
        .edge_order
        .iter()
        .map(|i| {
            let (_, source, target) = edges[*i as usize];
            (index[source], index[target])
        })
        .filter(|(u, v)| u != v)
        .collect();
    links.sort_unstable();
    links.dedup();

    let at = match how {
        Arrangement::Radial => in_parts(&room, &links, |part, near| radial(part, near, &room)),
        Arrangement::Layered => {
            let mut above = vec![Vec::new(); room.len()];
            for &(u, v) in &links {
                above[v].push(u);
            }
            let depth = longest_path_depths(&above);
            in_parts(&room, &links, |part, near| layered(part, near, &depth, &room))
        }
        Arrangement::Circular => circular(&room),
        Arrangement::Grid => grid(&room),
        Arrangement::Random => random(&room, seed),
    };
    let (mut x, mut y): (Vec<f64>, Vec<f64>) = at.into_iter().unzip();
    let pinned: Vec<bool> = sorted.iter().map(|item| item.pin.is_some()).collect();
    let mut vacant = Vec::new();
    for (i, item) in sorted.iter().enumerate() {
        if let Some((px, py)) = item.pin {
            vacant.push((x[i], y[i]));
            (x[i], y[i]) = (px, py);
        }
    }
    // Only a random scatter has nodes to push apart. In the others nodes may touch, and pushing
    // one off a pin would push on through the rest.
    if how == Arrangement::Random {
        spread(&mut x, &mut y, &room, &pinned);
    }
    make_way(&mut x, &mut y, &room, &pinned, &vacant);
    sorted
        .iter()
        .enumerate()
        .map(|(i, item)| match item.pin {
            Some((px, py)) => (item.id.to_string(), px, py),
            None => (item.id.to_string(), round4(x[i]), round4(y[i])),
        })
        .collect()
}

/// Moves each free node that overlaps another, because a pin was put on it, to the nearest open
/// spot: one of the `vacant` slots of the pinned nodes, or the first found in widening circles.
/// No other node moves.
fn make_way(x: &mut [f64], y: &mut [f64], room: &[f64], pinned: &[bool], vacant: &[(f64, f64)]) {
    /// Less than this is rounding.
    const SLACK: f64 = 0.001;
    const FURTHEST: usize = 1000;
    let widest = room.iter().copied().fold(0.0, f64::max);
    // Two nodes that overlap are in the same or neighbouring cells.
    let cell = |x: f64, y: f64| ((x / (2.0 * widest)).floor() as i64, (y / (2.0 * widest)).floor() as i64);
    let mut cells: BTreeMap<(i64, i64), Vec<usize>> = BTreeMap::new();
    for i in 0..x.len() {
        cells.entry(cell(x[i], y[i])).or_default().push(i);
    }
    for i in (0..x.len()).filter(|&i| !pinned[i]) {
        let open = |px: f64, py: f64| {
            let (cx, cy) = cell(px, py);
            (cx - 1..=cx + 1).all(|gx| {
                (cy - 1..=cy + 1).all(|gy| {
                    cells.get(&(gx, gy)).into_iter().flatten().all(|&j| {
                        let (dx, dy) = (x[j] - px, y[j] - py);
                        j == i || (dx * dx + dy * dy).sqrt() >= room[i] + room[j] - SLACK
                    })
                })
            })
        };
        if open(x[i], y[i]) {
            continue;
        }
        let away = |at: &(f64, f64)| ((at.0 - x[i]).powi(2) + (at.1 - y[i]).powi(2)).sqrt();
        let slot = vacant.iter().copied().filter(|at| open(at.0, at.1)).min_by(|a, b| away(a).total_cmp(&away(b)));
        let step = room[i] / 2.0;
        let rings = slot.map_or(FURTHEST, |at| ((away(&at) / step) as usize).min(FURTHEST));
        let spot = (1..=rings)
            .find_map(|ring| {
                (0..8 * ring).find_map(|turn| {
                    let (dx, dy) = clock(TAU * turn as f64 / (8 * ring) as f64, step * ring as f64);
                    let at = (x[i] + dx, y[i] + dy);
                    open(at.0, at.1).then_some(at)
                })
            })
            .or(slot);
        if let Some(spot) = spot {
            let from = cell(x[i], y[i]);
            cells.entry(from).or_default().retain(|&j| j != i);
            cells.entry(cell(spot.0, spot.1)).or_default().push(i);
            (x[i], y[i]) = spot;
        }
    }
}

/// Arranges each connected part by itself, then packs the parts in rows, tallest first.
fn in_parts(room: &[f64], links: &[(usize, usize)], place: impl Fn(&[usize], &[Vec<usize>]) -> Points) -> Points {
    let n = room.len();
    let mut near = vec![Vec::new(); n];
    for &(u, v) in links {
        near[u].push(v);
        near[v].push(u);
    }
    for list in &mut near {
        list.sort_unstable();
        list.dedup();
    }
    struct Part {
        members: Vec<usize>,
        at: Points,
        left: f64,
        top: f64,
        width: f64,
        height: f64,
    }
    let mut seen = vec![false; n];
    let mut parts: Vec<Part> = Vec::new();
    for start in 0..n {
        if seen[start] {
            continue;
        }
        seen[start] = true;
        let mut members = vec![start];
        let mut next = 0;
        while next < members.len() {
            for &other in &near[members[next]] {
                if !seen[other] {
                    seen[other] = true;
                    members.push(other);
                }
            }
            next += 1;
        }
        members.sort_unstable();
        let at = place(&members, &near);
        let edge = |of: &dyn Fn(f64, f64, f64) -> f64| {
            members.iter().zip(&at).map(|(&i, &(x, y))| of(x, y, room[i])).fold(f64::NEG_INFINITY, f64::max)
        };
        let (right, left) = (edge(&|x, _, r| x + r), -edge(&|x, _, r| r - x));
        let (top, bottom) = (edge(&|_, y, r| y + r), -edge(&|_, y, r| r - y));
        parts.push(Part { members, at, left, top, width: right - left, height: top - bottom });
    }
    // Parts were found in id order, and the sort is stable, so ties stay in it.
    parts.sort_by(|a, b| b.height.total_cmp(&a.height).then(b.width.total_cmp(&a.width)));
    let area: f64 = parts.iter().map(|part| (part.width + PART_GAP) * (part.height + PART_GAP)).sum();
    let widest = parts.iter().map(|part| part.width).fold(0.0, f64::max);
    let line = widest.max(1.3 * area.sqrt());
    let mut out = vec![(0.0, 0.0); n];
    let (mut x, mut y, mut tall, mut full) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
    for part in &parts {
        if x > 0.0 && x + part.width > line {
            (x, y, tall) = (0.0, y - tall - PART_GAP, 0.0);
        }
        for (&i, &(px, py)) in part.members.iter().zip(&part.at) {
            out[i] = (x + px - part.left, y + py - part.top);
        }
        full = full.max(x + part.width);
        x += part.width + PART_GAP;
        tall = tall.max(part.height);
    }
    let (cx, cy) = (full / 2.0, (y - tall) / 2.0);
    for at in &mut out {
        *at = (at.0 - cx, at.1 - cy);
    }
    out
}

/// A tree of shortest paths from the hub. Every node gets a slice of the circle inside its
/// parent's, by the angle that it or the nodes beyond it need.
fn radial(part: &[usize], near: &[Vec<usize>], room: &[f64]) -> Points {
    // The first of those with the most neighbours.
    let hub = part.iter().copied().rev().max_by_key(|&i| near[i].len()).expect("a part has a node");
    let slot: BTreeMap<usize, usize> = part.iter().enumerate().map(|(slot, &i)| (i, slot)).collect();
    let n = part.len();
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut parent = vec![usize::MAX; n];
    // Rings from the hub out. Each ring keeps the order of its parents, which is the order round
    // the circle.
    let mut rings = vec![vec![slot[&hub]]];
    let mut seen = vec![false; n];
    seen[slot[&hub]] = true;
    loop {
        let mut ring = Vec::new();
        for &from in rings.last().expect("the hub's ring") {
            for other in &near[part[from]] {
                let to = slot[other];
                if !seen[to] {
                    seen[to] = true;
                    parent[to] = from;
                    children[from].push(to);
                    ring.push(to);
                }
            }
        }
        if ring.is_empty() {
            break;
        }
        rings.push(ring);
    }
    let size = |s: usize| room[part[s]];
    // The angle a node needs depends on how far out its ring is, so first guess the rings as if
    // each could share the whole circle out evenly. The same node takes less of a wider ring.
    let mut angle_of = vec![0.0f64; n];
    let mut edge = size(slot[&hub]);
    for ring in rings.iter().skip(1) {
        let largest = ring.iter().map(|&s| size(s)).fold(0.0, f64::max);
        let round: f64 = ring.iter().map(|&s| 2.0 * size(s)).sum();
        // The number of staggered rings that reaches least far.
        let tracks = if ring.len() > ONE_RING { (ring.len() as f64 / TAU).sqrt().round().max(1.0) } else { 1.0 };
        let radius = (edge + LANE + largest).max(round / TAU / tracks);
        for &s in ring {
            angle_of[s] = 2.0 * size(s) / (radius * tracks);
        }
        edge = radius + 2.0 * largest * (tracks - 1.0) + largest;
    }
    let mut beyond = vec![0.0f64; n];
    for ring in rings.iter().skip(1).rev() {
        for &s in ring {
            angle_of[s] = angle_of[s].max(beyond[s]);
            beyond[parent[s]] += angle_of[s];
        }
    }
    let mut slice = vec![(0.0f64, TAU); n];
    let mut at = vec![(0.0, 0.0); n];
    let mut edge = size(slot[&hub]);
    for (depth, ring) in rings.iter().enumerate() {
        for &s in ring {
            let (mut from, span) = slice[s];
            for &child in &children[s] {
                let share = span * angle_of[child] / beyond[s];
                slice[child] = (from, share);
                from += share;
            }
        }
        if depth == 0 {
            continue;
        }
        let angle: Vec<f64> = ring.iter().map(|&s| slice[s].0 + slice[s].1 / 2.0).collect();
        let largest = ring.iter().map(|&s| size(s)).fold(0.0, f64::max);
        let inner = edge + LANE + largest;
        // The radius at which neighbours on each of `tracks` staggered rings just clear.
        let radius = |tracks: usize| {
            let mut radius = inner;
            for track in 0..tracks {
                let on: Vec<usize> = (track..ring.len()).step_by(tracks).collect();
                for (k, &i) in on.iter().enumerate() {
                    let j = on[(k + 1) % on.len()];
                    if i == j {
                        continue;
                    }
                    let gap = (angle[j] - angle[i]).abs();
                    let gap = gap.min(TAU - gap);
                    radius = radius.max((size(ring[i]) + size(ring[j])) / (2.0 * libm::sin(gap / 2.0)));
                }
            }
            radius
        };
        let step = 2.0 * largest;
        let mut best = (radius(1), 1);
        // A small ring stays one circle, unless its nodes are crowded into part of it.
        let round: f64 = ring.iter().map(|&s| 2.0 * size(s)).sum();
        let crowded = best.0 > 1.5 * inner.max(round / TAU);
        if ring.len() > ONE_RING || crowded {
            let reach = |(radius, tracks): (f64, usize)| radius + step * (tracks - 1) as f64;
            let mut tracks = 2;
            while tracks * tracks <= ring.len() || (crowded && tracks <= ring.len().min(ONE_RING)) {
                let candidate = (radius(tracks), tracks);
                if reach(candidate) < reach(best) {
                    best = candidate;
                }
                tracks += 1;
            }
        }
        let (radius, tracks) = best;
        for (i, &s) in ring.iter().enumerate() {
            let r = radius + step * (i % tracks) as f64;
            at[s] = clock(angle[i], r);
        }
        edge = radius + step * (tracks - 1) as f64 + largest;
    }
    at
}

/// A point on a circle, from the top and clockwise.
fn clock(angle: f64, radius: f64) -> (f64, f64) {
    (libm::sin(angle) * radius, libm::cos(angle) * radius)
}

fn circular(room: &[f64]) -> Points {
    let n = room.len();
    if n < 2 {
        return vec![(0.0, 0.0); n];
    }
    if n < 8 {
        let largest = room.iter().copied().fold(0.0, f64::max);
        let radius = largest / libm::sin(TAU / 2.0 / n as f64);
        return (0..n).map(|i| clock(TAU * i as f64 / n as f64, radius)).collect();
    }
    // A larger node gets more of the circle, up to an eighth of it.
    let total: f64 = room.iter().sum();
    let share: Vec<f64> = room.iter().map(|r| r.min(total / 8.0)).collect();
    let round: f64 = share.iter().sum();
    let mut from = 0.0;
    let angle: Vec<f64> = share
        .iter()
        .map(|s| {
            let slice = TAU * s / round;
            from += slice;
            from - slice / 2.0
        })
        .collect();
    let mut radius = 0.0f64;
    for i in 0..n {
        let j = (i + 1) % n;
        let gap = TAU * (share[i] + share[j]) / 2.0 / round;
        radius = radius.max((room[i] + room[j]) / (2.0 * libm::sin(gap / 2.0)));
    }
    // The first node at the very top.
    angle.iter().map(|a| clock(a - angle[0], radius)).collect()
}

/// As near to square as it goes. A column is as wide as its largest node, a row as tall.
fn grid(room: &[f64]) -> Points {
    let n = room.len();
    if n == 0 {
        return Vec::new();
    }
    let columns = (n as f64).sqrt().ceil() as usize;
    let mut wide = vec![0.0f64; columns];
    let mut tall = vec![0.0f64; n.div_ceil(columns)];
    for (i, r) in room.iter().enumerate() {
        wide[i % columns] = wide[i % columns].max(2.0 * r);
        tall[i / columns] = tall[i / columns].max(2.0 * r);
    }
    let middles = |sizes: &[f64]| -> Vec<f64> {
        let mut from = -sizes.iter().sum::<f64>() / 2.0;
        sizes
            .iter()
            .map(|size| {
                from += size;
                from - size / 2.0
            })
            .collect()
    };
    let (x, y) = (middles(&wide), middles(&tall));
    (0..n).map(|i| (x[i % columns], -y[i / columns])).collect()
}

/// Rows by depth. The order in a row follows the rows beside it, to keep edges from crossing. A
/// row much wider than the part is tall is staggered over several lines.
fn layered(part: &[usize], near: &[Vec<usize>], depth: &[i32], room: &[f64]) -> Points {
    let mut rows: BTreeMap<i32, Vec<usize>> = BTreeMap::new();
    for &i in part {
        rows.entry(depth[i]).or_default().push(i);
    }
    let mut rows: Vec<Vec<usize>> = rows.into_values().collect();
    // How far along its row each node is, 0 to 1.
    let mut along: BTreeMap<usize, f64> = BTreeMap::new();
    let mark = |row: &[usize], along: &mut BTreeMap<usize, f64>| {
        for (k, &i) in row.iter().enumerate() {
            along.insert(i, (k as f64 + 0.5) / row.len() as f64);
        }
    };
    for row in &rows {
        mark(row, &mut along);
    }
    let count = rows.len();
    for sweep in 0..8 {
        let down = sweep % 2 == 0;
        for k in 1..count {
            let row = &mut rows[if down { k } else { count - 1 - k }];
            let key: BTreeMap<usize, f64> = row
                .iter()
                .map(|&i| {
                    let beside: Vec<f64> = near[i]
                        .iter()
                        .filter(|&&j| if down { depth[j] < depth[i] } else { depth[j] > depth[i] })
                        .map(|j| along[j])
                        .collect();
                    let mean = beside.iter().sum::<f64>() / beside.len().max(1) as f64;
                    (i, if beside.is_empty() { along[&i] } else { mean })
                })
                .collect();
            row.sort_by(|a, b| key[a].total_cmp(&key[b]).then(a.cmp(b)));
            mark(row, &mut along);
        }
    }
    let longest = ((part.len() as f64).sqrt() * 2.0).ceil().max(12.0) as usize;
    let mut at: BTreeMap<usize, (f64, f64)> = BTreeMap::new();
    let mut top = 0.0;
    for row in &rows {
        let lines = row.len().div_ceil(longest);
        for line in 0..lines {
            let on: Vec<usize> = row.iter().copied().skip(line).step_by(lines).collect();
            let largest = on.iter().map(|&i| room[i]).fold(0.0, f64::max);
            let mut x = -on.iter().map(|&i| room[i]).sum::<f64>();
            for &i in &on {
                at.insert(i, (x + room[i], top - largest));
                x += 2.0 * room[i];
            }
            top -= 2.0 * largest;
        }
        top -= LANE;
    }
    part.iter().map(|i| at[i]).collect()
}

fn random(room: &[f64], seed: u32) -> Points {
    let mut rand = Mulberry32(seed);
    // About a quarter of the square is covered, which leaves room to part those that overlap.
    let side = room.iter().map(|r| 12.0 * r * r).sum::<f64>().sqrt();
    room.iter()
        .map(|_| {
            let x = (rand.next() - 0.5) * side;
            (x, (rand.next() - 0.5) * side)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{arrange, Arrangement, Item};
    use std::collections::{BTreeMap, BTreeSet};

    const ALL: [Arrangement; 5] =
        [Arrangement::Radial, Arrangement::Circular, Arrangement::Grid, Arrangement::Layered, Arrangement::Random];

    struct Graph {
        ids: Vec<String>,
        room: Vec<f64>,
        edges: Vec<(String, usize, usize)>,
        pins: BTreeMap<usize, (f64, f64)>,
    }

    /// Two hubs of 80 with a few links and a cycle between them, a chain, a pair, and loners.
    /// Hubs are larger than the rest.
    fn graph() -> Graph {
        let ids: Vec<String> = (0..200).map(|i| format!("n{i:03}")).collect();
        let mut links = Vec::new();
        for i in 1..=80 {
            links.push((i, 0));
            links.push((i + 90, 90));
        }
        links.extend([(3, 95), (95, 3), (7, 120), (180, 181), (181, 182), (182, 183), (190, 191), (5, 5)]);
        let edges = links.into_iter().enumerate().map(|(k, (u, v))| (format!("e{k:03}"), u, v)).collect();
        let room = (0..200).map(|i| if i == 0 || i == 90 { 90.0 } else { 12.0 + f64::from(i % 5) }).collect();
        Graph { ids, room, edges, pins: BTreeMap::new() }
    }

    fn run(graph: &Graph, how: Arrangement, seed: u32) -> Vec<(f64, f64)> {
        let items: Vec<Item> = (0..graph.ids.len())
            .map(|i| Item { id: &graph.ids[i], room: graph.room[i], pin: graph.pins.get(&i).copied() })
            .collect();
        let edges: Vec<(&str, &str, &str)> = graph
            .edges
            .iter()
            .map(|(id, u, v)| (id.as_str(), graph.ids[*u].as_str(), graph.ids[*v].as_str()))
            .collect();
        let forward = arrange(&items, &edges, how, seed);
        // The order of the input does not matter.
        let items: Vec<Item> = items.into_iter().rev().collect();
        let edges: Vec<_> = edges.into_iter().rev().collect();
        assert!(forward == arrange(&items, &edges, how, seed));
        forward.into_iter().map(|(_, x, y)| (x, y)).collect()
    }

    fn overlaps(graph: &Graph, at: &[(f64, f64)]) -> Vec<(usize, usize)> {
        let mut found = Vec::new();
        for i in 0..at.len() {
            for j in i + 1..at.len() {
                let d = ((at[i].0 - at[j].0).powi(2) + (at[i].1 - at[j].1).powi(2)).sqrt();
                if d < graph.room[i] + graph.room[j] - 0.01 {
                    found.push((i, j));
                }
            }
        }
        found
    }

    #[test]
    fn nothing_overlaps_in_any_arrangement() {
        let graph = graph();
        for how in ALL {
            let at = run(&graph, how, 42);
            assert_eq!(overlaps(&graph, &at), vec![]);
            assert!(at.iter().all(|(x, y)| x.is_finite() && y.is_finite()));
        }
    }

    #[test]
    fn pinned_nodes_stay_and_free_ones_make_way() {
        let mut graph = graph();
        for how in ALL {
            graph.pins.clear();
            let before = run(&graph, how, 42);
            // Onto another node's place.
            graph.pins.insert(20, before[30]);
            let after = run(&graph, how, 42);
            assert_eq!(after[20], before[30]);
            assert_eq!(overlaps(&graph, &after), vec![]);
            // Only the nodes under the pin move.
            let moved = (0..200).filter(|&i| i != 20 && after[i] != before[i]).count();
            assert!(moved > 0 && (moved < 4 || how == Arrangement::Random), "{moved}");
        }
    }

    #[test]
    fn radial_puts_the_hub_in_the_middle_of_its_neighbours() {
        let mut graph = graph();
        graph.edges.retain(|(_, u, v)| *u <= 40 && *v <= 40);
        graph.ids.truncate(41);
        graph.room.truncate(41);
        let at = run(&graph, Arrangement::Radial, 42);
        let far: BTreeSet<i64> = (1..=40)
            .map(|i| (((at[i].0 - at[0].0).powi(2) + (at[i].1 - at[0].1).powi(2)).sqrt() * 100.0).round() as i64)
            .collect();
        assert_eq!(far.len(), 1, "one ring: {far:?}");
    }

    #[test]
    fn a_few_nodes_behind_one_leaf_do_not_blow_up_the_rings() {
        let reach = |leaves: usize, behind: usize| {
            let n = 1 + leaves + behind;
            let graph = Graph {
                ids: (0..n).map(|i| format!("n{i:04}")).collect(),
                room: vec![18.0; n],
                edges: (1..n).map(|i| (format!("e{i}"), i, if i <= leaves { 0 } else { 7 })).collect(),
                pins: BTreeMap::new(),
            };
            let at = run(&graph, Arrangement::Radial, 42);
            assert_eq!(overlaps(&graph, &at), vec![]);
            at.iter().map(|(x, y)| ((x - at[0].0).powi(2) + (y - at[0].1).powi(2)).sqrt()).fold(0.0, f64::max)
        };
        for leaves in [30, 100, 300, 1000] {
            for behind in [2, 12, 40] {
                let (without, with) = (reach(leaves, 0), reach(leaves, behind));
                assert!(with < 1.6 * without + 200.0, "{leaves} leaves, {behind} behind one: {without} to {with}");
            }
        }
    }

    #[test]
    fn a_pin_in_a_packed_grid_of_thousands_moves_only_what_it_covers() {
        let mut graph = Graph {
            ids: (0..5000).map(|i| format!("n{i:04}")).collect(),
            room: vec![18.0; 5000],
            edges: (1..5000).map(|i| (format!("e{i:04}"), i, i / 40)).collect(),
            pins: BTreeMap::new(),
        };
        for how in [Arrangement::Grid, Arrangement::Layered] {
            graph.pins.clear();
            let before = run(&graph, how, 42);
            for (pin, on) in [(20, 2500), (21, 2530), (22, 1000)] {
                graph.pins.insert(pin, (before[on].0 + 9.0, before[on].1 + 5.0));
            }
            let after = run(&graph, how, 42);
            let moved = (0..5000).filter(|i| !graph.pins.contains_key(i) && after[*i] != before[*i]).count();
            assert!(moved > 0 && moved <= 12, "{moved}");
        }
    }

    #[test]
    fn a_node_between_pins_finds_a_place_of_its_own() {
        for gap in [0.0, 20.0, 25.0, 35.0] {
            for how in ALL {
                let mut graph = Graph {
                    ids: (0..27).map(|i| format!("n{i:02}")).collect(),
                    room: vec![18.0; 27],
                    edges: Vec::new(),
                    pins: BTreeMap::new(),
                };
                let (x, y) = run(&graph, how, 42)[12];
                // Pins may overlap each other: that is where they were put.
                graph.pins = BTreeMap::from([(25, (x - gap, y)), (26, (x + gap, y))]);
                let left: Vec<_> = overlaps(&graph, &run(&graph, how, 42));
                assert!(left.iter().all(|pair| *pair == (25, 26)), "{gap}: {left:?}");
            }
        }
    }

    #[test]
    fn layered_draws_every_edge_downward_unless_it_closes_a_cycle() {
        let graph = graph();
        let at = run(&graph, Arrangement::Layered, 42);
        let up = graph.edges.iter().filter(|(_, u, v)| u != v && at[*u].1 <= at[*v].1).count();
        assert_eq!(up, 1);
    }

    #[test]
    fn grid_and_circle_have_the_shape_they_are_named_for() {
        let mut graph = graph();
        graph.room = vec![15.0; 200];
        let at = run(&graph, Arrangement::Grid, 42);
        let columns: BTreeSet<i64> = at.iter().map(|(x, _)| x.round() as i64).collect();
        let rows: BTreeSet<i64> = at.iter().map(|(_, y)| y.round() as i64).collect();
        assert_eq!((columns.len(), rows.len()), (15, 14));
        let at = run(&graph, Arrangement::Circular, 42);
        let radii: BTreeSet<i64> = at.iter().map(|(x, y)| (x * x + y * y).sqrt().round() as i64).collect();
        assert_eq!(radii.len(), 1);
    }

    #[test]
    fn only_random_depends_on_the_seed() {
        let graph = graph();
        for how in ALL {
            assert_eq!(run(&graph, how, 1) != run(&graph, how, 2), how == Arrangement::Random);
        }
    }

    #[test]
    fn small_graphs_are_fine() {
        for n in 0..10 {
            let graph = Graph {
                ids: (0..n).map(|i| format!("n{i}")).collect(),
                room: (0..n).map(|i| 10.0 + 30.0 * (i % 3) as f64).collect(),
                edges: (1..n).map(|i| (format!("e{i}"), i - 1, i)).collect(),
                pins: BTreeMap::new(),
            };
            for how in ALL {
                let at = run(&graph, how, 42);
                assert_eq!(at.len(), n);
                assert_eq!(overlaps(&graph, &at), vec![]);
            }
        }
    }
}
