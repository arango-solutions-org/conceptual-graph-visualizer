#!/usr/bin/env node
// Writes src/icons.ts: a drawing for each icon name of the core, from the Lucide set.
//   node scripts/icons.mjs
// The names and what they stand for are in crates/cgv-core/src/icons.rs. A test checks that both
// lists are the same.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The core's name, and the drawing's name in Lucide. */
const DRAWINGS = {
  account: "circle-user", alert: "bell", animal: "paw-print", app: "app-window", award: "award", bank: "landmark",
  book: "book", bot: "bot", briefcase: "briefcase", bug: "bug", building: "building-complex", calendar: "calendar",
  camera: "camera", campaign: "megaphone", car: "car", chart: "chart-line", chat: "message-square", chip: "cpu",
  clock: "clock", cloud: "cloud", code: "code", coins: "coins", computer: "laptop", contact: "contact",
  contract: "file-pen-line", "credit-card": "credit-card", database: "database", dna: "dna", doctor: "stethoscope",
  document: "file-text", droplet: "droplet", education: "graduation-cap", employee: "id-card", energy: "zap",
  factory: "factory", flag: "flag", flask: "flask-conical", folder: "folder", food: "utensils", gauge: "gauge",
  globe: "globe", goal: "target", group: "users", health: "heart-pulse", home: "house", hospital: "hospital",
  hotel: "hotel", idea: "lightbulb", image: "image", key: "key", leaf: "leaf", link: "link", location: "map-pin",
  lock: "lock", mail: "mail", map: "map", medicine: "pill", money: "banknote", music: "eighth-notes", network: "network",
  news: "newspaper", package: "package", part: "puzzle", phone: "phone", plane: "plane", receipt: "receipt",
  route: "route", router: "router", rule: "scale", search: "search", sensor: "radio", server: "server",
  service: "cog", shield: "shield", ship: "ship", "shopping-cart": "shopping-cart", smartphone: "smartphone",
  star: "star", store: "store", survey: "clipboard-list", tag: "tag", task: "square-check", text: "text-align-start",
  ticket: "ticket", tool: "wrench", train: "train-front", transfer: "arrow-left-right", truck: "truck", user: "user",
  video: "film", wallet: "wallet", warehouse: "warehouse", warning: "triangle-exclamation-point", weather: "cloud-sun",
};

/** One number: "14.768.866" is two. */
const NUMBER = String.raw`-?(?:\d*\.\d+|\d+)`;
const FIRST_MOVE = new RegExp(`^m\\s*(${NUMBER})[\\s,]*(${NUMBER})[\\s,]*(?=(${NUMBER})?)`);

/** Each SVG element as the path that draws the same. */
const PATHS = {
  // A first "m" counts from the origin, but would count from the path before it once they are joined.
  path: ({ d }) => d.replace(FIRST_MOVE, (_, x, y, more) => `M${x} ${y}${more ? "l" : ""}`),
  circle: ({ cx, cy, r }) => PATHS.ellipse({ cx, cy, rx: r, ry: r }),
  ellipse: ({ cx, cy, rx, ry }) => `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`,
  line: ({ x1, y1, x2, y2 }) => `M${x1} ${y1}L${x2} ${y2}`,
  polyline: ({ points }) => `M${points.match(/\S+[\s,]+\S+/g).join("L")}`,
  polygon: ({ points }) => `${PATHS.polyline({ points })}Z`,
  rect: ({ x = 0, y = 0, width: w, height: h, rx, ry }) => {
    const r = Number(rx ?? ry ?? 0);
    if (r === 0) return `M${x} ${y}h${w}v${h}h${-w}Z`;
    const corner = (dx, dy) => `a${r} ${r} 0 0 1 ${dx} ${dy}`;
    return `M${x + r} ${y}h${w - 2 * r}${corner(r, r)}v${h - 2 * r}${corner(-r, r)}h${-(w - 2 * r)}${corner(-r, -r)}v${-(h - 2 * r)}${corner(r, -r)}Z`;
  },
};
const numeric = (attributes) => Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, key === "d" || key === "points" || Number.isNaN(Number(value)) ? value : Number(value)]));

const lines = [];
for (const [name, drawing] of Object.entries(DRAWINGS)) {
  const { __iconData } = await import(`lucide-react/icons/${drawing}`);
  const d = __iconData.node.map(([element, attributes]) => PATHS[element](numeric(attributes))).join("");
  lines.push(`  ${/^\w+$/.test(name) ? name : JSON.stringify(name)}: ${JSON.stringify(d)},`);
}
const { version } = (await import("lucide-react/package.json", { with: { type: "json" } })).default;
writeFileSync(fileURLToPath(new URL("../src/icons.ts", import.meta.url)), `// Written by scripts/icons.mjs. Do not edit.
//
// The drawings are from Lucide ${version} (https://lucide.dev), under the ISC License, Copyright (c) 2026
// Lucide Icons and Contributors. Some of them come from Feather, under the MIT License, Copyright (c)
// 2013-present Cole Bemis. The full texts are in LICENSE-icons.

/** Each icon as one SVG path in a box of 24 by 24, to be drawn as a line 2 wide with round ends. */
export const ICONS: Readonly<Record<string, string>> = {
${lines.join("\n")}
};

/** The icons in the order the node program numbers them. */
export const ICON_NAMES: readonly string[] = Object.keys(ICONS);
`);
console.log(`${lines.length} icons`);
