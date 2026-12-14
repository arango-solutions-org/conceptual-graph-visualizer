//! `cgv validate <spec.json> [ontology.json]` — exit status 1 when the spec is invalid.

use std::{env, fs, process::ExitCode};

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.first().map(String::as_str) != Some("validate") || args.len() < 2 {
        eprintln!("usage: cgv validate <spec.json> [ontology.json]");
        return ExitCode::from(2);
    }
    let read = |path: &str| fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let input = match args.get(2) {
        Some(ontology) => format!("{{\"spec\":{},\"ontology\":{}}}", read(&args[1]), read(ontology)),
        None => format!("{{\"spec\":{}}}", read(&args[1])),
    };
    let out = cgv_core::call("validateSpec", &input);
    println!("{out}");
    if out.contains("\"valid\":true") {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    }
}
