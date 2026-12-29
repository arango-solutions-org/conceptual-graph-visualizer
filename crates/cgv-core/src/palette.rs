//! Tree Colors palette (Tennekes & de Jonge 2014) and colour mixing.
//! Port of `packages/core/src/palette.ts`.
//!
//! `cos`, `sin` and `pow` go through the `libm` crate so a colour comes out the same in the
//! browser build and the native build.

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;

use crate::ontology::OntologyIndex;

pub const SHAPES: [&str; 5] = ["circle", "square", "diamond", "hexagon", "triangle"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Theme {
    Light,
    Dark,
    /// Arango's colours on a light page.
    Arango,
    /// Arango's colours on a dark page.
    ArangoDark,
}

impl Theme {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "light" => Some(Self::Light),
            "dark" => Some(Self::Dark),
            "arango" => Some(Self::Arango),
            "arangoDark" => Some(Self::ArangoDark),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Dark => "dark",
            Self::Arango => "arango",
            Self::ArangoDark => "arangoDark",
        }
    }

    /// The part of the hue circle, in degrees, that classes are coloured from. The Arango
    /// themes leave out red, orange, and yellow: red and orange mean a status there, so a
    /// class can never be mistaken for a warning.
    fn hues(self) -> (f64, f64) {
        match self {
            Self::Light | Self::Dark => (15.0, 375.0),
            Self::Arango | Self::ArangoDark => (110.0, 310.0),
        }
    }
}

/// The built-in semantic colours for a theme, as (role, hex) pairs.
pub fn default_semantic(theme: Theme) -> [(&'static str, &'static str); 6] {
    match theme {
        Theme::Dark => [
            ("good", "#34d399"),
            ("warn", "#fbbf24"),
            ("bad", "#f87171"),
            ("neutral", "#94a3b8"),
            ("notEvaluated", "#64748b"),
            ("edge", "#64748b"),
        ],
        Theme::Light => [
            ("good", "#059669"),
            ("warn", "#d97706"),
            ("bad", "#dc2626"),
            ("neutral", "#64748b"),
            ("notEvaluated", "#94a3b8"),
            ("edge", "#94a3b8"),
        ],
        // The status and slate colours of the Arango design tokens.
        Theme::ArangoDark => [
            ("good", "#05df72"),
            ("warn", "#ff8904"),
            ("bad", "#ff6467"),
            ("neutral", "#90a1b9"),
            ("notEvaluated", "#62748e"),
            ("edge", "#62748e"),
        ],
        Theme::Arango => [
            ("good", "#00a63e"),
            ("warn", "#ca3500"),
            ("bad", "#fb2c36"),
            ("neutral", "#62748e"),
            ("notEvaluated", "#90a1b9"),
            ("edge", "#90a1b9"),
        ],
    }
}

/// JavaScript `Math.round`: halves go up.
pub fn round_half_up(v: f64) -> f64 {
    (v + 0.5).floor()
}

fn hex2(v: f64) -> String {
    format!("{:02x}", v as u8)
}

/// Hue (degrees), chroma and luminance to a clamped sRGB `#rrggbb`.
pub fn hcl_to_hex(h_deg: f64, c: f64, l: f64) -> String {
    let h_rad = (((h_deg % 360.0) + 360.0) % 360.0) * (core::f64::consts::PI / 180.0);
    let a = libm::cos(h_rad) * c;
    let b = libm::sin(h_rad) * c;

    // CIE Lab -> XYZ (D65)
    let fy = (l + 16.0) / 116.0;
    let fx = fy + a / 500.0;
    let fz = fy - b / 200.0;
    let inv = |t: f64| if t > 6.0 / 29.0 { t * t * t } else { 3.0 * (6.0 / 29.0) * (6.0 / 29.0) * (t - 4.0 / 29.0) };
    let x = 0.95047 * inv(fx);
    let y = 1.0 * inv(fy);
    let z = 1.08883 * inv(fz);

    // XYZ -> linear sRGB
    let rl = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
    let gl = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
    let bl = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

    let gamma = |u: f64| {
        let clamped = u.clamp(0.0, 1.0);
        let srgb = if clamped <= 0.0031308 { 12.92 * clamped } else { 1.055 * libm::pow(clamped, 1.0 / 2.4) - 0.055 };
        round_half_up((srgb * 255.0).clamp(0.0, 255.0))
    };
    format!("#{}{}{}", hex2(gamma(rl)), hex2(gamma(gl)), hex2(gamma(bl)))
}

/// A colour that everything which draws can read, as `#rrggbb`: `#f00` is `#ff0000`. None for any other
/// way to write one, such as a name.
pub fn readable(color: &str) -> Option<String> {
    let hex = color.strip_prefix('#').filter(|hex| hex.chars().all(|c| c.is_ascii_hexdigit()))?;
    match hex.len() {
        6 => Some(color.to_string()),
        3 => Some(hex.chars().fold("#".to_string(), |all, c| all + &format!("{c}{c}"))),
        _ => None,
    }
}

fn parse_hex(hex: &str) -> [f64; 3] {
    let clean = hex.strip_prefix('#').unwrap_or(hex);
    let channel = |i: usize| clean.get(i..i + 2).and_then(|s| u8::from_str_radix(s, 16).ok());
    match (clean.len(), channel(0), channel(2), channel(4)) {
        (6, Some(r), Some(g), Some(b)) => [f64::from(r), f64::from(g), f64::from(b)],
        // Not a six-digit hex colour: mix from neutral grey instead of failing.
        _ => [148.0, 163.0, 184.0],
    }
}

/// Mixes two `#rrggbb` colours; `amount` 0 is all `base`, 1 is all `target`.
pub fn mix_hex(base: &str, target: &str, amount: f64) -> String {
    let (from, to) = (parse_hex(base), parse_hex(target));
    let t = amount.clamp(0.0, 1.0);
    let lerp = |i: usize| hex2(round_half_up(from[i] + (to[i] - from[i]) * t));
    format!("#{}{}{}", lerp(0), lerp(1), lerp(2))
}

/// The border of a node whose color someone chose, on the side that the theme's own borders are of
/// theirs. A color that cannot be read is its own border.
pub fn border_of(color: &str, theme: Theme) -> String {
    let edge = if theme == Theme::Dark { "#ffffff" } else { "#000000" };
    readable(color).map_or_else(|| color.to_string(), |hex| mix_hex(&hex, edge, 0.3))
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClassAppearance {
    pub color: String,
    pub border_color: String,
    pub shape: &'static str,
    pub hue: f64,
    pub depth: i64,
}

/// Gives every class a colour and a shape from its place in the class tree: each subtree gets
/// its own slice of the hue circle, and depth shifts chroma and luminance for the theme.
/// A class with several parents hangs under the deepest, then most confident, then smallest.
pub fn tree_colors_palette(index: &OntologyIndex, theme: Theme) -> BTreeMap<String, ClassAppearance> {
    let class_set: BTreeSet<&str> = index.ontology.classes.iter().map(|c| c.iri.as_str()).collect();

    let mut children: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    let mut roots: Vec<&str> = Vec::new();
    // BTreeSet iteration is code-point order, so roots and child lists come out sorted.
    for iri in &class_set {
        let parent = index
            .parent_edges(iri)
            .iter()
            .filter(|e| class_set.contains(e.super_class.as_str()) && e.super_class != *iri)
            .min_by(|a, b| {
                index
                    .depth(&b.super_class)
                    .cmp(&index.depth(&a.super_class))
                    .then_with(|| b.confidence.partial_cmp(&a.confidence).unwrap_or(std::cmp::Ordering::Equal))
                    .then_with(|| a.super_class.cmp(&b.super_class))
            })
            .map(|e| e.super_class.as_str());
        match parent {
            Some(p) => children.entry(p).or_default().push(iri),
            None => roots.push(iri),
        }
    }

    const GAP: f64 = 0.16;
    let mut out: BTreeMap<String, ClassAppearance> = BTreeMap::new();
    let (first, last) = theme.hues();
    // Siblings, the slice of the hue circle they share, their depth, and the shape to start at.
    // A list of what is left to do, not recursion, so that a deep tree cannot overflow the stack.
    // Each class has one parent here, so the order in which they are done does not matter.
    let mut left: Vec<(Vec<&str>, f64, f64, i64, usize)> = vec![(roots, first, last, 0, 0)];
    while let Some((nodes, h_start, h_end, depth, offset)) = left.pop() {
        let step = (h_end - h_start) / nodes.len() as f64;
        let d = depth as f64;
        for (idx, iri) in nodes.iter().enumerate() {
            let sub_start = h_start + idx as f64 * step + step * (GAP / 2.0);
            let sub_end = h_start + (idx as f64 + 1.0) * step - step * (GAP / 2.0);
            let mid = (sub_start + sub_end) / 2.0;

            let chroma = (58.0 - d * 8.0).max(24.0);
            let (luminance, border_luminance) = match theme {
                Theme::Dark => {
                    let l = (58.0 + d * 6.0).min(82.0);
                    (l, (l + 14.0).min(92.0))
                }
                Theme::Light => {
                    let l = (56.0 - d * 6.0).max(32.0);
                    (l, (l - 14.0).max(20.0))
                }
                Theme::ArangoDark => {
                    let l = (70.0 + d * 5.0).min(86.0);
                    (l, l - 22.0)
                }
                Theme::Arango => {
                    let l = (58.0 - d * 5.0).max(38.0);
                    (l, (l - 16.0).max(20.0))
                }
            };
            out.insert(
                (*iri).to_string(),
                ClassAppearance {
                    color: hcl_to_hex(mid, chroma, luminance),
                    border_color: hcl_to_hex(mid, (chroma + 8.0).min(70.0), border_luminance),
                    shape: SHAPES[(offset + idx + depth as usize) % SHAPES.len()],
                    hue: round_half_up(mid * 100.0) / 100.0,
                    depth,
                },
            );
            if let Some(kids) = children.remove(iri) {
                left.push((kids, sub_start, sub_end, depth + 1, offset + idx));
            }
        }
    }
    out
}
