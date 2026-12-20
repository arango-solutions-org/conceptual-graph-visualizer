//! Times the Barnes-Hut layouts and scores the shape they produce.
//!
//! ```sh
//! cargo run --release -p cgv-core --example profile_layout
//! cargo run --release -p cgv-core --example profile_layout -- large
//! ```
//!
//! Scores are scale-free, so layouts of different sizes compare:
//! - `edge cv`: spread of edge lengths, as a fraction of their mean. Lower is more even.
//! - `edge/pair`: mean edge length over the mean distance between random pairs. Lower means
//!   linked nodes sit together.
//! - `in/out`: for graphs with planted groups, mean distance within a group over mean distance
//!   between groups. Lower means the groups separate.
//! - `crowded`: share of nodes whose nearest neighbour is closer than a tenth of the mean edge.

use std::time::Instant;

use serde_json::{json, Value};

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

struct Graph {
    name: String,
    n: usize,
    edges: Vec<(usize, usize)>,
    group: Option<Vec<usize>>,
}

fn grid(side: usize) -> Graph {
    let mut edges = Vec::new();
    for r in 0..side {
        for c in 0..side {
            let i = r * side + c;
            if c + 1 < side {
                edges.push((i, i + 1));
            }
            if r + 1 < side {
                edges.push((i, i + side));
            }
        }
    }
    Graph { name: format!("grid {side}x{side}"), n: side * side, edges, group: None }
}

fn tree(n: usize, rng: &mut Rng) -> Graph {
    let edges = (1..n).map(|i| (rng.below(i), i)).collect();
    Graph { name: format!("random tree {n}"), n, edges, group: None }
}

fn groups(count: usize, size: usize, rng: &mut Rng) -> Graph {
    let n = count * size;
    let group: Vec<usize> = (0..n).map(|i| i / size).collect();
    let mut edges = Vec::new();
    for g in 0..count {
        for _ in 0..size * 3 {
            let a = g * size + rng.below(size);
            let b = g * size + rng.below(size);
            if a != b {
                edges.push((a, b));
            }
        }
    }
    for _ in 0..count * 2 {
        let a = rng.below(n);
        let b = rng.below(n);
        if group[a] != group[b] {
            edges.push((a, b));
        }
    }
    Graph { name: format!("{count} groups of {size}"), n, edges, group: Some(group) }
}

/// Preferential attachment: each new node links to `m` earlier nodes, picked by degree.
fn scale_free(n: usize, m: usize, rng: &mut Rng) -> Graph {
    let mut ends: Vec<usize> = Vec::new();
    let mut edges = Vec::new();
    for i in 1..n {
        for _ in 0..m.min(i) {
            let j = if ends.is_empty() { 0 } else { ends[rng.below(ends.len())] };
            if j != i {
                edges.push((j, i));
                ends.push(j);
                ends.push(i);
            }
        }
    }
    Graph { name: format!("scale-free {n} (m={m})"), n, edges, group: None }
}

fn random(n: usize, e: usize, rng: &mut Rng) -> Graph {
    let edges = (0..e).map(|_| (rng.below(n), rng.below(n))).filter(|(a, b)| a != b).collect();
    Graph { name: format!("random {n} nodes, {e} edges"), n, edges, group: None }
}

fn id(i: usize) -> String {
    format!("n{i:06}")
}

fn run(graph: &Graph, algorithm: &str) -> (f64, Vec<(f64, f64)>) {
    let nodes: Vec<String> = (0..graph.n).map(id).collect();
    let edges: Vec<(String, String, String)> =
        graph.edges.iter().enumerate().map(|(k, (a, b))| (format!("e{k:07}"), id(*a), id(*b))).collect();
    let input = json!({ "nodes": nodes, "edges": edges, "algorithm": algorithm, "seed": 42 }).to_string();
    let start = Instant::now();
    let out = cgv_core::call("layout", &input);
    let ms = start.elapsed().as_secs_f64() * 1000.0;
    let parsed: Value = serde_json::from_str(&out).expect("json");
    let ok = parsed.get("ok").unwrap_or_else(|| panic!("{out}"));
    let ids = ok["ids"].as_array().expect("ids");
    let xy = ok["xy"].as_array().expect("xy");
    let mut pos = vec![(0.0, 0.0); graph.n];
    for (k, value) in ids.iter().enumerate() {
        let i: usize = value.as_str().expect("id")[1..].parse().expect("index");
        pos[i] = (xy[2 * k].as_f64().expect("x"), xy[2 * k + 1].as_f64().expect("y"));
    }
    (ms, pos)
}

fn dist(a: (f64, f64), b: (f64, f64)) -> f64 {
    ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt()
}

fn score(graph: &Graph, pos: &[(f64, f64)]) -> String {
    let lengths: Vec<f64> = graph.edges.iter().map(|(a, b)| dist(pos[*a], pos[*b])).collect();
    let mean = lengths.iter().sum::<f64>() / lengths.len() as f64;
    let var = lengths.iter().map(|l| (l - mean).powi(2)).sum::<f64>() / lengths.len() as f64;
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    let samples = 20_000;
    let mut pair = 0.0;
    let (mut inside, mut inside_n, mut outside, mut outside_n) = (0.0, 0, 0.0, 0);
    for _ in 0..samples {
        let a = rng.below(graph.n);
        let b = rng.below(graph.n);
        let d = dist(pos[a], pos[b]);
        pair += d;
        if let Some(group) = &graph.group {
            if a != b && group[a] == group[b] {
                inside += d;
                inside_n += 1;
            } else if group[a] != group[b] {
                outside += d;
                outside_n += 1;
            }
        }
    }
    pair /= f64::from(samples);
    let crowded = if graph.n <= 5_000 {
        let limit = mean * 0.1;
        let close = (0..graph.n).filter(|&i| (0..graph.n).any(|j| j != i && dist(pos[i], pos[j]) < limit)).count();
        format!("{:>8.3}", close as f64 / graph.n as f64)
    } else {
        format!("{:>8}", "-")
    };
    let groups = if graph.group.is_some() {
        format!("{:>8.3}", (inside / f64::from(inside_n)) / (outside / f64::from(outside_n)))
    } else {
        format!("{:>8}", "-")
    };
    format!("{:>8.3} {:>9.3} {groups} {crowded} {:>10.1}", var.sqrt() / mean, mean / pair, mean)
}

fn main() {
    let large = std::env::args().any(|arg| arg == "large");
    let mut rng = Rng(0x2545_f491_4f6c_dd1d);
    let graphs = if large {
        vec![random(5_000, 15_000, &mut rng), random(50_000, 150_000, &mut rng)]
    } else {
        vec![
            grid(20),
            tree(500, &mut rng),
            groups(5, 40, &mut rng),
            scale_free(1_000, 2, &mut rng),
            random(2_000, 6_000, &mut rng),
        ]
    };
    println!(
        "{:<28} {:<10} {:>9} {:>8} {:>9} {:>8} {:>8} {:>10}",
        "graph", "layout", "ms", "edge cv", "edge/pair", "in/out", "crowded", "mean edge"
    );
    for graph in &graphs {
        for algorithm in ["barnesHut", "linLog"] {
            let (ms, pos) = run(graph, algorithm);
            println!("{:<28} {:<10} {:>9.1} {}", graph.name, algorithm, ms, score(graph, &pos));
        }
    }
}
