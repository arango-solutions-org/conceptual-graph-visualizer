//! Where a `resolveVisualState` call spends its time: reading the input, resolving, writing
//! the answer.  cargo run --release -p cgv-core --example profile_resolve -- <input.json>

use std::collections::BTreeMap;
use std::time::Instant;

use cgv_core::{ontology::Ontology, resolve};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    spec: resolve::Spec,
    view: resolve::View,
    ontology: Ontology,
    #[serde(default)]
    theme: Option<String>,
    #[serde(default)]
    frozen_positions: Option<BTreeMap<String, resolve::Point>>,
}

fn main() {
    let path = std::env::args().nth(1).expect("path to a resolveVisualState input");
    let text = std::fs::read_to_string(path).unwrap();
    let mut best = [f64::MAX; 3];
    for _ in 0..9 {
        let t0 = Instant::now();
        let input: Input = serde_json::from_str(&text).unwrap();
        let t1 = Instant::now();
        let options = resolve::Options { theme: input.theme, frozen_positions: input.frozen_positions };
        let state = resolve::resolve_visual_state(&input.spec, &input.view, &input.ontology, &options).unwrap();
        let t2 = Instant::now();
        let out = serde_json::to_string(&state).unwrap();
        let t3 = Instant::now();
        std::hint::black_box(out);
        for (slot, d) in best.iter_mut().zip([t1 - t0, t2 - t1, t3 - t2]) {
            *slot = slot.min(d.as_secs_f64() * 1000.0);
        }
    }
    println!("read input {:.1} ms, resolve {:.1} ms, write answer {:.1} ms", best[0], best[1], best[2]);
}
