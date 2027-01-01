#!/usr/bin/env node
// A real-browser check of the built harness (run `npm run harness:build` first):
//
//   node harness/check.mjs [directory for screenshots]
//
// It serves harness/dist under a strict content security policy, opens it in Chromium, and
// checks that the graph is drawn, that a change of spec or theme moves no node, that a change
// of layout does, and that without 'wasm-unsafe-eval' the page says the core could not load.
//
// On the arena page it checks, on a worker and on the main thread, that the layout runs in
// steps and comes to rest, that expand, collapse, drag-to-pin, undo, and redo work, that a
// choice of layout or style is undone in its turn, that a right-click opens a menu for the node,
// the edge or the canvas it is on, that a click on an edge shows its details and sources, that a
// result that is refused or incomplete says so, that Shift-clicks and a box select several nodes to act on at
// once, that a change moves the nodes already on screen only a little,
// that the picture holds still under someone who has zoomed in, and that light and dark mode
// move no node. With an API behind it, made up here, it checks that a graph loads and expands, that
// a node is asked for by its locator, that a request that fails says why, and that a query and a
// question in words show their answer or why there is none. Themes are copied, set as the default,
// exported, imported, and deleted.
//
// Needs a Chromium for Playwright: `npx playwright install chromium`, once.
import { readFileSync, mkdirSync } from "node:fs";
import http from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const here = fileURLToPath(new URL(".", import.meta.url));
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".wasm": "application/wasm", ".map": "application/json", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const policy = (scripts) =>
  `default-src 'none'; script-src ${scripts}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
const POLICIES = {
  allowed: policy("'self' 'wasm-unsafe-eval'"),
  refused: policy("'self'"),
  // The arena's worker is a blob: script; this policy lets it start.
  worker: `${policy("'self' 'wasm-unsafe-eval'")}; worker-src blob:`,
};

// A backend with one source: a chain of accounts, and a hub, a5, with more neighbours than an answer
// holds. The first expansion fails; the answers after it do not. `sources` is what listing them gives.
const asked = [];
let sources = 200;
/** The classes of the source, and how many instances they have: null if that is not known. */
let classes = [["Account", 3]];
/** Links between the classes beside the usual ones, as the backend counts them. */
let counted = [];
/** Counting fails, or loading several classes at once does. */
let [uncounted, unlinked] = [false, false];
const bank = { id: "b1", label: "First Bank", class: "Bank", locator: { classIri: "Bank", keys: { number: 1 } } };
const summary = () => ({
  nodes: classes.map(([id, n]) => ({ id, label: id, class: id, ...(n === null ? { attributeState: { instanceCount: "partial" } } : { attributes: { instanceCount: n } }) })),
  edges: classes.length === 1 ? [] : [
    { id: "s1", source: "Savings", target: "Account", property: "http://www.w3.org/2000/01/rdf-schema#subClassOf", label: "Subclass of" },
    { id: "s2", source: "Account", target: "Bank", property: "heldAt", label: "Held at" },
    ...counted,
  ],
  meta: { abstractionLevel: "classSummary" },
});
/** Puts the accounts in the place of their class, with nothing selected. */
async function openAccounts(page) {
  await showAccounts(page);
  await page.waitForFunction(() => window.__cgvArena.selected.length > 0 && !window.__cgvArena.selected.includes("Account"), null, { timeout: 3000 }).then(() => page.evaluate(() => window.__cgvArena.select(null)), () => {});
}
async function showAccounts(page) {
  await page.waitForFunction(() => window.__cgvArena?.ids().includes("Account"), null, { timeout: 15000 });
  await page.evaluate(() => window.__cgvArena.select("Account"));
  await page.getByRole("button", { name: "Show instances", exact: true }).click();
}
/** How the ontology says that things look, or null if it does not. */
let carried = null;
/** The queries that the ontology carries, or null. */
let offered = null;
/** Whether accounts have a risk score. The first has one, and that of the second was not read. */
let scored = false;
/** The query that found a1, or null. */
let cited = null;
/** What the answer about a1 says it leaves out. */
let without = {};
const account = (n) => ({ id: `a${n}`, label: `Account ${n}`, class: "Account", ...(cited && n === 1 ? { provenance: { citations: [{ sourceId: "bank", sparql: cited }] } } : {}), ...(carried ? { attributes: { number: n } } : {}), ...(scored ? (n === 2 ? { attributeState: { riskScore: "partial" } } : { attributes: { riskScore: n / 2 } }) : {}), ...(n === 3 ? { identityKind: "ephemeral" } : { locator: { classIri: "Account", keys: { number: n }, sourceId: "bank/1" } }) });
const link = (property) => (from, to) => ({ id: `${property}${from}-${to}`, source: `a${from}`, target: `a${to}`, property });
const [transfer, refers] = [link("transfersTo"), link("refersTo")];
const cut = { truncated: { shown: 3, reason: "node limit" } };
const view = (nodes, edges, meta = {}) => [200, { nodes: nodes.map(account), edges, meta: { abstractionLevel: "instance", ...meta } }];
function expanded({ seeds, propertyIris }) {
  const from = seeds.map(({ keys }) => keys.number).join();
  if (propertyIris?.[0] === "refersTo") return view([5, 8], [refers(5, 8)]);
  if (from === "77") return [200, { nodes: [nestEgg("Savings")], edges: [], meta: { abstractionLevel: "instance" } }];
  if (from === "5") return view([5, 6, 7], [transfer(5, 6), transfer(5, 7)], cut);
  if (from === "2") return view([1, 2, 5], [transfer(1, 2), transfer(2, 5), transfer(4, 5)]);
  if (seeds.length > 1) return view(seeds.map(({ keys }) => keys.number), [], cut);
  return view([1, 2, 4], [transfer(1, 2), transfer(1, 4)], without);
}
const nestEgg = (kind) => ({ id: "s2", label: "Second egg", class: kind, attributes: { number: 77, name: "Second egg" }, locator: { classIri: kind, keys: { number: 77 } } });
let unread = false;
/** Whether a source has no answer about one of the accounts. */
let down = false;
/** Saved queries, with JSON in the place of Turtle. */
function reading(text) {
  if (!text.startsWith("{")) return { problem: "The saved query is not Turtle." };
  const { inputs, ...held } = JSON.parse(text);
  const end = ({ name, classIri }) => (classIri && name === "sourceNode" ? { end: "source" } : classIri && name === "targetNode" ? { end: "target" } : {});
  return { template: { ...held, inputs: inputs.map((each) => ({ ...each, ...end(each) })), turtle: text }, ...(text.includes("MINUS") ? { problem: "MINUS is not allowed in a template." } : {}) };
}
const ANSWERS = {
  "/api/v1/templates/write": async ({ turtle, ...parts }) => {
    // What a change does not say stays.
    if (turtle?.startsWith("{") && !parts.offeredOn) parts.offeredOn = JSON.parse(turtle).offeredOn;
    if (parts.label.includes("Slow")) await new Promise((resolve) => setTimeout(resolve, 1000));
    return [200, reading(JSON.stringify(parts))];
  },
  "/api/v1/templates/read": ({ templates }) => (unread ? [503, { code: "FAILED", message: "The service is starting." }] : [200, templates.map(reading)]),
  "": () => (sources === 200 ? [200, [{ backendKind: "check", sourceId: "bank/1", displayName: "Bank", ontologyRef: { system: "external", ontology_id: "bank", version: "1" }, queryLanguages: ["sparql"], takesQuestions: true }]] : [sources, {}]),
  "/bank%2F1/ontology": () => [200, {
    ref: { system: "external", ontology_id: "bank", version: "1" }, subClassEdges: classes.some(([iri]) => iri === "Savings") ? [{ subClass: "Savings", superClass: "Account", confidence: 1 }] : [], classes: classes.map(([iri]) => ({ iri, label: iri, ...(iri === "Savings" ? { labelProperty: "name" } : {}) })),
    properties: [...["Transfers to", "Refers to"].map((label) => ({ iri: label === "Refers to" ? "refersTo" : "transfersTo", label, kind: "object", domain: ["Account"], range: ["Account"] })),
      ...(carried ? [{ iri: "number", label: "Number", kind: "datatype", domain: ["Account"], range: ["xsd:integer"] }] : []),
      ...(scored ? [{ iri: "riskScore", label: "Risk score", kind: "datatype", domain: ["Account"], range: ["xsd:decimal"] }] : [])],
    ...(carried ? { styles: carried } : {}),
    ...(offered ? { queries: offered } : {}),
  }],
  "/bank%2F1/load": ({ abstractionLevel, classIris }) => {
    if (abstractionLevel === "classSummary") return uncounted ? [504, { code: "TIMEOUT", message: "The source gave no answer within 15 seconds." }] : [200, summary()];
    if (classIris.join() === "Branch") return [200, { nodes: [{ id: "r1", label: "Main Street", class: "Branch" }], edges: [], meta: { abstractionLevel: "instance" } }];
    const nothing = { nodes: [], edges: [], meta: { abstractionLevel: "instance" } };
    if (classIris.join() === "Savings") return [200, { ...nothing, meta: { ...nothing.meta, partial: true, failedSources: ["crm"] } }];
    if (classIris.join() === "Bank") return [200, { ...nothing, nodes: [bank] }];
    if (classIris.length > 1 && unlinked) return [429, { code: "RATE_LIMITED", message: "Too many requests." }];
    const [, answer] = view([1, 2, 3], [transfer(1, 2)], { withheldSources: 2 });
    return [200, !classIris.includes("Bank") ? answer : { ...answer, nodes: [...answer.nodes, bank, ...(classIris.includes("Branch") ? [{ id: "r1", label: "Main Street", class: "Branch" }] : [])], edges: [...answer.edges, { id: "h1", source: "a1", target: "b1", property: "heldAt" }] }];
  },
  "/bank%2F1/query": ({ query = null, template, nodes }) => {
    query ??= JSON.parse(template).sparql;
    if (nodes?.account) {
      const { number } = nodes.account.keys;
      if (down && number === 22) return view([], [], { partial: true, failedSources: ["crm"] });
      if (down && number === 2) return [504, { code: "TIMEOUT", message: "The source gave no answer within 15 seconds." }];
      return view([number, number + 20], [transfer(number, number + 20)]);
    }
    if (nodes?.sourceNode || nodes?.targetNode) {
      const [from, to] = [nodes.sourceNode, nodes.targetNode].map((node) => node?.keys.number ?? 0);
      return view([1, 2, 30 + from + to], [transfer(1, 30 + from + to), transfer(30 + from + to, 2)]);
    }
    if (query.includes("?known")) return view([1, 2], [transfer(1, 2)]);
    if (query.includes("?top")) return view([50, 51], [transfer(50, 51)]);
    if (query.includes("?slow")) return new Promise((resolve) => setTimeout(resolve, 1500, view([7, 8], [])));
    if (query.includes("?above")) return [200, { nodes: [{ id: "s1", label: "DE, 7", class: "Account", attributes: { land: "DE", number: 7 }, attributeState: { name: "partial" }, locator: { classIri: "Account", keys: { land: "DE", number: 7 } } }], edges: [], meta: { abstractionLevel: "instance" } }];
    if (query.includes("?below")) return [200, { nodes: [{ id: "s1", label: "Nest egg", class: "Savings", attributes: { land: "DE", number: 7, name: "Nest egg" }, locator: { classIri: "Savings", keys: { land: "DE", number: 7 } } }], edges: [], meta: { abstractionLevel: "instance" } }];
    if (query.includes("?wrong")) return [400, { code: "BAD_QUERY", message: "The query cannot be read." }];
    if (query.includes("?parent")) return [200, { nodes: [nestEgg("Account")], edges: [], meta: { abstractionLevel: "instance" } }];
    if (query.includes("?why")) return [200, { nodes: [], edges: [], meta: { abstractionLevel: "instance" }, report: { emptyReason: "No account is that old." } }];
    if (query.includes("?none")) return [200, { nodes: [], edges: [], meta: { abstractionLevel: "instance" } }];
    if (query.includes("?count")) return [200, { nodes: [], edges: [], meta: { abstractionLevel: "instance", refusal: { code: "NO_GRAPH", message: "These rows are not a graph." } } }];
    const bare = { ...account(2), attributeState: { risk: "partial" } };
    return [200, { nodes: [bare, account(9), account(3)], edges: [transfer(2, 9)], meta: { abstractionLevel: "instance", ...cut }, report: { unidentified: [{ class: "Account", keys: ["number"], count: 1 }] } }];
  },
  "/bank%2F1/translate": ({ question }) => (question === "Why?" ? [400, { code: "NOT_UNDERSTOOD", message: "This cannot be answered." }] : question.includes("slow") ? new Promise((resolve) => setTimeout(resolve, 1500, [200, { language: "sparql", query: "SELECT ?asked" }])) : question.includes("Bonn") ? [200, { language: "sparql", query: "SELECT ?wrong", unmatched: ["bonn"] }] : question.includes("Berlin") ? [200, { language: "sparql", query: "SELECT ?a", unmatched: ["berlin", "open"] }] : [200, { language: "sparql", query: "SELECT ?asked" }]),
  "/bank%2F1/expand": (body) => (asked.filter(({ path }) => path.endsWith("/expand")).length === 1
    ? [504, { code: "TIMEOUT", message: "The source gave no answer within 15 seconds." }]
    : expanded(body)),
};

const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  if (/^\/api\/v1\/(sources|templates)/.test(url.pathname)) {
    const path = url.pathname.replace(/^\/api\/v1\/sources/, "");
    let body = "";
    request.on("data", (part) => (body += part)).on("end", async () => {
      asked.push({ path, body: body ? JSON.parse(body) : null });
      const [status, answer] = (await ANSWERS[path]?.(asked.at(-1).body)) ?? [404, {}];
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(answer));
    });
    return;
  }
  const [, which, ...rest] = url.pathname.split("/");
  const file = normalize(join(here, "dist", rest.join("/") || "index.html"));
  try {
    const body = readFileSync(file);
    response.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Content-Security-Policy": POLICIES[which] });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"}  ${what}`);
  if (!ok) failures.push(what);
};

async function open(which, path = "") {
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 1280, height: 800 } });
  // Sigma's WebGL layers do not keep what they drew once the frame is shown. Ask them to, in
  // this check only, so the drawn pixels can be counted afterwards.
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, options) {
      return getContext.call(this, type, /^webgl/.test(type) ? { ...options, preserveDrawingBuffer: true } : options);
    };
  });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${origin}/${which}/${path}`);
  return { page, errors };
}
const shot = async (page, name) => {
  // Sigma draws on the next animation frames.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150)))));
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const state = (page) => page.evaluate(() => ({ ...window.__cgv, positions: window.__cgv.positions() }));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

{
  const { page, errors } = await open("allowed");
  await page.waitForFunction(() => window.__cgv?.nodes > 0 && window.__cgv.positions().length > 0, null, { timeout: 15000 });
  await shot(page, "1-risk-dark");
  const first = await state(page);
  check(first.error === null, "the core loads and the graph resolves under script-src 'self' 'wasm-unsafe-eval'");
  check(first.positions.length === first.nodes && first.nodes > 0, `every node is on the canvas (${first.positions.length} of ${first.nodes})`);
  const pixels = await page.evaluate(() => {
    const canvas = document.querySelector("canvas.sigma-nodes");
    const copy = document.createElement("canvas");
    copy.width = canvas.width;
    copy.height = canvas.height;
    const context = copy.getContext("2d");
    context.drawImage(canvas, 0, 0);
    const data = context.getImageData(0, 0, copy.width, copy.height).data;
    let drawn = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) drawn++;
    return drawn;
  });
  check(pixels > 500, `the node layer has drawn pixels (${pixels})`);

  for (const [label, name] of [["Spec", "Restyled by hand"], ["Theme", "light"], ["Spec", "Derived from the class tree"], ["Spec", "Hide accounts with no score"]]) {
    await page.getByLabel(label, { exact: true }).selectOption(name);
    await shot(page, `2-${name.toLowerCase().replaceAll(" ", "-")}`);
    const now = await state(page);
    check(same(now.positions, first.positions), `changing ${label.toLowerCase()} to "${name}" moved no node`);
  }
  check((await state(page)).theme === "light", "the theme switch reached the resolver");

  await page.getByLabel(/^Layout/).selectOption("circular");
  await shot(page, "3-circular");
  const circular = await state(page);
  check(!same(circular.positions, first.positions) && circular.positions.length === first.positions.length, "changing the layout moved the nodes and kept all of them");
  await page.getByLabel(/^Layout/).selectOption("forceAtlas2");
  check(same((await state(page)).positions, first.positions), "changing the layout back put every node where it was");

  await page.getByLabel("Theme", { exact: true }).selectOption("dark");
  await page.getByLabel("Spec", { exact: true }).selectOption("Risk and large transfers");
  await page.getByLabel(/^Nodes/).selectOption("1500");
  await page.waitForFunction(() => window.__cgv?.nodes > 1000 && window.__cgv.positions().length > 1000, null, { timeout: 30000 });
  await shot(page, "4-1500-nodes");
  check((await state(page)).error === null, "a graph of about 1,500 nodes opens and draws");
  const legend = await page.locator('[aria-label="Graph legend"]').innerText();
  check(/Customer account\s+\d+/.test(legend) && /Unknown class\s+\d+/.test(legend) && /High risk/.test(legend), "the legend lists classes, unknown-class nodes and the rule that applied");

  // Not checks: how long the two things a user waits for take at the size the spec plans for.
  let started = Date.now();
  await page.getByLabel(/^Nodes/).selectOption("5000");
  await page.waitForFunction(() => window.__cgv?.nodes > 4000 && window.__cgv.positions().length > 4000, null, { timeout: 60000 });
  console.log(`info  opening and laying out about 5,000 nodes: ${Date.now() - started} ms`);
  const repaint = await page.evaluate(async () => {
    const select = document.querySelector('select[aria-label="Theme"]');
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    const times = [];
    for (const theme of ["light", "dark", "light", "dark"]) {
      const t0 = performance.now();
      select.value = theme;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await frame();
      await frame();
      times.push(Math.round(performance.now() - t0));
    }
    return times;
  });
  console.log(`info  repainting about 5,000 nodes on a theme change, to the second frame after it: ${repaint.join(", ")} ms`);
  await shot(page, "4-5000-nodes");

  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
  await page.close();
}
{
  const { page } = await open("refused");
  await page.waitForFunction(() => document.getElementById("status")?.textContent?.startsWith("Core failed to load"), null, { timeout: 15000 }).catch(() => {});
  const status = await page.locator("#status").innerText();
  check(status.startsWith("Core failed to load"), `without 'wasm-unsafe-eval' the page reports it: "${status.slice(0, 90)}…"`);
  await shot(page, "5-refused");
  await page.close();
}

// The live arena page, on a worker and then on the main thread.
for (const which of ["worker", "allowed"]) {
  const where = which === "worker" ? "on a worker" : "on the main thread";
  const { page, errors } = await open(which, "arena.html");
  const arena = () => page.evaluate(() => ({ ...window.__cgvArena, positions: window.__cgvArena.positions() }));
  const rest = (timeout = 30000) =>
    page.waitForFunction(() => window.__cgvArena?.settled && window.__cgvArena.nodes > 1, null, { timeout });
  const atRest = (list) => Object.fromEntries(list.map(([id, x, y]) => [id, [x, y]]));
  const moves = (before, after) =>
    Object.entries(after).filter(([id]) => before[id]).map(([id, [x, y]]) => Math.hypot(x - before[id][0], y - before[id][1]));
  const button = (name) => page.getByRole("button", { name, exact: true });
  /** After `ms`, waits until no node moves on screen any more, however slow the machine is. */
  const stands = async (ms) => {
    await page.waitForTimeout(ms);
    const places = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(JSON.stringify(window.__cgvArena.ids().map((id) => window.__cgvArena.screen(id))))))));
    for (let before = "", now = await places(), left = 50; now !== before && left > 0; left--) {
      await page.waitForTimeout(200);
      [before, now] = [now, await places()];
    }
  };

  await page.waitForFunction(() => window.__cgvArena?.nodes > 1, null, { timeout: 15000 });
  const early = atRest((await arena()).positions);
  await rest();
  const start = await arena();
  check(start.error === null, `${where}: the arena opens, starts from one bank, and comes to rest`);
  check(start.usingWorker === (which === "worker"), `${where}: the page reports where the arena runs`);
  check(start.positions.length === start.nodes, `${where}: every node is on the canvas (${start.positions.length} of ${start.nodes})`);
  check(Math.max(...moves(early, atRest(start.positions))) > 1, `${where}: the layout moved the nodes after they were drawn`);
  await shot(page, `6-arena-${which}-start`);

  // Expand a neighbour of the start node.
  const ids = await page.evaluate(() => window.__cgvArena.ids());
  const before = atRest(start.positions);
  const target = ids.find((id) => id.startsWith("urn:cgv:Party:id=person")) ?? ids[1];
  await page.evaluate((id) => window.__cgvArena.select(id), target);
  // Zoom in first. New nodes are placed around the old ones, which are held, so on screen the
  // old ones must not move at all: anything else is the camera jumping.
  await page.mouse.move(500, 400);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(700);
  await page.evaluate((watched) => {
    const from = window.__cgvArena.screen(watched);
    window.__cgvSway = 0;
    window.__cgvFrames = 0;
    const look = () => {
      const at = window.__cgvArena.screen(watched);
      if (at) window.__cgvSway = Math.max(window.__cgvSway, Math.hypot(at.x - from.x, at.y - from.y));
      window.__cgvFrames++;
      window.__cgvLook = requestAnimationFrame(look);
    };
    look();
  }, target);
  await button("Expand").click();
  await page.waitForFunction((n) => window.__cgvArena.nodes > n, start.nodes, { timeout: 10000 });
  await rest();
  const [sway, frames] = await page.evaluate(() => {
    cancelAnimationFrame(window.__cgvLook);
    return [window.__cgvSway, window.__cgvFrames];
  });
  check(frames > 10 && sway < 1, `${where}: zoomed in, the picture held still while new nodes were laid out (${sway.toFixed(2)} px over ${frames} frames)`);
  await button("Fit to screen").click();
  const expanded = await arena();
  const shift = moves(before, atRest(expanded.positions));
  const span = Math.max(...Object.values(before).map(([x, y]) => Math.hypot(x, y)));
  check(expanded.nodes > start.nodes && Object.keys(before).every((id) => expanded.positions.some(([p]) => p === id)), `${where}: expanding a node added ${expanded.nodes - start.nodes} nodes and kept the others`);
  console.log(`info  ${where}: after the expand, nodes already shown moved at most ${Math.max(...shift).toFixed(1)} (median ${shift.sort((a, b) => a - b)[Math.floor(shift.length / 2)].toFixed(1)}); the layout spans ${span.toFixed(0)}`);
  check(expanded.canUndo && !expanded.canRedo, `${where}: the expand can be undone`);
  await shot(page, `7-arena-${which}-expanded`);

  // The middle of a node is one plain colour, unless an icon is on it.
  const inkOf = (id) => page.evaluate((id) => {
    const canvas = document.querySelector("canvas.sigma-nodes");
    const box = canvas.getBoundingClientRect();
    const at = window.__cgvArena.screen(id);
    const copy = document.createElement("canvas");
    copy.width = copy.height = 13;
    const scale = canvas.width / box.width;
    const context = copy.getContext("2d");
    context.drawImage(canvas, (at.x - box.left) * scale - 6, (at.y - box.top) * scale - 6, 13, 13, 0, 0, 13, 13);
    const seen = new Map();
    const data = context.getImageData(0, 0, 13, 13).data;
    for (let i = 0; i < data.length; i += 4) seen.set(data.slice(i, i + 4).join(), (seen.get(data.slice(i, i + 4).join()) ?? 0) + 1);
    return 1 - Math.max(...seen.values()) / 169;
  }, id);
  const inks = [await inkOf(target), await inkOf(ids.find((id) => /bank/i.test(id)) ?? ids[0])];
  check(inks.every((ink) => ink > 0.5), `${where}: a person and a bank have an icon (${inks.map((ink) => Math.round(ink * 100)).join("% and ")}% of the middle is not the plain colour)`);

  // A tap on a node fades the rest only while the finger is down.
  const canvasShot = async () => (await page.locator("main").screenshot()).toString("base64");
  await page.evaluate((id) => window.__cgvArena.select(id), target);
  await page.waitForTimeout(500);
  const untouched = await canvasShot();
  const finger = await page.evaluate((id) => window.__cgvArena.screen(id), target);
  await page.touchscreen.tap(finger.x, finger.y);
  await page.waitForTimeout(500);
  check((await canvasShot()) === untouched, `${where}: a tap on the selected node leaves nothing faded`);

  // Light and dark mode repaint and move nothing.
  await page.getByRole("button", { name: /^Switch to (light|dark) mode$/ }).click();
  await shot(page, `7-arena-${which}-other-mode`);
  // Layout frames carry 32-bit numbers and a repaint rounds to four places, hence not exactly zero.
  const repainted = Math.max(...moves(atRest(expanded.positions), atRest((await arena()).positions)));
  check(repainted < 0.001, `${where}: switching between light and dark moved no node`);

  // A click that shifts by a pixel is still a click.
  const clicked = await page.evaluate((id) => window.__cgvArena.screen(id), target);
  await page.mouse.move(clicked.x, clicked.y);
  await page.mouse.down();
  await page.mouse.move(clicked.x + 1, clicked.y + 1);
  await page.mouse.up();
  await page.waitForTimeout(200);
  check((await arena()).pinned.length === 0, `${where}: a click that shifts by a pixel pins nothing`);

  // Drag a node: it is pinned where it was let go.
  const dragged = ids.find((id) => id !== target) ?? ids[0];
  const from = await page.evaluate((id) => window.__cgvArena.screen(id), dragged);
  const picked = atRest((await arena()).positions)[dragged];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let step = 1; step <= 8; step++) await page.mouse.move(from.x + step * 15, from.y + step * 10);
  await page.mouse.up();
  await page.waitForFunction((id) => window.__cgvArena.pinned.includes(id), dragged, { timeout: 10000 });
  const dropped = atRest((await arena()).positions)[dragged];
  await rest();
  const held = atRest((await arena()).positions)[dragged];
  // The view rescales as the other nodes move, so compare graph positions, not pixels.
  check(
    Math.hypot(dropped[0] - picked[0], dropped[1] - picked[1]) > 1 && held[0] === dropped[0] && held[1] === dropped[1],
    `${where}: a dragged node is pinned where it was let go and stays there while the rest move`,
  );
  await shot(page, `8-arena-${which}-pinned`);

  // Undo the pin: the node goes back and is free again.
  await button("Undo").click();
  await page.waitForFunction((id) => !window.__cgvArena.pinned.includes(id), dragged, { timeout: 10000 });
  await rest();
  const unpinned = atRest((await arena()).positions)[dragged];
  check(Math.hypot(unpinned[0] - dropped[0], unpinned[1] - dropped[1]) > 1, `${where}: undoing the pin frees the node and moves it back`);

  // Collapse, undo, redo.
  await page.evaluate((id) => window.__cgvArena.select(id), target);
  const full = (await arena()).nodes;
  await button("Collapse").click();
  await page.waitForFunction((n) => window.__cgvArena.nodes < n, full, { timeout: 10000 });
  const collapsed = (await arena()).nodes;
  await page.keyboard.press("Control+z");
  await page.waitForFunction((n) => window.__cgvArena.nodes === n, full, { timeout: 10000 });
  await page.keyboard.press("Control+Shift+z");
  await page.waitForFunction((n) => window.__cgvArena.nodes === n, collapsed, { timeout: 10000 });
  check(collapsed < full, `${where}: collapse removed ${full - collapsed} nodes, Ctrl+Z brought them back, Ctrl+Shift+Z took them away again`);

  // Undo everything, the first expand included, then redo that one.
  while ((await arena()).canUndo) {
    await button("Undo").click();
    await page.waitForTimeout(50);
  }
  await page.waitForFunction(() => window.__cgvArena.nodes === 0, null, { timeout: 10000 });
  await button("Redo").click();
  await page.waitForFunction((n) => window.__cgvArena.nodes === n, start.nodes, { timeout: 10000 });
  await rest();
  check((await arena()).error === null, `${where}: undoing every change empties the arena, and redo brings back the first ${start.nodes} nodes`);

  // Every layout moves the graph into its shape, and the force layout runs again after them.
  const shapeOf = {
    radial: (at) => at.length > 0,
    circular: (at) => new Set(at.map(([x, y]) => Math.round(Math.hypot(x, y)))).size <= 2,
    grid: (at) => new Set(at.map(([x]) => Math.round(x))).size === Math.ceil(Math.sqrt(at.length)),
    layeredDag: (at) => new Set(at.map(([, y]) => Math.round(y))).size < at.length / 3,
    random: (at) => at.length > 0,
    barnesHut: (at) => at.length > 0,
  };
  const wrong = [];
  for (const [layout, fits] of Object.entries(shapeOf)) {
    const was = atRest((await arena()).positions);
    await page.getByLabel(/^Layout/).selectOption(layout);
    await page.waitForFunction(() => !window.__cgvArena.settled, null, { timeout: 10000 });
    await rest();
    const now = await arena();
    if (now.error || Math.max(...moves(was, atRest(now.positions))) < 1 || !fits(Object.values(atRest(now.positions)))) wrong.push(layout);
    await shot(page, `9-arena-${which}-${layout}`);
  }
  check(wrong.length === 0, `${where}: every layout rearranges the graph${wrong.length ? `, but not ${wrong.join(", ")}` : ""}`);

  // A choice of layout or style is undone in its turn, before older changes to the graph.
  const layoutNow = () => page.locator(".toolbar select").inputValue();
  await page.getByText("Settings", { exact: true }).click();
  await page.getByLabel(/^Layout/).selectOption("barnesHut");
  await rest();
  const forced = await arena();
  await page.getByLabel(/^Layout/).selectOption("grid");
  await page.waitForFunction(() => !window.__cgvArena.settled, null, { timeout: 10000 });
  await rest();
  const gridded = await arena();
  await page.getByRole("combobox", { name: "Theme" }).selectOption("Restyled by hand");
  await button("Undo").click();
  await page.waitForFunction(() => document.querySelector(".theme select").value === "accounts", null, { timeout: 5000 });
  await rest();
  const styleBack = await arena();
  check((await layoutNow()) === "grid" && styleBack.nodes === forced.nodes && Math.max(...moves(atRest(gridded.positions), atRest(styleBack.positions))) < 0.001, `${where}: undo takes back a change of style and nothing else`);
  await button("Undo").click();
  await page.waitForFunction(() => document.querySelector(".toolbar select").value === "barnesHut", null, { timeout: 5000 });
  await page.waitForTimeout(300);
  await rest();
  const layoutBack = await arena();
  const off = Math.max(...moves(atRest(forced.positions), atRest(layoutBack.positions)));
  check(layoutBack.nodes === forced.nodes && off < 0.001, `${where}: undo takes back a change of layout and puts every node where it was (${off.toFixed(4)} off)`);
  await button("Redo").click();
  await page.waitForFunction(() => document.querySelector(".toolbar select").value === "grid", null, { timeout: 5000 });
  await page.waitForTimeout(300);
  await rest();
  check(Math.max(...moves(atRest(gridded.positions), atRest((await arena()).positions))) < 0.001, `${where}: redo brings the layout back`);
  await button("Redo").click();
  await page.waitForFunction(() => document.querySelector(".theme select").value === "restyled", null, { timeout: 5000 });
  await page.waitForTimeout(700);
  await rest();
  check(Math.max(...moves(atRest(gridded.positions), atRest((await arena()).positions))) < 0.001, `${where}: redoing the change of style moves no node`);
  await button("Undo").click();
  await page.waitForFunction(() => document.querySelector(".theme select").value === "accounts", null, { timeout: 5000 });
  await button("Undo").click();
  await page.waitForFunction(() => document.querySelector(".toolbar select").value === "barnesHut", null, { timeout: 5000 });
  await page.waitForTimeout(300);
  await rest();

  // Both settings changed at once and in quick succession, then a choice made while an undo is
  // still on its way.
  const pick = (choices) => page.evaluate(async (list) => {
    for (const [where, value, undo] of list) {
      if (undo) window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }));
      const select = document.querySelector(where);
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      if (!undo) await new Promise((r) => setTimeout(r, 5));
    }
  }, choices);
  const calm = atRest((await arena()).positions);
  await pick([[".theme select", "restyled"], [".toolbar select", "grid"]]);
  await page.waitForTimeout(700);
  await rest();
  await button("Undo").click();
  await page.waitForTimeout(700);
  await rest();
  const quick = Math.max(...moves(calm, atRest((await arena()).positions)));
  check((await layoutNow()) === "barnesHut" && quick < 0.001, `${where}: a layout chosen right after a style is undone to where the nodes were (${quick.toFixed(4)} off)`);
  await page.getByLabel(/^Layout/).selectOption("circular");
  await page.waitForTimeout(700);
  await rest();
  await pick([[".toolbar select", "grid", true]]);
  await page.waitForTimeout(700);
  await rest();
  const chosen = await layoutNow();
  await button("Undo").click();
  await page.waitForTimeout(700);
  await rest();
  check(chosen === "grid" && (await layoutNow()) === "barnesHut", `${where}: a layout chosen while an undo is on its way stands, and is undone in turn (${chosen}, ${await layoutNow()})`);
  await button("Undo").click();
  await page.waitForFunction(() => document.querySelector(".theme select").value === "accounts", null, { timeout: 5000 });
  await rest();

  // Undo and redo in one go leave the settings as they were; the next choice is
  // still recorded, even if it is the one that was just undone.
  await page.evaluate(() => {
    for (const shiftKey of [false, true]) window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, shiftKey }));
  });
  await page.getByLabel(/^Layout/).selectOption("random");
  await page.waitForTimeout(700);
  await rest();
  await page.getByLabel(/^Layout/).selectOption("circular");
  await page.waitForTimeout(700);
  await rest();
  const steps = [];
  for (let i = 0; i < 2; i++) {
    await button("Undo").click();
    await page.waitForTimeout(300);
    steps.push(await layoutNow());
  }
  await rest();
  check(same(steps, ["random", "barnesHut"]), `${where}: after a quick undo and redo, each new layout is undone in turn (${steps.join(", ")})`);

  // The right-click menu.
  const menu = page.getByRole("menu");
  const item = (name) => menu.getByRole("menuitem", { name, exact: true });
  const screenOf = (id) => page.evaluate((i) => window.__cgvArena.screen(i), id);
  await button("Fit to screen").click();
  await page.waitForTimeout(200);
  const account = (await page.evaluate(() => window.__cgvArena.ids())).find((id) => id.startsWith("urn:cgv:Account:"));
  const spot = await screenOf(account);
  await page.mouse.click(spot.x, spot.y, { button: "right" });
  const listed = await menu.getByRole("menuitem").allInnerTexts();
  check(["Expand", "Collapse", "Pin", "Expand Held at", "Find accounts with same owner"].every((name) => listed.includes(name)) && !listed.includes("Follow transfers onward"),
    `${where}: a right-click on an account lists its commands, relationships and actions (${listed.join(", ")})`);
  await shot(page, `10-arena-${which}-menu-node`);
  await page.keyboard.press("p");
  await page.keyboard.press("Enter");
  await page.waitForFunction((id) => window.__cgvArena.pinned.includes(id), account, { timeout: 5000 });
  check((await menu.count()) === 0, `${where}: the keyboard chooses a command, and the menu closes`);
  await rest();

  // The middle of an edge, away from every node and every other edge's ends.
  const line = await page.evaluate(() => {
    const ids = window.__cgvArena.ids().map((id) => window.__cgvArena.screen(id)).filter(Boolean);
    for (const edge of window.__cgvArena.edgeEnds()) {
      const [a, b] = [window.__cgvArena.screen(edge.source), window.__cgvArena.screen(edge.target)];
      if (!a || !b) continue;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (ids.every((p) => Math.hypot(p.x - mid.x, p.y - mid.y) > 25)) return { ...mid, along: Math.atan2(b.y - a.y, b.x - a.x) };
    }
    return null;
  });
  // Three pixels beside the line, which itself is about one wide.
  await page.mouse.click(line.x - Math.sin(line.along) * 3, line.y + Math.cos(line.along) * 3, { button: "right" });
  const onEdge = await menu.getByRole("menuitem").allInnerTexts();
  check(onEdge.filter((name) => name.startsWith("Go to ")).length === 2 && !onEdge.includes("Pin"), `${where}: a right-click beside an edge opens the edge's menu (${await menu.getAttribute("aria-label")})`);
  await shot(page, `10-arena-${which}-menu-edge`);
  await page.keyboard.press("Escape");
  check((await menu.count()) === 0, `${where}: Escape closes the menu`);

  const stage = await page.locator(".canvas").boundingBox();
  const corner = { x: stage.x + stage.width - 4, y: stage.y + stage.height - 4 };
  await page.mouse.click(corner.x, corner.y, { button: "right" });
  const inside = await menu.boundingBox();
  check((await item("Fit to screen").count()) === 1 && inside.x + inside.width <= 1280 && inside.y + inside.height <= 800, `${where}: a right-click on the empty canvas opens its menu, inside the window`);
  const radio = (name) => menu.getByRole("menuitemradio", { name, exact: true });
  const wasLayout = await layoutNow();
  const offered = await menu.getByRole("menuitemradio").allInnerTexts();
  const inToolbar = await page.locator(".toolbar select option").allInnerTexts();
  const ticked = await menu.locator('[aria-checked="true"]').innerText();
  await shot(page, `10-arena-${which}-menu-canvas`);
  await radio("Grid").click();
  await rest();
  const nowLayout = await layoutNow();
  check(same(offered, inToolbar) && ticked === (await page.locator(`.toolbar select option[value="${wasLayout}"]`).innerText()) && nowLayout === "grid", `${where}: the canvas menu offers the toolbar's layouts, ticks the one in use (${ticked}), and applies another`);
  await button("Undo").click();
  await page.waitForFunction((name) => document.querySelector(".toolbar select").value === name, wasLayout, { timeout: 5000 }).catch(() => {});
  await rest();
  await stands(700);
  check((await layoutNow()) === wasLayout, `${where}: a layout chosen from the menu is undone`);
  await page.mouse.click(corner.x, corner.y, { button: "right" });
  await page.mouse.click(stage.x + 5, stage.y + 5);
  check((await menu.count()) === 0, `${where}: a click elsewhere closes the menu`);

  // Ctrl-click on a Mac holds the main button: moving before letting go must not pan.
  const still = await screenOf(account);
  await page.keyboard.down("Control");
  await page.mouse.move(still.x, still.y);
  await page.mouse.down();
  await page.evaluate(({ x, y }) => document.elementFromPoint(x, y).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, ctrlKey: true, clientX: x, clientY: y })), still);
  await page.mouse.move(still.x + 60, still.y - 40, { steps: 4 });
  const opened = await menu.count();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);
  const after = await screenOf(account);
  check(opened === 1 && Math.hypot(after.x - still.x, after.y - still.y) < 1, `${where}: a press that opened a menu does not pan`);
  await page.keyboard.press("Escape");

  // A finger held on the empty canvas keeps the selection. It is lifted like a tap.
  const picked2 = await page.getByLabel("Node", { exact: true }).innerText();

  // A finger held on a node.
  const touch = await page.context().newCDPSession(page);
  const held2 = await screenOf(account);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: held2.x, y: held2.y }] });
  await page.waitForTimeout(700);
  const byTouch = await item("Unpin").count();
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(200);
  await page.keyboard.press("Escape");
  // Not right beside the panel's border, which a finger near it takes hold of.
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: corner.x - 30, y: corner.y }] });
  await page.waitForTimeout(700);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(200);
  check((await page.getByLabel("Node", { exact: true }).innerText()) === picked2 && (await item("Fit to screen").count()) === 1, `${where}: a long press on the canvas keeps the selection`);
  await page.keyboard.press("Escape");
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: held2.x, y: held2.y }] });
  await page.waitForTimeout(700);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(200);
  check(byTouch === 1 && (await menu.count()) === 1, `${where}: a long press opens the menu, and it stays when the finger lifts`);
  const several = (await arena()).nodes;
  await item("Remove from view").click();
  await page.waitForFunction((n) => window.__cgvArena.nodes === n - 1, several, { timeout: 5000 });
  await button("Undo").click();
  await page.waitForFunction((n) => window.__cgvArena.nodes === n, several, { timeout: 5000 });
  await button("Undo").click();
  await page.waitForFunction(() => window.__cgvArena.pinned.length === 0, null, { timeout: 5000 });
  check(true, `${where}: removing a node from the menu is undone, and so is the pin before it`);
  await rest();

  // Several nodes: Shift-clicks in quick succession, a box, and one command for all of them.
  await button("Fit to screen").click();
  await page.waitForTimeout(300);
  const chosenNow = () => page.evaluate(() => window.__cgvArena.selected);
  const trio = (await page.evaluate(() => window.__cgvArena.ids())).filter((id) => id.startsWith("urn:cgv:Account:")).slice(0, 3);
  const spots = await Promise.all(trio.map(screenOf));
  const bank = (await page.evaluate(() => window.__cgvArena.ids())).find((id) => id.includes("bank-"));
  const bankAt = await screenOf(bank);
  await page.mouse.click(spots[0].x, spots[0].y);
  await page.keyboard.down("Shift");
  await page.mouse.click(spots[1].x, spots[1].y);
  await page.mouse.click(spots[2].x, spots[2].y);
  await page.keyboard.up("Shift");
  await page.waitForTimeout(400);
  const bankStill = await screenOf(bank);
  check(same((await chosenNow()).sort(), [...trio].sort()) && Math.hypot(bankStill.x - bankAt.x, bankStill.y - bankAt.y) < 1, `${where}: quick Shift-clicks select several nodes and do not zoom`);
  await shot(page, `11-arena-${which}-several`);
  await page.mouse.click(spots[1].x, spots[1].y, { button: "right" });
  const shared = await menu.getByRole("menuitem").allInnerTexts();
  check(shared.includes("Expand Owned by") && !shared.includes("Collapse") && (await menu.getAttribute("aria-label")) === "3 nodes", `${where}: a right-click on one of them opens a menu for all (${shared.join(", ")})`);
  await shot(page, `11-arena-${which}-several-menu`);
  await item("Pin").click();
  await page.waitForFunction(() => window.__cgvArena.pinned.length === 3, null, { timeout: 5000 });
  await rest();
  await button("Undo").click();
  await page.waitForFunction(() => window.__cgvArena.pinned.length === 0, null, { timeout: 5000 });
  check((await chosenNow()).length === 3, `${where}: pinning three nodes is one step to undo`);
  await rest();
  await page.keyboard.press("Escape");
  check((await chosenNow()).length === 0, `${where}: Escape clears the selection`);
  await page.keyboard.press("ControlOrMeta+a");
  await page.waitForFunction(() => window.__cgvArena.selected.length === window.__cgvArena.nodes, null, { timeout: 5000 }).catch(() => {});
  const marked = await page.evaluate(() => String(window.getSelection()));
  check((await chosenNow()).length === (await arena()).nodes && marked === "", `${where}: Ctrl+A selects every node, and no text of the page`);
  await page.getByRole("combobox", { name: "Theme" }).selectOption("Hide accounts with no score");
  const drawn = () => page.evaluate(() => window.__cgvArena.ids().filter((id) => window.__cgvArena.screen(id)).sort());
  await page.waitForFunction(() => window.__cgvArena.ids().some((id) => !window.__cgvArena.screen(id)), null, { timeout: 5000 }).catch(() => {});
  await page.locator("h1").click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+a");
  await page.waitForTimeout(200);
  const [seen, all] = [await drawn(), (await arena()).nodes];
  check(seen.length < all && same((await chosenNow()).sort(), seen), `${where}: Ctrl+A leaves out the ${all - seen.length} nodes that the style hides`);
  await button("Undo").click();
  await page.waitForFunction(() => window.__cgvArena.ids().every((id) => window.__cgvArena.screen(id)), null, { timeout: 5000 });
  await rest();
  await page.keyboard.press("Escape");
  // The box is drawn where it is even if nothing around the canvas is positioned, as in most pages.
  await page.addStyleTag({ content: ".canvas, .stage { position: static !important }" });
  // A box over the left half of the canvas, from an empty corner to the middle of the bottom edge.
  const area = await page.locator(".canvas").boundingBox();
  const middle = area.x + area.width / 2;
  await page.waitForTimeout(800); // The view follows the layout for a moment after it rests.
  const before2 = await screenOf(bank);
  await page.keyboard.down("Shift");
  await page.mouse.move(area.x + 3, area.y + 3);
  await page.mouse.down();
  await page.mouse.move(middle, area.y + area.height - 3, { steps: 6 });
  await shot(page, `11-arena-${which}-box`);
  const outline = await page.evaluate(() => {
    const { left, top } = document.querySelector('.canvas div[style*="color-mix"]').getBoundingClientRect();
    return { left, top };
  });
  check(Math.hypot(outline.left - area.x - 3, outline.top - area.y - 3) < 1.5, `${where}: the box is drawn from where it was started`);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  const boxed = await chosenNow();
  // Again at once, and given up with Escape: nothing changes, and it is not a double click.
  await page.keyboard.down("Shift");
  await page.mouse.move(area.x + 3, area.y + 3);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width - 3, area.y + area.height - 3, { steps: 4 });
  const outlines = () => page.evaluate(() => document.querySelectorAll('.canvas div[style*="color-mix"]').length);
  const during = await outlines();
  await page.keyboard.press("Escape");
  const cleared = await outlines();
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await page.waitForTimeout(400);
  check(during === 1 && cleared === 0 && same(await chosenNow(), boxed), `${where}: Escape gives up a box and keeps the selection`);
  const left = await page.evaluate((x) => window.__cgvArena.ids().filter((id) => window.__cgvArena.screen(id).x <= x), middle);
  const after2 = await screenOf(bank);
  check(boxed.length > 1 && same([...boxed].sort(), left.sort()) && Math.hypot(after2.x - before2.x, after2.y - before2.y) < 1 && (await page.evaluate(() => String(getSelection()))) === "",
    `${where}: Shift and a drag select the ${boxed.length} nodes in the box, without panning`);
  // A release that never came, as when a dialog opens during the drag: no box, and no jump.
  const steady = await screenOf(bank);
  await page.keyboard.down("Shift");
  await page.mouse.move(area.x + 3, area.y + 3);
  await page.mouse.down();
  await page.mouse.move(area.x + 300, area.y + 200, { steps: 4 });
  await page.evaluate(() => window.addEventListener("mouseup", (event) => event.stopImmediatePropagation(), { capture: true, once: true }));
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await page.mouse.move(area.x + 310, area.y + 210, { steps: 3 });
  await page.waitForTimeout(300);
  const settledAfter = await screenOf(bank);
  check((await outlines()) === 0 && same(await chosenNow(), boxed) && Math.hypot(settledAfter.x - steady.x, settledAfter.y - steady.y) < 1, `${where}: a box whose release was lost goes away, and the view stays`);
  // Dragging one of them moves that one and keeps the selection.
  const one = boxed.find((id) => id.startsWith("urn:cgv:Account:"));
  const grip = await screenOf(one);
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x + 30, grip.y + 20, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction((id) => window.__cgvArena.pinned.includes(id), one, { timeout: 5000 });
  check((await chosenNow()).length === boxed.length, `${where}: dragging one of them keeps the selection`);
  await button("Undo").click();
  await page.waitForFunction(() => window.__cgvArena.pinned.length === 0, null, { timeout: 5000 });
  await rest();
  await page.keyboard.press("Escape");

  // A layout chosen while the last one is still running, with a new style on its way: undo goes
  // back to about where the nodes were, not to the new layout.
  await page.getByRole("button", { name: /^Add all/ }).click();
  await page.waitForFunction(() => window.__cgvArena.nodes > 250, null, { timeout: 15000 });
  await page.waitForTimeout(100);
  // Both are read in the page, frame by frame: the run goes on between two calls from here.
  const midway = atRest(await page.evaluate(async () => {
    const set = (where, value) => {
      const select = document.querySelector(where);
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    set(".theme select", "restyled");
    await new Promise((r) => setTimeout(r, 5));
    const at = window.__cgvArena.positions();
    set(".toolbar select", "grid");
    return at;
  }));
  await page.waitForTimeout(1000);
  await rest();
  const inGrid = atRest((await arena()).positions);
  const restored = atRest(await page.evaluate(async () => {
    const text = () => JSON.stringify(window.__cgvArena.positions());
    const was = text();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }));
    for (let i = 0; i < 300 && text() === was; i++) await new Promise((r) => requestAnimationFrame(r));
    return window.__cgvArena.positions();
  }));
  await page.waitForFunction(() => document.querySelector(".toolbar select").value === "barnesHut", null, { timeout: 5000 });
  const mean = (list) => list.reduce((sum, d) => sum + d, 0) / list.length;
  const [toMidway, toGrid] = [mean(moves(midway, restored)), mean(moves(inGrid, restored))];
  check(toMidway * 2 < toGrid, `${where}: undoing a layout chosen in the middle of a run goes back to that run (${toMidway.toFixed(0)} from it, ${toGrid.toFixed(0)} from the grid)`);
  await button("Undo").click();
  await page.waitForFunction(() => document.querySelector(".theme select").value === "accounts", null, { timeout: 5000 });
  await button("Undo").click();
  await page.waitForFunction((n) => window.__cgvArena.nodes === n, several, { timeout: 5000 });
  await rest();

  // Everything at once: time to rest.
  const t0 = Date.now();
  await page.getByLabel("Ticks per frame").selectOption("3");
  await page.getByRole("button", { name: /^Add all/ }).click();
  await page.waitForFunction(() => window.__cgvArena.nodes > 250, null, { timeout: 15000 });
  await rest(60000);
  console.log(`info  ${where}: adding the rest (${(await arena()).nodes} nodes) and laying them out to rest: ${Date.now() - t0} ms`);
  await shot(page, `9-arena-${which}-all`);

  // A click on an edge selects it; its details name its ends and its source.
  await page.evaluate(() => window.__cgvArena.select(null));
  await button("Fit to screen").click();
  await page.waitForTimeout(300);
  const onLine = await page.evaluate(() => {
    const canvas = document.querySelector(".canvas").getBoundingClientRect();
    const nodes = window.__cgvArena.ids().map((id) => window.__cgvArena.screen(id)).filter(Boolean);
    const lines = window.__cgvArena.edgeList().map((edge) => ({ ...edge, from: window.__cgvArena.screen(edge.source), to: window.__cgvArena.screen(edge.target), at: window.__cgvArena.edgeMiddle(edge.id) }));
    const away = (p, { from, to }) => {
      const [dx, dy] = [to.x - from.x, to.y - from.y];
      const t = Math.min(1, Math.max(0, ((p.x - from.x) * dx + (p.y - from.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(p.x - from.x - t * dx, p.y - from.y - t * dy);
    };
    // The middle of a line that is clear of every node and of every other line.
    const clear = lines.map((line) => ({
      ...line,
      room: Math.min(...nodes.map((node) => Math.hypot(node.x - line.at.x, node.y - line.at.y) - 14), ...lines.filter((other) => other.id !== line.id).map((other) => away(line.at, other))),
    })).filter(({ at }) => at.x > canvas.left && at.x < canvas.right && at.y > canvas.top && at.y < canvas.bottom);
    return clear.sort((a, b) => b.room - a.room)[0];
  });
  await page.mouse.click(onLine.at.x, onLine.at.y + 2);
  await page.waitForTimeout(200);
  const panel = page.getByLabel("Edge", { exact: true });
  check((await arena()).selectedEdge === onLine.id && (await arena()).selected.length === 0, `${where}: a click beside an edge selects it (${onLine.id}, ${onLine.room.toFixed(0)} px of room)`);
  // However small the graph is drawn, the selected edge stands out, and it does not swell with the zoom.
  // Measured over 30 px: the line's middle is at least 26 px from a node's.
  const lineWidth = () => page.evaluate(({ at, id, source, target }) => {
    const layer = document.querySelector("canvas.sigma-edges");
    const box = layer.getBoundingClientRect();
    const middle = window.__cgvArena.edgeMiddle(id) ?? at;
    const scale = layer.width / box.width;
    const copy = Object.assign(document.createElement("canvas"), { width: 30 * scale, height: 30 * scale });
    const context = copy.getContext("2d");
    context.drawImage(layer, (middle.x - box.left - 15) * scale, (middle.y - box.top - 15) * scale, 30 * scale, 30 * scale, 0, 0, 30 * scale, 30 * scale);
    const { data } = context.getImageData(0, 0, copy.width, copy.height);
    let own = 0;
    // The selection's colour in dark or light: lime or teal. No other line in the demo has either.
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 60 && ((data[i] > 170 && data[i + 1] > 230 && data[i + 2] < 180) || (data[i] < 20 && data[i + 1] > 75 && data[i + 1] < 100 && data[i + 2] > 95 && data[i + 2] < 125))) own++;
    const [from, to] = [window.__cgvArena.screen(source), window.__cgvArena.screen(target)];
    const [dx, dy] = [Math.abs(to.x - from.x), Math.abs(to.y - from.y)];
    return ((own / scale ** 2) * Math.max(dx, dy)) / Math.hypot(dx, dy) / 30;
  }, onLine);
  const far = await lineWidth();
  await page.mouse.move(onLine.at.x, onLine.at.y);
  await page.mouse.wheel(0, -400);
  await stands(500);
  const near = await lineWidth();
  await button("Fit to screen").click();
  await page.waitForTimeout(300);
  check(far > 2.2 && far < 6 && near > 2.2 && near < 6, `${where}: the selected edge is wide enough to see, and stays so when zoomed in (${far.toFixed(1)} and ${near.toFixed(1)} px)`);
  const said = await panel.innerText();
  check(/From\s/.test(said) && /To\s/.test(said) && said.includes(onLine.id), `${where}: its details name its ends`);
  await shot(page, `10-arena-${which}-edge`);
  await panel.locator("dd button").first().click();
  await page.waitForFunction((id) => window.__cgvArena.selected[0] === id, onLine.source, { timeout: 5000 }).catch(() => {});
  check(same((await arena()).selected, [onLine.source]) && (await arena()).selectedEdge === null, `${where}: an end of it can be selected from there`);

  // A node's sources open to the query that was run.
  const scored = await page.evaluate(() => window.__cgvArena.ids().find((id) => id === "urn:cgv:Account:id=1005") ?? window.__cgvArena.ids().find((id) => id.startsWith("urn:cgv:Account")));
  await page.evaluate((id) => window.__cgvArena.select(id), scored);
  const sources = page.getByLabel("Sources", { exact: true });
  const sql = sources.locator("details", { hasText: "FROM account" });
  const closed = await sql.locator("pre").isVisible();
  await sql.locator("summary").click();
  check(!closed && (await sql.locator("pre").innerText()).includes("WHERE account_no = 1005") && (await sql.locator("summary").innerText()) === "SQL", `${where}: a node's source opens to its SQL`);
  check((await sources.innerText()).includes("Withheld by policy"), `${where}: a withheld source is listed without its name`);
  await shot(page, `11-arena-${which}-sources`);
  // Another that two queries are behind. An account without a score has one.
  let ran = [];
  for (const id of await page.evaluate(() => window.__cgvArena.ids().filter((each) => each.startsWith("urn:cgv:Account")))) {
    await page.evaluate((each) => window.__cgvArena.select(each), id);
    await page.locator(".inspector").getByText(id, { exact: true }).waitFor();
    ran = await sources.locator("li > div > div").allInnerTexts();
    if (ran.includes("2. Risk score")) break;
  }
  check(ran.some((text) => /^1\. Owned by \S.*; Held at \S.*; Name$/.test(text)) && ran.includes("2. Risk score"), `${where}: of a node's queries, each says what it gave: ${JSON.stringify(ran)}`);
  await page.evaluate((id) => window.__cgvArena.select(id), scored);

  // What the result leaves out is said, undone with the result, and moves nothing.
  const banner = page.getByLabel("Result status", { exact: true });
  const settledNow = atRest((await arena()).positions);
  check((await banner.count()) === 0, `${where}: a whole result has no banner`);
  const result = page.getByLabel(/^Result(?! status)/);
  for (const [label, words, role] of [["Partial", "No answer from ledger", "status"], ["Withheld", "2 sources withheld by policy", "status"], ["Stale", "Out of date: crm (2026-11-30)", "status"], ["Refused", "No connected source holds transfers before 2020.", "alert"]]) {
    await result.selectOption({ label });
    await banner.getByText(words).waitFor({ timeout: 5000 }).catch(() => {});
    check((await banner.getByRole("alert").count()) === (role === "alert" ? 1 : 0) && (await banner.innerText()).trim() === words, `${where}: ${label.toLowerCase()}: "${words}"`);
    await shot(page, `12-arena-${which}-${label.toLowerCase()}`);
  }
  await button("Undo").click();
  await banner.getByText("Out of date").waitFor({ timeout: 5000 }).catch(() => {});
  check((await banner.innerText()).startsWith("Out of date"), `${where}: undo brings back the result before, with its banner`);
  for (let i = 0; i < 3; i++) {
    const was = await banner.innerText();
    await button("Undo").click();
    await page.waitForFunction((text) => document.querySelector('[aria-label="Result status"]')?.innerText !== text, was, { timeout: 5000 });
  }
  check((await banner.count()) === 0, `${where}: undoing the first of them takes the banner away`);
  await rest();
  check(Math.max(...moves(settledNow, atRest((await arena()).positions))) < 0.001, `${where}: none of that moved a node`);

  // Take them all away again. Sigma reads the whole graph for each drop it sees.
  const t1 = Date.now();
  await button("Undo").click();
  await page.waitForFunction((n) => window.__cgvArena.nodes === n && window.__cgvArena.positions().length === n, start.nodes, { timeout: 15000 });
  const took = Date.now() - t1;
  check(took < 2000, `${where}: undoing that took ${took} ms`);
  // The nodes left were added at different times; a repaint must not swap them.
  await rest();
  const settledAt = atRest((await arena()).positions);
  await page.getByRole("button", { name: /^Switch to (light|dark) mode$/ }).click();
  await page.waitForTimeout(300);
  check(Math.max(...moves(settledAt, atRest((await arena()).positions))) < 0.001, `${where}: a theme change after that moved no node`);

  // Under a policy without worker-src blob:, the browser reports the refused worker; the arena
  // then runs on the main thread, which is what this pass checks.
  const unexpected = errors.filter((text) => !(which === "allowed" && /Creating a worker from 'blob:/.test(text)));
  check(unexpected.length === 0, `${where}: no console errors${unexpected.length ? `: ${unexpected.slice(0, 3).join(" | ")}` : ""}`);
  await page.close();
}

{
  const { page } = await open("worker", "arena.html?live");
  const now = () => page.evaluate(() => ({ nodes: window.__cgvArena.nodes, edges: window.__cgvArena.edges, canRedo: window.__cgvArena.canRedo }));
  const reach = (nodes) => page.waitForFunction((n) => window.__cgvArena?.nodes === n && window.__cgvArena.settled, nodes, { timeout: 15000 }).then(() => true, () => false);
  const expand = page.getByRole("button", { name: "Expand", exact: true });
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  const select = (id) => page.evaluate((id) => window.__cgvArena.select(id), id);
  const says = async (text) => (await page.getByText(text).count()) === 1;
  const expansions = () => asked.filter(({ path }) => path.endsWith("/expand")).length;
  const menuOn = async (id) => {
    const at = await page.evaluate((id) => window.__cgvArena.screen(id), id);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.waitForTimeout(200);
  };
  await openAccounts(page);
  check(await reach(3) && (await page.locator("h1").innerText()) === "Bank", "live: the page opens on the first source and loads its graph");
  check(await says("2 sources withheld by policy") && !(await says(/Showing the first/)), "live: what the source says of its answer is shown");
  await select("a3");
  check(await expand.isDisabled(), "live: a node without a locator cannot be expanded");
  await select("a1");
  await expand.click();
  await page.getByText("The source gave no answer within 15 seconds.").waitFor({ timeout: 5000 }).catch(() => {});
  check(await says("The source gave no answer within 15 seconds.") && (await now()).nodes === 3, "live: a request that fails says why and changes nothing");
  await shot(page, "9-live-failed");
  await expand.click();
  check(await reach(4) && (await now()).edges === 2, "live: asking again adds the neighbor and its edge");
  check(same(asked.at(-1).body.seeds, [account(1).locator]), "live: a node is asked for by its locator");
  check(!(await says(/gave no answer/)) && await says("2 sources withheld by policy"), "live: the failure is gone, and what the graph leaves out is not");
  check((await page.evaluate(() => window.__cgvArena.selected.join())) === "a4", "live: what an expand adds is selected, to go on from");
  await select("a1");
  check(await expand.isDisabled() && await says("2 of 2 shown"), "live: an expanded node has no more to add");

  await select("a2");
  await expand.click();
  await reach(5);
  await select("a5");
  await expand.click();
  check(await reach(7) && await says("Showing the first 7 (node limit)"), "live: a neighborhood cut short says so, and counts what is shown");
  const before = expansions();
  await undo.click();
  check(await reach(5) && !(await says(/Showing the first/)), "live: undo takes the neighbors away, and the notice with them");
  await select("a5");
  await expand.click();
  check(await reach(7) && await says("Showing the first 7 (node limit)") && expansions() === before, "live: they come back with the notice, without asking again");
  await menuOn("a5");
  await page.getByRole("menuitem", { name: /Refers to/ }).click();
  check(await reach(8) && same(asked.at(-1).body.propertyIris, ["refersTo"]), "live: one relationship can still be followed from a node that was cut short");

  await undo.click();
  await reach(7);
  await menuOn("a4");
  const count = expansions();
  await page.getByRole("menuitem", { name: /Transfers to/ }).click();
  await page.waitForTimeout(500);
  check(expansions() === count + 1 && (await now()).canRedo, "live: an answer with nothing new leaves redo as it was");

  await page.keyboard.press("Escape");
  await page.evaluate(() => window.__cgvArena.select("a6"));
  const [x7, x6] = await page.evaluate(() => ["a7", "a6"].map((id) => window.__cgvArena.screen(id)));
  await page.keyboard.down("Shift");
  await page.mouse.click(x7.x, x7.y);
  await page.keyboard.up("Shift");
  await expand.click();
  await page.waitForTimeout(500);
  await select("a6");
  check(x6 && asked.at(-1).body.seeds.length === 2 && await expand.isEnabled(), "live: nodes cut short together can still be expanded one by one");

  await page.getByLabel("Graph to show").selectOption("60");
  check(await page.waitForFunction(() => window.__cgvArena?.ids().includes("urn:cgv:Party:id=bank-0"), null, { timeout: 15000 }).then(() => true, () => false), "live: the made-up graph is still there to choose");
  await page.close();
}
{
  const { page } = await open("worker", "arena.html?live");
  const reach = (nodes) => page.waitForFunction((n) => window.__cgvArena?.nodes === n && window.__cgvArena.settled, nodes, { timeout: 15000 }).then(() => true, () => false);
  const expand = page.getByRole("button", { name: "Expand", exact: true });
  await openAccounts(page);
  await reach(3);
  without = { failedSources: ["crm"], partial: true };
  await page.evaluate(() => window.__cgvArena.select("a1"));
  await expand.click();
  await reach(4);
  const again = await expand.isEnabled();
  without = {};
  await expand.click();
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Expand" && button.disabled), null, { timeout: 5000 }).catch(() => {});
  check(again && await expand.isDisabled(), "live: a node can be asked about again if a source failed, and not once all have answered");
  await page.evaluate(() => {
    window.__cgvArena.select("a2");
    const real = window.fetch;
    window.fetch = async (...request) => {
      const answer = await real(...request);
      document.querySelector('[aria-label="Undo"]').click();
      return answer;
    };
  });
  await expand.click();
  await page.waitForFunction(() => window.__cgvArena.ids().includes("a5"), null, { timeout: 5000 }).catch(() => {});
  const { ids, error } = await page.evaluate(() => ({ ids: window.__cgvArena.ids().sort(), error: window.__cgvArena.error }));
  check(error === null && same(ids, ["a1", "a2", "a3", "a5"]), "live: an answer that arrives along with an undo is added to what the undo leaves");
  await page.close();
}
{
  const { page, errors } = await open("worker", "arena.html?live");
  const ids = () => page.evaluate(() => window.__cgvArena.ids().sort().join());
  const reach = (wanted) => page.waitForFunction((text) => window.__cgvArena?.ids().sort().join() === text && window.__cgvArena.settled, wanted, { timeout: 15000 }).then(() => true, () => false);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const says = (text) => page.getByText(text, { exact: true }).waitFor({ timeout: 5000 }).then(() => true, () => false);
  const queries = () => asked.filter(({ path }) => path.endsWith("/query"));
  await openAccounts(page);
  await reach("a1,a2,a3");
  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  const sparql = page.getByLabel("SPARQL");
  check((await sparql.inputValue()).includes("?item a <Account> ."), "ask: the box opens with a query to begin with");
  const words = page.getByLabel("Question");
  const reopen = async () => {
    await button("Close").click();
    await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  };
  await words.fill("Why?");
  await words.press("Enter");
  check(await says("This cannot be answered.") && (await sparql.inputValue()) === "" && await button("Run query").isDisabled(), "ask: the example does not stay under a question that is not understood");
  await reopen();
  check((await words.inputValue()) === "Why?" && (await sparql.inputValue()) === "", "ask: nor does it come back under that question");
  await words.fill("");
  await reopen();
  check((await sparql.inputValue()).includes("?item a <Account> ."), "ask: with no question, an empty box opens with an example again");
  for (const [query, why] of [["SELECT ?wrong", "The query cannot be read."], ["SELECT ?none", "Nothing matches this query."], ["SELECT ?why", "No account is that old."], ["SELECT ?count", "These rows are not a graph."]]) {
    await sparql.fill(query);
    await sparql.press("Control+Enter");
    check(await says(why) && (await ids()) === "a1,a2,a3", `ask: "${why}" is said, and the graph stays`);
  }
  await sparql.fill("SELECT ?a");
  await sparql.press("End");
  await sparql.pressSequentially("b");
  await sparql.press("ControlOrMeta+z");
  check((await sparql.inputValue()) !== "SELECT ?ab" && (await ids()) === "a1,a2,a3", "ask: Ctrl+Z in the box is about its text");
  await sparql.press("ControlOrMeta+a");
  check((await page.evaluate(() => window.__cgvArena.selected.length)) === 0 && (await sparql.evaluate((box) => box.selectionEnd - box.selectionStart === box.value.length)), "ask: Ctrl+A in the box selects its text, not the nodes");
  await sparql.fill("SELECT ?a");
  await button("Run query").click();
  check(await reach("a2,a3,a9") && (await page.evaluate(() => window.__cgvArena.edgeList())).length === 1, "ask: the answer takes the place of the graph");
  check(await says("Showing the first 3 (node limit)") && await says("To expand these nodes, also select number of Account.") && (await page.getByText("These rows are not a graph.").count()) === 0, "ask: what the answer leaves out is said, and what the query lacks");
  check(same(queries().at(-1).body, { query: "SELECT ?a", limit: 500, timeoutMs: 60000 }), "ask: the query is sent as it was written");
  await page.evaluate(() => window.__cgvArena.select("a2"));
  await shot(page, "9-ask");
  await button("Undo").click();
  check(await reach("a1,a2,a3"), "ask: one undo goes back to the graph before");
  const before = queries().length;
  await words.fill("Why?");
  await words.press("Enter");
  check(await says("This cannot be answered.") && queries().length === before, "ask: a question that is not understood says so, and nothing is run");
  check((await sparql.inputValue()) === "SELECT ?a", "ask: a question that is not understood leaves the query that someone wrote");
  await words.fill("Which accounts?");
  await words.press("Enter");
  check(await reach("a2,a3,a9") && (await sparql.inputValue()) === "SELECT ?asked" && queries().at(-1).body.query === "SELECT ?asked" && await says("Check that the SPARQL says what you asked. To expand these nodes, also select number of Account."), "ask: a question in words is answered, and its SPARQL is there to change");
  await words.fill("Which open accounts in Berlin?");
  await words.press("Enter");
  check(await says('The query does not use "berlin" and "open".') && (await page.getByText("Check that the SPARQL").count()) === 0, "ask: words that the query leaves out are named");
  await shot(page, "9-ask-missing");
  await sparql.press("Control+Enter");
  await page.getByText("The query does not use").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  check((await page.getByText("The query does not use").count()) === 0, "ask: a query run by hand is not measured against the question");
  await words.fill("Which accounts in Bonn?");
  await words.press("Enter");
  check(await says("The query cannot be read.") && await says('The query does not use "bonn".'), "ask: the words left out are still named when the query fails");
  await words.fill("Which accounts?");
  await words.press("Enter");
  await page.waitForFunction(() => document.getElementById("sparql").value === "SELECT ?asked" && !document.querySelector(".question[aria-busy=true]"), null, { timeout: 5000 }).catch(() => {});
  await button("Close").click();
  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  check((await sparql.inputValue()) === "SELECT ?asked", "ask: closing the box keeps what was written");
  await words.fill("Why?");
  await words.press("Enter");
  check(await says("This cannot be answered.") && (await sparql.inputValue()) === "" && (await ids()) === "a2,a3,a9", "ask: the query of the question before does not stay under one that is not understood");
  await words.fill("Which slow accounts?");
  await words.press("Enter");
  await reopen();
  await page.waitForTimeout(2000);
  check((await sparql.inputValue()) === "" && (await words.inputValue()) === "Which slow accounts?", "ask: a question that was dropped has no query under it");
  await words.press("Enter");
  await page.waitForFunction(() => document.getElementById("sparql").value === "SELECT ?asked" && !document.querySelector(".question[aria-busy=true]"), null, { timeout: 5000 }).catch(() => {});
  await words.press("Enter");
  await button("Asking").waitFor({ timeout: 5000 }).catch(() => {});
  await reopen();
  check((await sparql.inputValue()) === "SELECT ?asked" && await button("Ask").count() > 0, "ask: asking the same question again keeps its query, also if that is dropped");

  await sparql.fill("SELECT ?slow");
  await button("Run query").click();
  await button("Close").click();
  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  await sparql.fill("SELECT ?a");
  await button("Run query").click();
  await reach("a2,a3,a9");
  await page.waitForTimeout(2000);
  check((await ids()) === "a2,a3,a9" && (await sparql.inputValue()) === "SELECT ?a", "ask: closing the box drops the query that was running, and a later one stands");

  await page.keyboard.press("Escape");
  for (let left = 12; left > 0 && (await page.evaluate(() => window.__cgvArena.nodes)) > 0; left -= 1) {
    await button("Undo").click();
    await page.waitForTimeout(200);
  }
  const emptied = await page.getByText("No nodes shown.").isVisible();
  await button("Run query").click({ timeout: 3000 }).catch(() => {});
  check(emptied && await reach("a2,a3,a9"), "ask: the box can be used while no nodes are shown");
  await page.setViewportSize({ width: 360, height: 760 });
  await page.waitForTimeout(300);
  check((await page.locator(".canvas").boundingBox()).height > 200, "ask: on a phone the box leaves room for the graph");
  await shot(page, "9-ask-phone");
  const unexpected = errors.filter((text) => !/status of 400/.test(text));
  check(unexpected.length === 0, `ask: no console errors${unexpected.length ? `: ${unexpected.slice(0, 3).join(" | ")}` : ""}`);
  await page.close();
}
{
  const { page, errors } = await open("worker", "arena.html?live");
  const reach = (wanted) => page.waitForFunction((text) => window.__cgvArena?.ids().sort().join() === text && window.__cgvArena.settled, wanted, { timeout: 15000 }).then(() => true, () => false);
  const box = page.getByLabel("Ask", { exact: true }).and(page.locator("section"));
  const button = (name) => box.getByRole("button", { name, exact: true });
  const [sparql, saved] = [box.getByLabel("SPARQL"), box.locator(".saved select")];
  const said = (text) => box.getByText(text, { exact: true }).waitFor({ timeout: 5000 }).then(() => true, () => false);
  const names = () => saved.locator("option").allTextContents();
  const lists = (wanted) => page.waitForFunction((text) => [...document.querySelectorAll(".question .saved option")].map((each) => each.textContent).join("|") === text, wanted.join("|"), { timeout: 5000 }).then(() => true, () => false);
  const queries = () => asked.filter(({ path }) => path.endsWith("/query"));
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem("cgv-queries:bank") ?? "[]").map(({ turtle }) => (turtle.startsWith("{") ? JSON.parse(turtle) : turtle)));
  const openBox = async () => {
    await openAccounts(page);
    await reach("a1,a2,a3");
    await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  };
  page.setDefaultTimeout(8000);
  await openBox();
  check((await saved.count()) === 0, "saved queries: with none there is no list");
  const words = box.getByLabel("Question");
  await words.fill("Which accounts?");
  await words.press("Enter");
  await reach("a2,a3,a9");
  await button("Save").click();
  check((await box.getByLabel("Name", { exact: true }).inputValue()) === "Which accounts?", "saved queries: a question gives the name to begin with");
  await box.getByLabel("Description").fill("All of them");
  await button("Save query").click();
  check(await lists(["New query", "Which accounts?"]) && await said("All of them") && same((await kept())[0].examples, ["Which accounts?"]) && (await kept())[0].sparql === "SELECT ?asked", "saved queries: a question is saved with the SPARQL that it became");
  check((await button("Save changes").count()) === 0, "saved queries: one that is not changed has nothing to save");

  await saved.selectOption({ label: "New query" });
  check((await sparql.inputValue()) === "" && (await words.inputValue()) === "", "saved queries: a new query begins empty");
  await sparql.fill("SELECT ?a WHERE { ?a <risk> ?r FILTER(?r > $least && ?r < $most) }");
  const [least, most] = ["least", "most"].map((name) => box.getByRole("group", { name: `Input ${name}`, exact: true }));
  await least.getByLabel("Type of least").selectOption({ label: "Number" });
  await most.getByLabel("Type of most").selectOption({ label: "Number" });
  await most.getByLabel("Optional").check();
  const before = queries().length;
  await sparql.press("Control+Enter");
  await page.waitForTimeout(300);
  check(queries().length === before && await least.getByLabel("least", { exact: true }).evaluate((field) => field === document.activeElement), "saved queries: an input without a value is asked for before the query runs");
  await least.getByLabel("least", { exact: true }).fill("0.5");
  await shot(page, "18-query-inputs");
  await sparql.press("Control+Enter");
  await page.waitForFunction(() => !document.querySelector(".question[aria-busy=true]"));
  await page.waitForTimeout(300);
  const ran = queries().at(-1).body;
  check(queries().length === before + 1 && same(ran.inputs, { least: "0.5" }) && JSON.parse(ran.template).inputs.length === 2, "saved queries: the values go beside the query, not in it");
  await button("Save").click();
  await box.getByLabel("Name", { exact: true }).fill("By risk");
  await box.getByLabel("Name", { exact: true }).press("Enter");
  check(await lists(["New query", "By risk", "Which accounts?"]), "saved queries: they are listed by name");
  const decimal = "http://www.w3.org/2001/XMLSchema#decimal";
  check(same((await kept())[1].inputs, [{ name: "least", datatype: decimal, optional: false }, { name: "most", datatype: decimal, optional: true }]), "saved queries: a query is saved with the types of its inputs, and without their values");

  await sparql.fill("SELECT ?a WHERE { ?a <risk> ?r FILTER(?r > $least) }");
  check(await lists(["New query", "By risk (edited)", "Which accounts?"]), "saved queries: a changed one says so");
  await saved.selectOption({ label: "Which accounts?" });
  const leave = box.getByRole("alertdialog", { name: "Changes not saved" });
  await leave.waitFor();
  await leave.getByRole("button", { name: "Cancel" }).click();
  check((await sparql.inputValue()).includes("$least"), "saved queries: changes are not dropped without asking");
  await button("Save changes").click();
  check(await lists(["New query", "By risk", "Which accounts?"]) && (await kept()).length === 2 && !(await kept())[1].sparql.includes("$most"), "saved queries: a change is saved in the place of the query");

  await saved.selectOption({ label: "New query" });
  await sparql.fill("SELECT ?a WHERE { ?a a <Account> MINUS { ?a <risk> $r } }");
  await button("Save").click();
  await box.getByLabel("Name", { exact: true }).fill("Refused");
  await button("Save query").click();
  check(await said("MINUS is not allowed in a template.") && (await kept()).length === 2, "saved queries: one with inputs that the library refuses is not saved, and says why");
  await sparql.fill("SELECT ?a WHERE { ?a a <Account> MINUS { ?a <risk> 1 } }");
  await button("Save query").click();
  check(await lists(["New query", "By risk", "Refused (plain)", "Which accounts?"]) && await said("Plain query. MINUS is not allowed in a template."), "saved queries: without inputs it is saved as a plain query, and says why");
  await button("Run query").click();
  await reach("a2,a3,a9");
  check(queries().at(-1).body.query?.includes("MINUS"), "saved queries: a plain query runs as it is written");
  await button("Rename query").click();
  await box.getByLabel("Name", { exact: true }).fill("Accounts");
  await button("Rename").click();
  check(await lists(["New query", "Accounts (plain)", "By risk", "Which accounts?"]) && (await kept()).length === 3, "saved queries: one is renamed");
  await shot(page, "18-query-plain");

  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem("cgv-queries:bank"));
    localStorage.setItem("cgv-queries:bank", JSON.stringify([...all, { iri: "urn:broken", turtle: "broken" }]));
  });
  await page.reload();
  await openBox();
  check(await lists(["Saved queries", "Accounts (plain)", "By risk", "Which accounts?"]) && await box.getByText("1 saved query cannot be read").isVisible(), "saved queries: they are there after a reload, also beside one that cannot be read");
  await saved.selectOption({ label: "Which accounts?" });
  check((await words.inputValue()) === "Which accounts?" && (await sparql.inputValue()) === "SELECT ?asked", "saved queries: one comes back with its question");
  await button("Delete query").click();
  await box.getByRole("alertdialog", { name: "Delete query" }).getByRole("button", { name: "Delete" }).click();
  check(await lists(["Saved queries", "Accounts (plain)", "By risk"]) && (await kept()).length === 3 && (await sparql.inputValue()) === "SELECT ?asked", "saved queries: one is deleted, and stays in the box");

  // A service that takes its time, and a reader who does not wait.
  await sparql.fill("SELECT ?mine");
  await button("Run query").click();
  await saved.selectOption({ label: "New query" }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector(".question[aria-busy=true]"));
  await saved.selectOption({ label: "By risk" });
  await box.getByText("Discard this query?").waitFor();
  check((await sparql.inputValue()) === "SELECT ?mine", "saved queries: a query that was never saved is not dropped without asking");
  await leave.getByRole("button", { name: "Discard" }).click();
  await button("Rename query").click();
  await box.getByLabel("Name", { exact: true }).fill("Slow by risk");
  await box.getByLabel("Name", { exact: true }).press("Enter");
  await saved.selectOption({ label: "Accounts (plain)" });
  await lists(["New query", "Accounts (plain)", "Slow by risk"]);
  check((await saved.evaluate((list) => list.selectedOptions[0].textContent)) === "Slow by risk" && (await sparql.inputValue()).includes("$least"), "saved queries: another is not opened while one is being saved");
  await button("Save as new").click();
  await box.getByLabel("Name", { exact: true }).fill("Slow twice");
  await box.getByLabel("Name", { exact: true }).press("Enter");
  await box.getByLabel("Name", { exact: true }).press("Enter");
  await page.waitForTimeout(2500);
  check(await lists(["New query", "Accounts (plain)", "Slow by risk", "Slow twice"]), "saved queries: saving twice makes one query");

  await sparql.fill("SELECT ?a WHERE { ?a <since> ?t FILTER(?t > $since) }");
  await words.fill("Which accounts?");
  await words.press("Enter");
  await leave.waitFor();
  await leave.getByRole("button", { name: "Cancel" }).click();
  check((await sparql.inputValue()).includes("$since"), "saved queries: a question in words does not drop changes without asking");
  await words.fill("Which accounts?");
  await words.press("Enter");
  await words.fill("Why?");
  await leave.getByRole("button", { name: "Discard" }).click();
  check(await said("This cannot be answered."), "saved queries: the question asked is the one in the box, also if it changed meanwhile");
  check(await button("Save changes").isVisible(), "saved queries: a question without an answer leaves the saved query in the box");
  const since = box.getByRole("group", { name: "Input since", exact: true });
  await since.getByLabel("Type of since").selectOption({ label: "Date and time" });
  await since.getByLabel("since", { exact: true }).fill("2024-01-01T10:30:00");
  await button("Run query").click();
  await page.waitForFunction(() => !document.querySelector(".question[aria-busy=true]"));
  await page.waitForTimeout(300);
  check(queries().at(-1).body.inputs?.since === "2024-01-01T10:30:00", `saved queries: a time on a whole minute has its seconds: ${JSON.stringify(queries().at(-1).body.inputs)}`);

  await page.setViewportSize({ width: 1280, height: 600 });
  await button("Save as new").click();
  await button("Save query").scrollIntoViewIfNeeded();
  const [end, canvas] = [await button("Save query").boundingBox(), await page.locator(".canvas").boundingBox()];
  check(end.y + end.height <= canvas.y && canvas.height > 60, `saved queries: on a low screen the box scrolls and the graph keeps some room: ${Math.round(end.y + end.height)}, ${Math.round(canvas.y)}, ${Math.round(canvas.height)}`);
  await shot(page, "18-query-low");
  await button("Cancel").click();
  await page.setViewportSize({ width: 1280, height: 800 });

  await button("Save changes").click();
  await page.waitForTimeout(1300);
  await button("Close").click();
  await page.evaluate(() => window.__cgvArena.select(window.__cgvArena.ids()[0]));
  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  check((await sparql.inputValue()).includes("$since") && (await button("Save changes").count()) === 0, "saved queries: opening the box again keeps the query in it");

  unread = true;
  await page.reload();
  await openBox();
  check(await said("The service is starting."), "saved queries: it is said if they cannot be read");
  unread = false;
  await button("Save").click();
  await box.getByLabel("Name", { exact: true }).fill("Later");
  await button("Save query").click();
  check(await lists(["New query", "Accounts (plain)", "Later", "Slow by risk", "Slow twice"]), "saved queries: after that, a save brings the others back");
  const faults = errors.filter((each) => !/status of (400|503)/.test(each));
  check(faults.length === 0, `saved queries: no page errors ${faults.join("; ")}`);
  await page.close();
}
{
  const { page, errors } = await open("worker", "arena.html?live");
  page.setDefaultTimeout(8000);
  const box = page.getByLabel("Ask", { exact: true }).and(page.locator("section"));
  const card = page.getByRole("region", { name: "Theme" });
  const button = (name) => box.getByRole("button", { name, exact: true });
  const act = (name) => card.getByRole("button", { name, exact: true });
  const step = (name) => page.getByRole("button", { name, exact: true }).click();
  const [sparql, saved, place] = [box.getByLabel("SPARQL"), box.locator(".saved select"), box.getByLabel("Keep in")];
  const holds = (what, given) => page.waitForFunction(what, given, { timeout: 5000 }).then(() => true, () => false);
  const becomes = (name) => holds((n) => document.querySelector(".theme select")?.selectedOptions[0].textContent === n, name);
  /** The list of saved queries as text: what is under a heading comes after it. */
  const lists = (wanted) => holds((text) => [...document.querySelectorAll(".question .saved option")].map((each) => (each.parentElement.label ? `${each.parentElement.label}: ` : "") + each.textContent).join("|") === text, wanted.join("|"));
  const holding = () => holds(() => document.querySelector(".question:not([aria-busy=true])") !== null);
  const themes = () => page.evaluate(() => JSON.parse(localStorage.getItem("cgv-themes:bank") ?? '{"themes":[]}').themes);
  const labels = async (name) => ((await themes()).find(({ spec }) => spec.label === name)?.queries ?? []).map(({ turtle = "" }) => (turtle.startsWith("{") ? JSON.parse(turtle).label : turtle));
  const own = () => page.evaluate(() => JSON.parse(localStorage.getItem("cgv-queries:bank") ?? "[]").map(({ turtle }) => JSON.parse(turtle).label));
  const importing = async (theme) => card.getByLabel("Theme file").setInputFiles({ name: "a.theme.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(theme)) });
  const openBox = async () => {
    await openAccounts(page);
    await holds(() => window.__cgvArena?.ids().sort().join() === "a1,a2,a3" && window.__cgvArena.settled);
    await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  };
  const saveAs = async (name, how = "Save") => {
    await button(how).click();
    await box.getByLabel("Name", { exact: true }).fill(name);
  };
  await openBox();
  await sparql.fill("SELECT ?own");
  await saveAs("Own");
  check((await place.count()) === 0, "queries in themes: a theme that comes with the page is no place to save one");
  await button("Save query").click();
  check(await lists(["New query", "Own"]), "queries in themes: the reader's own are one list");

  await act("Copy theme").click();
  await card.getByRole("textbox", { name: "Name" }).fill("Mine");
  await act("Save copy").click();
  await becomes("Mine");
  await saved.selectOption({ label: "New query" });
  await sparql.fill("SELECT ?risky");
  await saveAs("Risky");
  check((await place.evaluate((list) => list.selectedOptions[0].textContent)) === 'Theme "Mine"', "queries in themes: a new one goes into the theme, unless the reader says otherwise");
  check(await button("Save query").evaluate((end) => end.getBoundingClientRect().bottom <= end.closest(".question").getBoundingClientRect().bottom), "queries in themes: the whole form is in sight once it opens");
  await shot(page, "9-theme-queries-save");
  await button("Save query").click();
  check(await lists(["New query", "Mine: Risky", "My queries: Own"]) && same(await labels("Mine"), ["Risky"]) && same(await own(), ["Own"]), "queries in themes: it is saved in the theme, and listed under its name");
  check(await becomes("Mine") && (await saved.evaluate((list) => list.selectedOptions[0].textContent)) === "Risky", "queries in themes: that is no change of look");
  await shot(page, "9-theme-queries");

  await sparql.fill("SELECT ?risky ?more");
  await button("Save changes").click();
  await holds(() => localStorage.getItem("cgv-themes:bank").includes("?more"));
  await button("Rename query").click();
  await box.getByLabel("Name", { exact: true }).fill("Very risky");
  await button("Rename").click();
  check(await lists(["New query", "Mine: Very risky", "My queries: Own"]) && same(await labels("Mine"), ["Very risky"]) && (await own()).length === 1 && (await sparql.inputValue()) === "SELECT ?risky ?more", "queries in themes: one is changed and renamed where it is");
  await saveAs("Beside", "Save as new");
  await place.selectOption({ label: "My queries" });
  await button("Save query").click();
  check(await lists(["New query", "Mine: Very risky", "My queries: Beside", "My queries: Own"]) && (await labels("Mine")).length === 1, "queries in themes: one can be saved for every theme");

  await saved.selectOption({ label: "Very risky" });
  await step("Undo");
  check(await becomes("Automatic (default)") && await lists(["Saved queries", "Beside", "Own"]) && (await sparql.inputValue()) === "SELECT ?risky ?more" && (await button("Save changes").count()) === 0, "queries in themes: with another theme they are gone, and the box keeps its text");
  await saveAs("From the box");
  await button("Save query").click();
  check(await lists(["New query", "Beside", "From the box", "Own"]) && (await saved.evaluate((list) => list.selectedOptions[0].textContent)) === "From the box", "queries in themes: that text can be saved, and is the saved query from there on");
  await step("Redo");
  check(await becomes("Mine") && await lists(["New query", "Mine: Very risky", "My queries: Beside", "My queries: From the box", "My queries: Own"]), "queries in themes: undo and redo change the theme and lose none of its queries");

  const legend = page.getByLabel("Graph legend");
  await legend.getByRole("button", { name: /^Account( \(.*\))?\s*[\d,]+/ }).click();
  await legend.getByRole("button", { name: "Hexagon", exact: true }).click();
  await becomes("Mine (edited)");
  await saved.selectOption({ label: "Very risky" });
  await saveAs("With edits", "Save as new");
  await button("Save query").click();
  await lists(["New query", "Mine: Very risky", "Mine: With edits", "My queries: Beside", "My queries: From the box", "My queries: Own"]);
  check(await becomes("Mine (edited)") && !JSON.stringify(await themes()).includes("hexagon") && same(await labels("Mine"), ["Very risky", "With edits"]), "queries in themes: saving one does not save the changes of look, and leaves them");
  await step("Undo");
  check(await becomes("Mine") && same(await labels("Mine"), ["Very risky", "With edits"]) && await holding(), "queries in themes: an undo of the look does not mark the theme as edited, or take a query back");
  await step("Redo");
  await becomes("Mine (edited)");
  await act("Save changes").click();
  check(await becomes("Mine") && JSON.stringify(await themes()).includes("hexagon") && (await labels("Mine")).length === 2, "queries in themes: saving the look keeps the queries");
  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem("cgv-themes:bank"));
    all.themes[0].queries.push({ iri: "urn:elsewhere", turtle: JSON.stringify({ iri: "urn:elsewhere", label: "Elsewhere", sparql: "SELECT ?e", inputs: [], examples: [] }) });
    localStorage.setItem("cgv-themes:bank", JSON.stringify(all));
  });
  await step("Undo");
  await becomes("Mine (edited)");
  await act("Save changes").click();
  check(await becomes("Mine") && same(await labels("Mine"), ["Very risky", "With edits", "Elsewhere"]) && await holds(() => document.querySelector(".question .saved select").textContent.includes("Elsewhere")), "queries in themes: a query that another page saved is not lost when an earlier look is saved");

  const [file] = await Promise.all([page.waitForEvent("download"), act("Export theme").click()]);
  const theme = JSON.parse(readFileSync(await file.path(), "utf8"));
  check(theme.queries?.length === 3 && theme.queries.every(({ iri, turtle }) => iri && turtle), "queries in themes: an exported theme has its queries");
  await saved.selectOption({ label: "Elsewhere" });
  await button("Delete query").click();
  await box.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  check(await holds(() => !document.querySelector(".question .saved select").textContent.includes("Elsewhere")) && same(await labels("Mine"), ["Very risky", "With edits"]) && (await own()).length === 3, "queries in themes: one is deleted from the theme");

  await importing({ ...theme, spec: { ...theme.spec, label: "Given" }, queries: [theme.queries[0], { iri: "urn:none" }, { iri: "urn:broken", turtle: "broken" }] });
  check(await becomes("Given") && await holds(() => document.querySelector(".question optgroup")?.label === "Given") && (await labels("Mine")).length === 2, "queries in themes: an imported theme brings its queries");
  check(await card.getByText("1 part does not fit", { exact: true }).isVisible() && await box.getByText("1 saved query cannot be read").isVisible(), "queries in themes: what is no query is set aside, and one that cannot be read says so");
  await box.getByText("1 saved query cannot be read").click();
  await box.getByRole("listitem").getByRole("button", { name: "Delete", exact: true }).click();
  await box.getByText("1 saved query cannot be read").waitFor({ state: "detached" }).catch(() => {});
  const given = (await themes()).find(({ spec }) => spec.label === "Given").queries;
  check(same(given.map(({ iri }) => iri), [theme.queries[0].iri, "urn:none"]), "queries in themes: one that cannot be read is deleted from the theme, and what was set aside stays");

  await act("Delete theme").click();
  check(await card.getByText('Delete "Given" and its saved query? This cannot be undone.', { exact: true }).isVisible(), "queries in themes: before a theme is deleted, it is said that its queries go too");
  await card.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await becomes("Automatic (default)");
  await step("Undo");
  await becomes("Given (deleted)");
  await lists(["Saved queries", "Given: Very risky", "My queries: Beside", "My queries: From the box", "My queries: Own"]);
  await saved.selectOption({ label: "Very risky" });
  // The text of the query that was deleted.
  await button("Discard").click();
  check((await button("Rename query").count()) + (await button("Delete query").count()) === 0 && await button("Save as new").isVisible(), "queries in themes: in a theme that cannot be changed neither can they, only copied");
  await sparql.fill("SELECT ?changed");
  check((await button("Save changes").count()) === 0 && (await button("Run query").isEnabled()), "queries in themes: a changed one can still be run");
  await act("Copy theme").click();
  await card.getByRole("textbox", { name: "Name" }).fill("Again");
  await act("Save copy").click();
  check(await becomes("Again") && await holds(() => document.querySelector(".question optgroup")?.label === "Again") && (await labels("Again")).includes("Very risky") && await button("Save changes").isVisible(), "queries in themes: a copy of the theme has them, and there they can be changed");

  const { queries: [first], ...bare } = theme;
  await importing({ ...bare, spec: { ...bare.spec, label: "Twins" }, queries: [first, { ...first, iri: "urn:twin" }] });
  await card.getByRole("alertdialog").getByRole("button", { name: "Discard", exact: true }).click({ timeout: 1000 }).catch(() => {});
  await becomes("Twins");
  await holds(() => document.querySelectorAll(".question optgroup:first-of-type option").length === 2);
  const twin = async (value) => {
    await saved.selectOption(value);
    if (await button("Discard").count()) await button("Discard").click();
  };
  await twin("urn:twin");
  await button("Rename query").click();
  await box.getByLabel("Name", { exact: true }).fill("Twin");
  await button("Rename").click();
  check(await holds(() => [...document.querySelectorAll(".question optgroup:first-of-type option")].map((each) => each.textContent).join() === "Twin,Very risky") && (await themes()).find(({ spec }) => spec.label === "Twins").queries[1].turtle.includes('"iri":"urn:twin"'), "queries in themes: one that is kept under another IRI than its own can be used and changed");

  const { iri: common } = JSON.parse(await page.evaluate(() => JSON.parse(localStorage.getItem("cgv-queries:bank"))[0].turtle));
  await importing({ ...bare, spec: { ...bare.spec, label: "Broken" }, queries: [{ iri: common, turtle: "broken" }] });
  await becomes("Broken");
  check(await lists(["New query", "Beside", "From the box", "Own"].with(0, (await saved.locator("option").first().textContent()))) && await box.getByText("1 saved query cannot be read").isVisible(), "queries in themes: a broken one does not hide an own one with its IRI");
  const wasOwn = await own();
  await box.getByText("1 saved query cannot be read").click();
  await box.getByRole("listitem").getByRole("button", { name: "Delete", exact: true }).click();
  await box.getByText("1 saved query cannot be read").waitFor({ state: "detached" }).catch(() => {});
  check(same(await own(), wasOwn) && (await labels("Broken")).length === 0, "queries in themes: and it is the one that is deleted");

  unread = true;
  const unseen = (label) => ({ iri: "urn:unseen", turtle: JSON.stringify({ iri: "urn:unseen", label, sparql: "SELECT ?u WHERE { ?u <risk> $r }", inputs: [{ name: "r", datatype: "http://www.w3.org/2001/XMLSchema#string", optional: false }], examples: ["Which?"] }) });
  await importing({ ...bare, spec: { ...bare.spec, label: "Unread" }, queries: [unseen("Unseen")] });
  await becomes("Unread");
  const starting = box.getByText("The service is starting.", { exact: true });
  await starting.waitFor({ timeout: 5000 }).catch(() => {});
  const failed = await starting.isVisible();
  unread = false;
  await importing({ ...bare, spec: { ...bare.spec, label: "Read" }, queries: [unseen("Seen")] });
  await becomes("Read");
  check(failed && await holds(() => document.querySelector(".question optgroup")?.textContent === "Seen") && !(await starting.isVisible()), "queries in themes: an error of reading is gone once they are read");
  await twin("urn:unseen");
  await box.getByLabel("Type of r").selectOption({ label: "Number" });
  await step("Undo");
  await becomes("Unread");
  await step("Undo");
  await becomes("Broken");
  await saved.selectOption({ label: "Own" });
  check(await button("Discard").isVisible() && (await sparql.inputValue()).includes("?u"), "queries in themes: text whose theme is gone is not dropped without asking");
  await button("Cancel").click();
  for (const [name, queries] of [["Empty", []], ["Null", null]]) {
    await importing({ ...bare, spec: { ...bare.spec, label: name }, queries });
    await becomes(name);
    if ((await legend.getByRole("button", { name: "Circle", exact: true }).count()) === 0) await legend.getByRole("button", { name: /^Account( \(.*\))?\s*[\d,]+/ }).click();
    await legend.getByRole("button", { name: "Circle", exact: true }).click();
    await becomes(`${name} (edited)`);
    await act("Save changes").click();
    await becomes(name);
    await step("Undo");
    await becomes(`${name} (edited)`);
    await act("Save changes").click();
    check(await becomes(name) && (await card.getByRole("alert").count()) === 0, `queries in themes: a theme with no queries can be saved after an undo (${name})`);
    await saveAs(`In ${name}`, (await button("Save as new").count()) ? "Save as new" : "Save");
    await button("Save query").click();
    check(await holds((text) => document.querySelector(".question .saved select").selectedOptions[0].textContent === text, `In ${name}`) && same(await labels(name), [`In ${name}`]), `queries in themes: and it takes one (${name})`);
  }

  await page.evaluate(() => {
    const [all, mine] = ["cgv-themes:bank", "cgv-queries:bank"].map((key) => JSON.parse(localStorage.getItem(key)));
    const { iri } = all.themes.find(({ spec }) => spec.label === "Mine").queries[0];
    localStorage.setItem("cgv-queries:bank", JSON.stringify([...mine, { iri, turtle: JSON.stringify({ iri, label: "Hidden", sparql: "SELECT ?h", inputs: [], examples: [] }) }]));
    localStorage.setItem("cgv-themes:bank", JSON.stringify({ ...all, defaultId: all.themes.find(({ spec }) => spec.label === "Mine").spec.id }));
    localStorage.removeItem("cgv-theme-draft:bank");
  });
  await page.reload();
  await openBox();
  check(await becomes("Mine (default)") && await lists(["Saved queries", "Mine: Very risky", "Mine: With edits", "My queries: Beside", "My queries: From the box", "My queries: Own"]), "queries in themes: they are there after a reload, and the theme's stands before an own one with its IRI");
  await page.evaluate(() => { window.__own = localStorage.getItem("cgv-queries:bank"); sessionStorage.setItem("own", window.__own); localStorage.setItem("cgv-queries:bank", "{"); });
  await page.reload();
  await openBox();
  const unknown = () => box.getByText("The saved queries cannot be read.", { exact: true }).waitFor({ timeout: 5000 }).then(() => true, () => false);
  check(await unknown() && await lists(["Saved queries", "Mine: Very risky", "Mine: With edits"]), "queries in themes: those of the theme are there also if the own ones cannot be read");
  await sparql.fill("SELECT ?third");
  await saveAs("Third");
  await button("Save query").click();
  await lists(["New query", "Mine: Third", "Mine: Very risky", "Mine: With edits"]);
  check(await unknown(), "queries in themes: saving one in the theme does not hide that");
  await page.evaluate(() => localStorage.setItem("cgv-queries:bank", sessionStorage.getItem("own")));
  await button("Delete query").click();
  await box.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  check(await lists(["Saved queries", "Mine: Very risky", "Mine: With edits", "My queries: Beside", "My queries: From the box", "My queries: Own"]), "queries in themes: and once they can be read, the next change brings them back");
  await page.setViewportSize({ width: 360, height: 760 });
  await sparql.fill("SELECT ?narrow");
  await button("Save").click();
  await place.scrollIntoViewIfNeeded();
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "queries in themes: the form fits a page of 360 pixels");
  await shot(page, "9-theme-queries-phone");
  const faults = errors.filter((each) => !/status of 503/.test(each));
  check(faults.length === 0, `queries in themes: no page errors ${faults.join("; ")}`);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(page.url().replace(/\?.*/, "?live&saveTime=1500"));
  await openBox();
  await sparql.fill("SELECT ?slow");
  await saveAs("At once");
  await button("Save query").click();
  await act("Copy theme").click();
  await card.getByRole("textbox", { name: "Name" }).fill("Quick copy");
  await act("Save copy").click();
  check(await becomes("Quick copy") && (await labels("Quick copy")).includes("At once") && await holds(() => document.querySelector(".question optgroup")?.textContent.includes("At once")), "queries in themes: a copy has the query that was still being saved");
  await page.close();
}
{
  const { page, errors } = await open("worker", "arena.html?live");
  page.setDefaultTimeout(8000);
  const box = page.getByLabel("Ask", { exact: true }).and(page.locator("section"));
  const button = (name) => box.getByRole("button", { name, exact: true });
  const step = (name) => page.getByRole("button", { name, exact: true }).click();
  const [sparql, saved] = [box.getByLabel("SPARQL"), box.locator(".saved select")];
  const holds = (what, given) => page.waitForFunction(what, given, { timeout: 5000 }).then(() => true, () => false);
  const reach = (wanted) => holds((text) => window.__cgvArena?.ids().sort().join() === text && window.__cgvArena.settled, wanted);
  const queries = () => asked.filter(({ path }) => path.endsWith("/query")).map(({ body }) => body);
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem("cgv-queries:bank") ?? "[]").map(({ turtle }) => JSON.parse(turtle)));
  const menu = page.getByRole("menu");
  const openMenu = async (id) => {
    const where = () => page.evaluate((node) => window.__cgvArena.screen(node), id);
    let at = await where();
    // The canvas has another size once a box above it has closed.
    for (let tries = 20, was = null; tries > 0 && !(was && Math.hypot(was.x - at.x, was.y - at.y) < 0.5); tries -= 1) {
      await page.waitForTimeout(250);
      [was, at] = [at, await where()];
    }
    await page.mouse.click(at.x, at.y, { button: "right" });
    await menu.waitFor();
  };
  await openAccounts(page);
  await reach("a1,a2,a3");
  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  await sparql.fill("SELECT ?near WHERE { $account <near> ?near }");
  const input = box.getByRole("group", { name: "Input account", exact: true });
  await input.getByLabel("Type of account").selectOption({ label: "Account" });
  check(await input.getByRole("button", { name: "Use selected", exact: true }).isDisabled(), "node actions: with no node selected there is none to use");
  await page.evaluate(() => window.__cgvArena.select("a2"));
  await input.getByRole("button", { name: "Use selected", exact: true }).click();
  check((await input.locator("output").textContent()) === "Account 2", "node actions: an input for a class takes the selected node");
  await shot(page, "9-actions-input");
  await button("Run query").click();
  check(await reach("a2,a22") && same(queries().at(-1).nodes.account.keys, { number: 2 }) && same(queries().at(-1).inputs, {}), "node actions: the query goes with what the node is known by");
  check((await input.locator("output").textContent()) === "Account 2", "node actions: the input keeps its node after a run");
  await button("Save").click();
  await box.getByLabel("Name", { exact: true }).fill("Near");
  check(await box.getByLabel("Show in the menu of Account nodes").isChecked(), "node actions: a query that takes a node is offered in its menu, unless the reader says otherwise");
  await shot(page, "9-actions-save");
  await button("Save query").click();
  check(await holds(() => document.querySelector(".question .saved .note")?.textContent === "In the menu of Account nodes.") && same((await kept())[0].offeredOn, ["Account"]), "node actions: it is saved with the class");

  await button("New query").click({ timeout: 500 }).catch(() => {});
  await saved.selectOption({ label: "New query" });
  await sparql.fill("SELECT ?near WHERE { $account <near> ?near ; <since> ?d FILTER(?d > $since && ?d < $until) }");
  await input.getByLabel("Type of account").selectOption({ label: "Account" });
  await box.getByLabel("Type of since").selectOption({ label: "Date" });
  await box.getByRole("group", { name: "Input until", exact: true }).getByLabel("Optional").check();
  await button("Save").click();
  await box.getByLabel("Name", { exact: true }).fill("Near since");
  await button("Save query").click();
  await holds(() => document.querySelector(".question .saved select").selectedOptions[0].textContent === "Near since");
  await button("Close").click();

  await openMenu("a22");
  await shot(page, "9-actions-menu");
  check(same((await menu.getByRole("menuitem").allTextContents()).filter((each) => each.startsWith("Near")), ["Near", "Near since"]), "node actions: a right-click on a node offers them");
  await menu.getByRole("menuitem", { name: "Near", exact: true }).click();
  check(await reach("a2,a22,a42") && queries().at(-1).nodes.account.keys.number === 22, "node actions: what one finds is added to the graph, around the node");
  await step("Undo");
  check(await reach("a2,a22"), "node actions: undo takes it back in one step");

  await openMenu("a22");
  const before = queries().length;
  await menu.getByRole("menuitem", { name: "Near since", exact: true }).click();
  const form = page.getByRole("region", { name: "Action" });
  check(await form.getByRole("heading", { name: "Near since: Account 22" }).isVisible() && (await form.getByRole("group").count()) === 2 && queries().length === before, "node actions: one that asks for more says so first, and does not ask for the node");
  await shot(page, "9-actions-form");
  await form.getByRole("button", { name: "Run", exact: true }).click();
  check(queries().length === before && await form.getByLabel("since", { exact: true }).evaluate((field) => field === document.activeElement), "node actions: a value that it needs is asked for before it runs");
  await form.getByLabel("since", { exact: true }).fill("2024-05-01");
  await form.getByRole("button", { name: "Run", exact: true }).click();
  check(await reach("a2,a22,a42") && same(queries().at(-1).inputs, { since: "2024-05-01" }) && await form.waitFor({ state: "detached" }).then(() => true, () => false), "node actions: then it runs with that value, and the form closes");
  await openMenu("a22");
  await menu.getByRole("menuitem", { name: "Near since", exact: true }).click();
  await form.getByLabel("since", { exact: true }).press("Escape");
  check((await form.count()) === 0, "node actions: Escape closes the form");

  await page.evaluate(() => window.__cgvArena.select(null));
  await page.locator(".canvas").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("ControlOrMeta+a");
  const earlier = queries().length;
  await openMenu("a42");
  await menu.getByRole("menuitem", { name: "Near", exact: true }).click();
  check(await reach("a2,a22,a42,a62") && same(queries().slice(earlier).map(({ nodes }) => nodes.account.keys.number).sort((a, b) => a - b), [2, 22, 42]), "node actions: with several nodes selected it runs for each of them");
  await step("Undo");
  check(await reach("a2,a22,a42"), "node actions: and that is one step of undo too");
  down = true;
  await page.locator(".canvas").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("ControlOrMeta+a");
  await openMenu("a42");
  await menu.getByRole("menuitem", { name: "Near", exact: true }).click();
  check(await reach("a2,a22,a42,a62") && (await page.getByText("No answer from crm").count()) === 1, "node actions: a source that failed for one of several nodes is named");
  check((await page.getByText("no answer within 15 seconds").count()) === 1, "node actions: a request that failed for one of them is told, and the others are shown");
  down = false;
  await step("Undo");
  await reach("a2,a22,a42");

  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  await saved.selectOption({ label: "Near" });
  await button("Rename query").click();
  await box.getByLabel("Show in the menu of Account nodes").uncheck();
  await button("Rename").click();
  await holds(() => !document.querySelector(".question .saved .note"));
  check(same((await kept()).find(({ label }) => label === "Near").offeredOn, []), "node actions: it is taken out of the menu again");
  await sparql.fill("SELECT ?a WHERE { ?a <near> ?b }");
  await button("Run query").click();
  await reach("a2,a3,a9");
  await button("Close").click();
  await openMenu("a3");
  check((await menu.getByRole("menuitem", { name: "Near", exact: true }).count()) === 0 && await menu.getByRole("menuitem", { name: "Near since", exact: true }).evaluate((item) => item.getAttribute("aria-disabled") === "true"), "node actions: a node that the source cannot find has it switched off");
  await page.keyboard.press("Escape");

  // One that someone else wrote: on a class, and with no input for a node.
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((each) => each.startsWith("cgv-queries:"));
    const turtle = JSON.stringify({ iri: "urn:theirs", label: "Theirs", sparql: "SELECT ?a WHERE { ?a <since> $since }", inputs: [{ name: "since", datatype: "http://www.w3.org/2001/XMLSchema#date" }], examples: [], offeredOn: ["Account"] });
    // And one that is kept under another IRI than its text has.
    const moved = JSON.stringify({ iri: "urn:before", label: "Moved", sparql: "SELECT ?a WHERE { $account <near> ?a }", inputs: [{ name: "account", classIri: "Account" }], examples: [], offeredOn: ["Account"] });
    localStorage.setItem(key, JSON.stringify([...JSON.parse(localStorage.getItem(key)), { iri: "urn:theirs", turtle }, { iri: "urn:moved", turtle: moved }]));
  });
  await page.reload();
  await openAccounts(page);
  await reach("a1,a2,a3");
  await openMenu("a1");
  check((await menu.getByRole("menuitem", { name: "Near since", exact: true }).count()) === 1 && (await menu.getByRole("menuitem", { name: "Theirs", exact: true }).count()) === 0, "node actions: a query that takes no node is not in the menu");
  await page.keyboard.press("Escape");
  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  await saved.selectOption({ label: "Theirs" });
  check((await box.getByText("In the menu of").count()) === 0, "node actions: and the Ask box does not say that it is");
  await button("Rename query").click();
  await box.getByLabel("Name", { exact: true }).fill("Theirs, renamed");
  await button("Rename").click();
  await holds(() => document.querySelector(".question .saved select").selectedOptions[0].textContent === "Theirs, renamed");
  check(same((await kept()).find(({ iri }) => iri === "urn:theirs").offeredOn, ["Account"]), "node actions: a new name leaves the classes that it is on");
  await saved.selectOption({ label: "Moved" });
  await button("Rename query").click();
  await box.getByLabel("Name", { exact: true }).fill("Moved, renamed");
  await button("Rename").click();
  await holds(() => document.querySelector(".question .saved select").selectedOptions[0].textContent === "Moved, renamed");
  check(same((await kept()).find(({ iri }) => iri === "urn:moved")?.offeredOn, ["Account"]), "node actions: also of one that is written anew");
  await saved.selectOption({ label: "Near since" });
  await openMenu("a1");
  await menu.getByRole("menuitem", { name: "Near since", exact: true }).click();
  await page.getByRole("region", { name: "Action" }).getByText("since", { exact: true }).click();
  check(await page.evaluate(() => document.activeElement.closest("[aria-label=Action]") !== null && document.querySelectorAll(`[id="${document.activeElement.id}"]`).length === 1), "node actions: the name of an input belongs to the field beside it, also with the Ask box open");
  await page.keyboard.press("Escape");
  // The browser names the request that is to fail.
  const wrong = errors.filter((each) => !each.includes("status of 504"));
  check(wrong.length === 0, `node actions: no page errors ${wrong.join("; ")}`);
  await page.close();
}
{
  classes = [["Account", 1200], ["Bank", 1], ["Savings", 300]];
  counted = [{ id: "s3", source: "Account", target: "Account", property: "transfersTo", label: "Transfers to", attributes: { instanceCount: 1500 } }];
  const { page } = await open("worker", "arena.html?live");
  await page.waitForFunction(() => window.__cgvArena?.ids().length === 3 && window.__cgvArena.settled, null, { timeout: 15000 });
  await page.evaluate(() => {
    window.__written = new Set();
    const write = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...more) {
      window.__written.add(text);
      return write.call(this, text, ...more);
    };
  });
  await page.getByRole("button", { name: "Fit to screen", exact: true }).click();
  await page.mouse.wheel(0, 1);
  await page.waitForTimeout(500);
  const written = await page.evaluate(() => [...window.__written]);
  check(["Subclass of", "Held at", "Transfers to (1,500)", "Account (1,200)"].every((text) => written.includes(text)), `links of classes: with few edges each has its label, with its count if there is one (${written.join(", ")})`);
  // Of the lines, only loops are on this canvas. The rest of it is labels, in another color.
  const onLoop = await page.evaluate(() => {
    const canvas = document.querySelector("canvas.sigma-edgeLabels");
    const [box, at] = [canvas.getBoundingClientRect(), window.__cgvArena.screen("Account")];
    const scale = canvas.width / box.width;
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    for (let far = 10; far < 200; far++) {
      for (let turn = 0; turn < 8; turn++) {
        const [x, y] = [at.x + far * Math.cos((turn * Math.PI) / 4), at.y + far * Math.sin((turn * Math.PI) / 4)];
        const pixel = (Math.round((y - box.top) * scale) * canvas.width + Math.round((x - box.left) * scale)) * 4;
        if ([144, 161, 185, 255].every((value, i) => Math.abs(data[pixel + i] - value) < 8)) return { x, y };
      }
    }
    return null;
  });
  if (onLoop) await page.mouse.click(onLoop.x, onLoop.y);
  const card = page.locator('[aria-label="Edge"]');
  check(onLoop !== null && await card.waitFor({ timeout: 3000 }).then(() => true, () => false), "links of classes: a click on the loop of a class that is linked to itself selects the link");
  const words = await card.innerText().catch(() => "");
  check(/Links\s+1,500/.test(words) && !words.includes("instanceCount"), `links of classes: its panel says how many links there are (${words.replace(/\s+/g, " ")})`);
  await shot(page, "9-class-links");
  counted = [];
  await page.close();
}
{
  classes = [["Account", 1200], ["Bank", 1], ["Branch", 1], ["Savings", null], ["Vault", 0]];
  const { page } = await open("worker", "arena.html?live");
  const ids = () => page.evaluate(() => window.__cgvArena.ids().sort());
  const reach = (wanted) => page.waitForFunction((text) => window.__cgvArena?.ids().sort().join() === text && window.__cgvArena.settled, wanted, { timeout: 15000 }).then(() => true, () => false);
  const select = (id) => page.evaluate((id) => window.__cgvArena.select(id), id);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const start = "Account,Bank,Branch,Savings,Vault";
  check(await reach(start) && (await page.locator("#status").innerText()).startsWith("5 classes, 2 edges"), "classes: the page opens on the classes and what links them");
  check(await button("Class overview").isDisabled() && (await page.getByText("Subclass of").count()) > 0, "classes: the legend names the link to a parent class");
  await select("Account");
  check((await page.getByText("1,200", { exact: true }).count()) === 1 && (await button("Collapse").count()) === 0, "classes: the panel says how many instances there are");
  await shot(page, "9-classes");
  await select("Savings");
  check((await page.getByText("Not counted", { exact: true }).count()) === 1 && await button("Show instances").isEnabled(), "classes: one that was not counted says so, and can be opened");
  await select("Vault");
  check(await button("Show instances").isDisabled(), "classes: an empty one cannot be opened");

  const at = await page.evaluate(() => window.__cgvArena.screen("Account"));
  await page.mouse.click(at.x, at.y, { button: "right" });
  const items = await page.getByRole("menuitem").allInnerTexts();
  check(items.includes("Show instances") && !items.some((item) => /Expand|Collapse|Transfers/.test(item)), `classes: the menu offers what a class can do (${items.join(", ")})`);
  await page.getByRole("menuitem", { name: "Show instances" }).click();
  check(await reach("Bank,Branch,Savings,Vault,a1,a2,a3"), "classes: the instances take the place of their class, and the other classes stay");
  check((await page.locator("#status").innerText()).startsWith("4 classes, 3 nodes, 1 edge"), "classes: the status counts classes and nodes apart");
  await select("Bank");
  await button("Show instances").click();
  await reach("Branch,Savings,Vault,a1,a2,a3,b1");
  check((await page.evaluate(() => window.__cgvArena.edgeList())).some(({ source, target }) => source === "a1" && target === "b1"), "classes: instances of two classes are linked");
  await button("Undo").click();
  check(await reach("Bank,Branch,Savings,Vault,a1,a2,a3"), "classes: undo puts a class back in one step");
  await button("Class overview").click();
  check(await reach(start) && (await page.evaluate(() => window.__cgvArena.edges)) === 2 && (await page.getByText(/withheld by policy/).count()) === 0, "classes: one button goes back to all of them, and their notice");
  await button("Undo").click();
  check(await reach("Bank,Branch,Savings,Vault,a1,a2,a3"), "classes: and undo returns to the instances");

  const loads = () => asked.filter(({ path, body }) => path.endsWith("/load") && body.classIris).length;
  unlinked = true;
  await select("Bank");
  await button("Show instances").click();
  check(await reach("Branch,Savings,Vault,a1,a2,a3,b1") && (await page.getByText("Some sources gave no answer").count()) === 1, "classes: without the links the instances are there, and the page says something is missing");
  unlinked = false;
  await select("Branch");
  await button("Show instances").click();
  await reach("Savings,Vault,a1,a2,a3,b1,r1");
  check((await page.evaluate(() => window.__cgvArena.edgeList())).some(({ source, target }) => source === "a1" && target === "b1") && (await page.getByText("Some sources gave no answer").count()) === 0, "classes: links that come later are drawn, and the notice goes");
  await button("Undo").click();
  await reach("Branch,Savings,Vault,a1,a2,a3,b1");
  await select("Savings");
  await button("Show instances").click();
  await page.getByText(/could not be loaded/).waitFor({ timeout: 5000 }).catch(() => {});
  check((await page.getByText("Instances of Savings could not be loaded. No answer from crm.").count()) === 1 && (await ids()).includes("Savings"), "classes: one that could not be loaded is not said to be empty");

  await button("Class overview").click();
  await reach(start);
  const before = loads();
  await select("Bank");
  await button("Show instances").click();
  await reach("Account,Branch,Savings,Vault,b1");
  check(loads() - before === 1 && (await page.getByText("Some sources gave no answer").count()) === 0, "classes: one opened on its own is not loaded with those of before");
  await button("Undo").click();
  await reach(start);
  await page.evaluate(() => window.__cgvArena.select("Account"));
  const spot = await page.evaluate(() => window.__cgvArena.screen("Savings"));
  await page.keyboard.down("Shift");
  await page.mouse.click(spot.x, spot.y);
  await page.keyboard.up("Shift");
  await button("Show instances").click();
  await reach("Bank,Branch,Savings,Vault,a1,a2,a3");
  check((await page.getByText("No instances of Savings to show, with 2 sources withheld by policy.").count()) === 1 && loads() - before === 2, "classes: of several opened together, one without instances stays and is named");

  await page.evaluate(() => window.__cgvArena.select("a1"));
  for (const id of ["a2", "a3"]) {
    const place = await page.evaluate((id) => window.__cgvArena.screen(id), id);
    await page.keyboard.down("Shift");
    await page.mouse.click(place.x, place.y);
    await page.keyboard.up("Shift");
  }
  const place = await page.evaluate(() => window.__cgvArena.screen("a1"));
  await page.mouse.click(place.x, place.y, { button: "right" });
  await page.getByRole("menuitem", { name: "Remove from view" }).click();
  const emptied = await reach("Bank,Branch,Savings,Vault");
  check(emptied && (await page.getByText("2 sources withheld by policy", { exact: true }).count()) === 0, "classes: with no instances left, no notice is about them");

  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  const sparql = page.getByLabel("SPARQL");
  const example = await sparql.inputValue();
  await sparql.fill("SELECT ?parent");
  await sparql.press("Control+Enter");
  await reach("s2");
  await page.evaluate(() => window.__cgvArena.select("s2"));
  await button("Expand").click();
  await page.waitForFunction(() => window.__cgvArena.canUndo && !/loading/.test(document.getElementById("status").textContent), null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__cgvArena.select(null));
  check(await page.getByRole("complementary").getByText("Savings", { exact: true }).waitFor({ timeout: 3000 }).then(() => true, () => false), "ask: a node found by a parent class is drawn as its own class once that is known");
  await button("Close").click();
  await page.evaluate(() => window.__cgvArena.select("s2"));
  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  check((await sparql.inputValue()).includes("?parent"), "ask: what someone wrote is not replaced by an example");
  check(example.includes("?item a <") && !example.includes("<Account>"), "ask: the example is of a class with none below it");
  for (const query of ["SELECT ?above", "SELECT ?below", "SELECT ?above"]) {
    const before = asked.length;
    await sparql.fill(query);
    await sparql.press("Control+Enter");
    await page.waitForFunction(() => window.__cgvArena.ids().join() === "s1" && !document.querySelector(".question[aria-busy=true]"), null, { timeout: 5000 }).catch(() => {});
    check(asked.length === before + 1, `ask: ${query} is sent once`);
  }
  await page.evaluate(() => window.__cgvArena.select("s1"));
  const kept = await page.getByRole("complementary").innerText();
  check(kept.startsWith("Savings") && kept.includes("Nest egg") && !kept.includes("DE, 7"), "ask: a node keeps its class and its name after a query that says less of it");
  await page.close();
}
{
  uncounted = true;
  const { page } = await open("worker", "arena.html?live");
  const there = await page.waitForFunction(() => window.__cgvArena?.ids().sort().join() === "Account,Bank,Branch,Savings,Vault", null, { timeout: 15000 }).then(() => true, () => false);
  await page.evaluate(() => window.__cgvArena.select("Account"));
  check(there && (await page.getByText("The source gave no answer within 15 seconds.").count()) === 1 && (await page.getByText("Not counted", { exact: true }).count()) === 1, "classes: they are there even if counting them fails, and the page says why");
  await page.getByRole("button", { name: "Show instances", exact: true }).click();
  check(await page.waitForFunction(() => window.__cgvArena.ids().includes("a1"), null, { timeout: 5000 }).then(() => true, () => false), "classes: and can be opened");
  uncounted = false;
  await page.close();
}
{
  sources = 502;
  const { page } = await open("worker", "arena.html?live");
  const there = await page.waitForFunction(() => window.__cgvArena?.nodes > 1, null, { timeout: 15000 }).then(() => true, () => false);
  check(there && (await page.getByText("The graph service gave an answer that could not be read.").count()) === 1, "live: without the service the page says so, and the made-up graphs still work");
  await shot(page, "9-live-unlisted");
  await page.close();
}

{
  const { page, errors } = await open("worker", "arena.html");
  const settled = () => page.waitForFunction(() => window.__cgvArena?.settled && window.__cgvArena.nodes > 1, null, { timeout: 30000 });
  const card = page.getByRole("region", { name: "Theme" });
  const choice = card.getByRole("combobox");
  const named = () => choice.evaluate((select) => select.selectedOptions[0].textContent);
  const act = (name) => card.getByRole("button", { name, exact: true });
  const becomes = (name) => page.waitForFunction((n) => document.querySelector(".theme select")?.selectedOptions[0].textContent === n, name, { timeout: 5000 }).then(() => true, () => false);
  const importing = async (text) => card.getByLabel("Theme file").setInputFiles({ name: "a.theme.json", mimeType: "application/json", buffer: Buffer.from(text) });
  await settled();
  check((await act("Delete theme").isDisabled()) && (await act("Rename theme").isDisabled()), "themes: one that comes with the page cannot be renamed or deleted");

  await choice.selectOption("Restyled by hand");
  await act("Copy theme").click();
  await card.getByRole("textbox", { name: "Name" }).fill("Mine");
  await card.getByRole("textbox", { name: "Description" }).fill("For the audit");
  await act("Save copy").click();
  check((await becomes("Mine")) && (await card.getByText("For the audit", { exact: true }).count()) === 1, "themes: a copy is saved under its name and used");
  await act("Use as default").click();
  check(await becomes("Mine (default)"), "themes: a theme can be made the default");
  await shot(page, "14-themes");
  await page.reload();
  check(await becomes("Mine (default)"), "themes: the page starts in the default theme after a reload");
  await settled();

  const [file] = await Promise.all([page.waitForEvent("download"), act("Export theme").click()]);
  const theme = JSON.parse(readFileSync(await file.path(), "utf8"));
  check(file.suggestedFilename() === "mine.theme.json" && theme.themeVersion === "1.0" && theme.spec.label === "Mine" && !("layout" in theme.spec), "themes: a theme is exported as a file, without a layout");

  const places = () => page.evaluate(() => JSON.stringify(window.__cgvArena.positions()));
  const before = await places();
  theme.spec.label = "Given";
  theme.spec.styles.classes = { Account: { color: "#ff0000", shape: "square" }, Ledger: { color: "#00ff00", shape: "square" } };
  await importing(JSON.stringify(theme));
  const red = () => page.waitForFunction(() => document.querySelector(".inspector [fill='#ff0000']") !== null, null, { timeout: 5000 }).then(() => true, () => false);
  check((await becomes("Given")) && (await red()), "themes: an imported theme is used, beside the one that has its id");
  check((await card.getByText("1 part does not fit", { exact: true }).count()) === 1, "themes: a part for a class that the ontology lacks is set aside, and the card says so");
  check((await places()) === before, "themes: a change of theme moves no node");
  await card.getByText("1 part does not fit", { exact: true }).click();
  await shot(page, "14-themes-set-aside");

  for (const [text, why] of [["{", "It is not JSON"], [JSON.stringify({ specVersion: "1.0" }), "This is not a theme"], [JSON.stringify({ ...theme, spec: { ...theme.spec, styles: { classes: { Account: { size: 0 } } } } }), "must be greater than 0"]]) {
    await importing(text);
    check(await card.getByRole("alert").filter({ hasText: why }).waitFor({ timeout: 5000 }).then(() => true, () => false) && (await named()) === "Given", `themes: a file that is no good is refused and nothing changes (${why})`);
  }

  await act("Rename theme").click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  check((await becomes("Mine (default)")) && (await card.getByRole("textbox").count()) === 0, "themes: undo takes back a change of theme, and closes the form for the other one");
  await act("Delete theme").click();
  await card.getByRole("button", { name: "Delete", exact: true }).click();
  check((await becomes("Accounts by risk (default)")) && (await choice.locator("option", { hasText: "Mine" }).count()) === 0, "themes: with the default theme deleted the page's own is used");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  check((await becomes("Mine (deleted)")) && (await act("Delete theme").isDisabled()), "themes: undo brings the deleted theme back on screen");
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  check(await becomes("Accounts by risk (default)"), "themes: and redo goes on from there");
  check(errors.length === 0, `themes: no console errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
  await page.close();
}

{
  const { page, errors } = await open("worker", "arena.html");
  const settled = () => page.waitForFunction(() => window.__cgvArena?.settled && window.__cgvArena.nodes > 1, null, { timeout: 30000 });
  const holds = (what, given) => page.waitForFunction(what, given, { timeout: 5000 }).then(() => true, () => false);
  const legend = page.getByLabel("Graph legend");
  const card = page.getByRole("region", { name: "Theme" });
  const row = (name) => legend.getByRole("button", { name: new RegExp(`^${name}( \\(.*\\))?\\s*[\\d,]+`) });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const becomes = (name) => holds((n) => document.querySelector(".theme select")?.selectedOptions[0].textContent === n, name);
  /** The colors that the legend shows for the classes in its rows. */
  const fills = () => legend.evaluate((box) => Object.fromEntries([...box.querySelectorAll("button[aria-expanded][title] > span:first-child")].map((at) => [at.nextElementSibling.firstChild.textContent, at.querySelector("path")?.getAttribute("fill")])));
  const shows = (name, color) => holds(([n, c]) => [...document.querySelectorAll("[aria-label='Graph legend'] button[aria-expanded][title] > span:first-child")].some((at) => at.nextElementSibling.firstChild.textContent === n && at.querySelector("path, line")?.getAttribute(at.querySelector("path") ? "fill" : "stroke") === c), [name, color]);
  /** What a slider or a color picker does: some steps on the way, then the choice. */
  const settle = (label, ...values) => legend.getByLabel(label, { exact: true }).evaluate((input, all) => {
    const put = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    for (const value of all) { put.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, values);
  await settled();
  page.setDefaultTimeout(8000);
  const places = () => page.evaluate(() => JSON.stringify(window.__cgvArena.positions()));
  const [before, first, plain] = [await places(), await card.getByRole("combobox").evaluate((select) => select.selectedOptions[0].textContent.replace(" (default)", "")), await fills()];

  await row("Customer account").click();
  await shot(page, "15-legend-open");
  await settle("Color", "#112233", "#445566", "#ff0000");
  check((await shows("Customer account", "#ff0000")) && (await shows("Tier one customer", "#ff0000")), "legend: a color set on a class is on its subclass too");
  check((await shows("Vendor account", plain["Vendor account"])) && (await row("Customer account").innerText()).includes("(edited)"), "legend: the other classes keep theirs, and the class is marked as edited");
  check(await becomes(`${first} (default, edited)`), "legend: the theme is marked as edited");
  await row("Tier one customer").click();
  check((await legend.getByText("From Customer account", { exact: true }).count()) === 1, "legend: a class says which one its color is from");
  await legend.getByRole("button", { name: "Hexagon", exact: true }).click();
  await settle("Size", "20", "30");
  check(await holds(() => [...document.querySelectorAll("[aria-label='Graph legend'] button[aria-pressed='true']")].some((at) => at.title === "Hexagon")), "legend: a shape is chosen");
  await legend.getByRole("button", { name: /^Icon: / }).click();
  await legend.getByRole("button", { name: "star", exact: true }).click();
  check((await legend.getByRole("button", { name: "Icon: star", exact: true }).count()) === 1, "legend: an icon is chosen");
  await shot(page, "15-legend-edited");
  await legend.getByRole("button", { name: /^Select / }).click();
  const tier = Number((await row("Tier one customer").innerText()).match(/([\d,]+)\s*$/)[1].replace(",", ""));
  check(await holds((n) => window.__cgvArena.selected.length === n, tier), "legend: all nodes of a class are selected");
  await row("Transfers to").click();
  await settle("Width", "4", "6");
  await legend.getByRole("button", { name: "Dotted", exact: true }).click();
  await legend.getByLabel("Label", { exact: true }).selectOption("Amount");
  await legend.getByRole("button", { name: /^Select / }).click();
  const links = Number((await row("Transfers to").innerText()).match(/([\d,]+)\s*$/)[1].replace(",", ""));
  check(await holds((n) => window.__cgvArena.selectedEdges === n && window.__cgvArena.selected.length === 0, links), "legend: all edges of a relationship are selected");
  await shot(page, "15-legend-relationship");
  check((await places()) === before, "legend: no change moves a node");
  await button("Switch to dark mode").click();
  await shot(page, "15-legend-dark");
  await button("Switch to light mode").click();
  await page.setViewportSize({ width: 360, height: 800 });
  await row("Transfers to").scrollIntoViewIfNeeded();
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "legend: the open editor fits a page of 360 pixels");
  await shot(page, "15-legend-narrow");
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.reload();
  check((await becomes(`${first} (default, edited)`)) && (await shows("Customer account", "#ff0000")), "legend: changes that are not saved are there after a reload");
  await settled();
  await row("Customer account").click();
  await legend.getByRole("button", { name: "Revert", exact: true }).click();
  check((await shows("Customer account", plain["Customer account"])) && (await row("Transfers to").innerText()).includes("(edited)"), "legend: one class goes back to the theme, and the other changes stay");
  await button("Undo").click();
  check(await shows("Customer account", "#ff0000"), "legend: undo takes that back");
  await settle("Color", "#00aa00", "#0000ff");
  await shows("Customer account", "#0000ff");
  await button("Undo").click();
  check(await shows("Customer account", "#ff0000"), "legend: a change of color is one step of undo");
  await settle("Size", "33");
  await legend.getByLabel("Size", { exact: true }).focus();
  const sized = (size) => holds((n) => document.querySelector("[aria-label='Graph legend'] input[type=range]")?.value === n, size);
  const big = await sized("33");
  await page.keyboard.press("Control+z");
  const back = await holds(() => document.querySelector("[aria-label='Graph legend'] input[type=range]").value !== "33");
  check(big && back, "legend: the undo key works while a slider has the focus");

  await card.getByRole("combobox").selectOption("Restyled by hand");
  check((await card.getByRole("alertdialog", { name: "Changes not saved" }).count()) === 1 && (await becomes(`${first} (default, edited)`)), "legend: another theme is not chosen before the changes are saved or dropped");
  await shot(page, "15-legend-leave");
  await card.getByRole("button", { name: "Discard", exact: true }).click();
  check(await becomes("Restyled by hand"), "legend: the changes are dropped if asked");
  await button("Undo").click();
  check((await becomes(`${first} (default, edited)`)) && (await shows("Customer account", "#ff0000")), "legend: undo brings back the theme and its changes");
  await button("Save as new theme").click();
  await card.getByRole("textbox", { name: "Name" }).fill("Red");
  await button("Save copy").click();
  check((await becomes("Red")) && (await shows("Customer account", "#ff0000")), "legend: the changes are saved as a new theme, which looks the same");
  await settle("Color", "#00aa00");
  await shows("Customer account", "#00aa00");
  await button("Save changes").click();
  check((await becomes("Red")) && (await shows("Customer account", "#00aa00")), "legend: changes to a theme of one's own are saved in it");
  await button("Undo").click();
  await button("Undo").click();
  check((await shows("Customer account", "#ff0000")) && (await becomes("Red (edited)")), "legend: undo goes behind the last save, and says that the theme is saved otherwise");
  await button("Discard").click();
  check((await shows("Customer account", "#00aa00")) && (await becomes("Red")), "legend: and discarding goes back to what is saved");

  /** What another tab does to the saved themes. */
  const elsewhere = (change) => page.evaluate((text) => {
    const key = Object.keys(localStorage).find((each) => each.startsWith("cgv-themes:"));
    const saved = JSON.parse(localStorage.getItem(key));
    new Function("saved", text)(saved);
    localStorage.setItem(key, JSON.stringify(saved));
  }, change);
  const theme = (name) => card.getByRole("button", { name, exact: true });
  const rename = async (name) => {
    await theme("Rename theme").click();
    await card.getByRole("textbox", { name: "Name" }).fill(name);
    await theme("Rename").click();
  };
  await elsewhere('saved.themes[0].spec.styles.classes.VendorAccount = { color: "#123456" }');
  await rename("Crimson");
  check((await becomes("Crimson")) && (await shows("Vendor account", "#123456")), "legend: a rename keeps what another tab has saved since, and shows it");
  await settle("Color", "#aa00aa");
  await shows("Customer account", "#aa00aa");
  await elsewhere('saved.themes[0].spec.styles.classes.VendorAccount = { color: "#654321" }');
  await button("Save changes").click();
  check((await becomes("Crimson")) && (await shows("Vendor account", "#654321")) && (await shows("Customer account", "#aa00aa")), "legend: changes are saved on top of what another tab has saved since");
  await elsewhere('saved.themes = []');
  await rename("Gone");
  check((await card.getByRole("alert").filter({ hasText: "deleted elsewhere" }).count()) === 1 && (await becomes("Crimson (deleted)")), "legend: a theme that another tab deleted is not saved again by a rename");
  await card.getByRole("button", { name: "Cancel", exact: true }).click();
  await elsewhere('const spec = { specVersion: "1.0", ontologyRef: { system: "external", ontology_id: "harness-accounts", version: "v1" } }; saved.themes = [{ themeVersion: "1.0", spec: { ...spec, id: "restyled", label: "Twin", styles: { classes: { Account: { color: "#0000aa", borderColor: "#0000aa" } } } } }, { themeVersion: "1.0", spec: { ...spec, id: "odd", label: 7, styles: {} } }]');
  await page.reload();
  await settled();
  check((await card.getByRole("combobox").locator("option", { hasText: "odd" }).count()) === 1, "legend: a saved theme whose name is no text does not stop the page");
  await card.getByRole("combobox").selectOption("Twin");
  check((await becomes("Twin")) && (await shows("Vendor account", "#0000aa")), "legend: a saved theme with the id of one of the page's own can be chosen");
  await row("Vendor account").click();
  await settle("Color", "#ff0000");
  check(await holds(() => [...document.querySelectorAll("[aria-label='Graph legend'] path[fill='#ff0000']")].some((at) => at.getAttribute("stroke") === "#d10000")), "legend: a new color has a border of its shade, and not the one that the theme sets");
  await button("Discard").click();
  await becomes("Twin");
  await theme("Delete theme").click();
  await theme("Delete").click();
  await becomes(first + " (default)");
  await page.reload();
  await settled();
  check((await card.getByRole("combobox").locator("option", { hasText: "Twin" }).count()) === 0, "legend: and deleted");

  const DRAFT = "cgv-theme-draft:harness-accounts";
  const THEMES = "cgv-themes:harness-accounts";
  /** Opens the page on what a visit before this one left behind. */
  const reopen = async (themes, draft) => {
    await page.evaluate((all) => all.forEach(([key, text]) => localStorage.setItem(key, text)), [[THEMES, themes], [DRAFT, draft]]);
    await page.reload();
    await settled();
    await page.waitForTimeout(300);
  };
  const made = (id, styles) => ({ themeVersion: "1.0", spec: { specVersion: "1.0", id, label: id, ontologyRef: { system: "external", ontology_id: "harness-accounts", version: "v1" }, styles } });
  const waits = () => page.evaluate((key) => localStorage.getItem(key), DRAFT);
  const says = async (text) => (await card.getByRole("alert").filter({ hasText: text }).count()) === 1;
  const edits = { styles: { classes: { Account: { color: "#ff0000" } } } };
  const saved = JSON.stringify({ themes: [made("Kept", {})], defaultId: "Kept" });

  const broken = JSON.stringify({ theme: made("Broken", { classes: { Account: { size: 0 } } }), edits, behind: false });
  await reopen(saved, broken);
  check((await says("cannot be used")) && (await becomes("Kept (default)")) && (await waits()) === broken, "legend: changes to a theme that cannot be used now are kept for later");
  const shapeless = JSON.stringify({ theme: made("Kept", {}), edits: { styles: { classes: { Account: { color: 5 } } } }, behind: false });
  await reopen(saved, shapeless);
  check((await becomes("Kept (default)")) && (await waits()) === shapeless, "legend: changes in a wrong shape do not stop the page");
  await reopen(saved, "{");
  check((await says("cannot be read")) && (await becomes("Kept (default)")), "legend: with changes that cannot be read the page starts in the default theme");
  const earlier = JSON.stringify({ theme: made("Kept", { classes: { Account: { color: "#0000ff" } } }), edits: {}, behind: true });
  await reopen("{", earlier);
  check((await says("saved themes cannot be read")) && (await waits()) === earlier, "legend: a draft is left as it is while the saved themes cannot be read");
  await page.evaluate(([key, text]) => localStorage.setItem(key, text), [THEMES, saved]);
  await page.reload();
  check((await becomes("Kept (default, edited)")) && (await shows("Vendor account", "#0000ff")), "legend: and is there again once they can");
  await button("Discard").click();
  await becomes("Kept (default)");
  const twin = made("restyled", {});
  twin.spec.label = "Twin";
  await reopen(JSON.stringify({ themes: [twin], defaultId: "restyled" }), JSON.stringify({ theme: twin, edits: {}, behind: false }));
  await card.getByRole("combobox").selectOption("Twin");
  await theme("Delete theme").click();
  await theme("Delete").click();
  check(await holds((key) => { const { themes, defaultId } = JSON.parse(localStorage.getItem(key)); return themes.length === 0 && defaultId === "restyled"; }, THEMES), "legend: deleting it leaves the page's own theme of that id as the default");
  await page.reload();
  check(!(await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith("cgv-theme-draft:")))), "legend: nothing is kept for later once there are no changes");
  check(errors.length === 0, `legend: no console errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
  await page.close();
}

{
  const { page, errors } = await open("worker", "arena.html");
  const settled = () => page.waitForFunction(() => window.__cgvArena?.settled && window.__cgvArena.nodes > 1, null, { timeout: 30000 });
  const holds = (what, given) => page.waitForFunction(what, given, { timeout: 5000 }).then(() => true, () => false);
  const legend = page.getByLabel("Graph legend");
  const card = page.getByRole("region", { name: "Theme" });
  const rules = legend.locator("section").filter({ has: page.getByRole("heading", { name: "Rules", exact: true }) });
  const press = (name) => rules.getByRole("button", { name, exact: true }).click();
  const field = (name) => rules.getByLabel(name, { exact: true });
  /** The rows as they stand: name and count. */
  const rows = () => rules.locator("button[aria-expanded][title]").evaluateAll((all) => all.map((at) => [at.children[1].textContent, at.children[2].textContent]));
  const become = (want) => holds((w) => {
    const box = [...document.querySelectorAll("[aria-label='Graph legend'] section")].find((at) => at.querySelector("h3").textContent === "Rules");
    return box && JSON.stringify([...box.querySelectorAll("button[aria-expanded][title]")].map((at) => [at.children[1].textContent, at.children[2].textContent])) === w;
  }, JSON.stringify(want));
  const open1 = (name) => rules.getByRole("button", { name: new RegExp(`^${name.replace(/[()]/g, "\\$&")}`) }).click();
  const tool = (name) => page.getByRole("button", { name, exact: true }).click();
  const fill = async (name, value) => { await field(name).fill(value); await field(name).press("Enter"); };
  await settled();
  page.setDefaultTimeout(8000);
  const places = () => page.evaluate(() => JSON.stringify(window.__cgvArena.positions()));
  const [before, plain] = [await places(), await rows()];
  const [risk, large] = plain;
  check(plain.length === 2 && Number(risk[1]) > 0 && Number(large[1]) > 0, `rules: all are listed with what each one did: ${JSON.stringify(plain)}`);

  await open1(risk[0]);
  await shot(page, "16-rule-open");
  await press("Turn off");
  check(await become([[risk[0], "Off"], large]), "rules: one is turned off");
  await press("Turn on");
  check(await become(plain), "rules: and on again");
  await press("Move down");
  check(await become([large, risk]), "rules: one is moved");
  await fill("Value", "0.5");
  check(await holds((n) => [...document.querySelectorAll("[aria-label='Graph legend'] button[aria-expanded='true']")].some((at) => Number(at.children[2].textContent) > n), Number(risk[1])), "rules: a lower limit takes in more nodes");

  await press("Add rule");
  check(await holds(() => document.activeElement?.value === "New rule"), "rules: the name of a new rule is asked for first");
  check((await rows()).at(-1).join() === "New rule,0", "rules: a new rule does nothing until it has a value");
  await fill("Name", "Banks in one place");
  await field("For").selectOption({ label: "Bank" });
  await shot(page, "16-rule-new");
  const [property] = await field("If").locator("option").allTextContents();
  await field("Comparison").selectOption({ label: "has a value" });
  check(await holds(() => { const at = document.querySelector("[aria-label='Graph legend'] button[aria-expanded='true']"); return at.children[1].textContent === "Banks in one place" && Number(at.children[2].textContent) > 0; }), `rules: a new rule applies to the nodes of its class (${property})`);
  await field("Add a change").selectOption({ label: "Shape" });
  await press("Hexagon");
  await field("Add a change").selectOption({ label: "Icon" });
  await rules.getByRole("button", { name: "Remove color", exact: true }).click();
  check(await holds(() => !document.querySelector("[aria-label='Graph legend'] button[aria-label='Remove color']")), "rules: what a rule changes can be added and removed");
  await shot(page, "16-rule-made");
  await tool("Switch to dark mode");
  await shot(page, "16-rule-dark");
  await tool("Switch to light mode");
  await page.setViewportSize({ width: 360, height: 800 });
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "rules: the open editor fits a page of 360 pixels");
  await page.setViewportSize({ width: 1280, height: 800 });
  const made = await rows();
  await page.reload();
  check(await become(made), "rules: changes that are not saved are there after a reload");
  await settled();
  await open1("Banks in one place");
  await press("Delete");
  check(await become(made.slice(0, 2)), "rules: one is deleted");
  await tool("Undo");
  check(await become(made), "rules: undo brings it back");
  await open1(large[0]);
  await press("Delete");
  check(await become(made.slice(1)), "rules: a rule of the theme is deleted");
  await card.getByRole("button", { name: "Save as new theme", exact: true }).click();
  await card.getByLabel("Name", { exact: true }).fill("Own rules");
  await card.getByRole("button", { name: "Save copy", exact: true }).click();
  check(await holds(() => document.querySelector(".theme select").selectedOptions[0].textContent === "Own rules") && (await become(made.slice(1))), "rules: they are saved with the theme, in their order");
  const stored = (change) => page.evaluate((how) => {
    const key = Object.keys(localStorage).find((each) => each.startsWith("cgv-themes:"));
    const kept = JSON.parse(localStorage.getItem(key));
    const rules = kept.themes.find((theme) => theme.spec.label === "Own rules").spec.styles.rules;
    if (how) { new Function("rules", how)(rules); localStorage.setItem(key, JSON.stringify(kept)); }
    return rules;
  }, change);
  await open1("Banks in one place");
  await press("Turn off");
  // Someone else changes the other rule and adds one. A label that this ontology lacks is set aside.
  await stored("rules[0].apply.size = 31; rules[0].apply.labelAttribute = 'gone'; rules[1].apply.labelAttribute = 'gone'; rules.push({ ...rules[0], id: 'theirs', label: 'Theirs', priority: 50 })");
  await card.getByRole("button", { name: "Save changes", exact: true }).click();
  await holds(() => document.querySelector(".theme select").selectedOptions[0].textContent === "Own rules");
  const merged = (await stored()).map(({ label, enabled, apply }) => [label, enabled ?? true, apply.size ?? null, apply.labelAttribute ?? null]);
  check(JSON.stringify(merged) === JSON.stringify([[risk[0], true, 31, "gone"], ["Banks in one place", false, null, "gone"], ["Theirs", true, 31, "gone"]]), `rules: a change to one is saved, and the others stay as someone else saved them: ${JSON.stringify(merged)}`);
  await press("Turn on");
  await stored("rules.pop()");
  await card.getByRole("button", { name: "Save changes", exact: true }).click();
  await holds(() => document.querySelector(".theme select").selectedOptions[0].textContent === "Own rules");
  check(await become(made.slice(1)), "rules: one that someone else deleted does not come back");
  await press("Turn off");
  await press("Turn on");
  check(await holds(() => document.querySelector(".theme select").selectedOptions[0].textContent === "Own rules"), "rules: one that is turned off and on again is no change");
  await press("Turn off");
  await press("Revert rules");
  check((await become(made.slice(1))) && (await rules.getByRole("button", { name: "Revert rules", exact: true }).count()) === 0, "rules: all of them go back to the saved theme");
  await press("Add rule");
  await press("Delete");
  check(await holds(() => document.querySelector(".theme select").selectedOptions[0].textContent === "Own rules"), "rules: a rule that is made and deleted leaves no change");
  const bare = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((each) => each.startsWith("cgv-themes:"));
    const [{ spec, ...theme }] = JSON.parse(localStorage.getItem(key)).themes;
    return JSON.stringify({ ...theme, spec: { ...spec, id: "bare", label: "Bare", styles: {} } });
  });
  await card.getByLabel("Theme file").setInputFiles({ name: "bare.theme.json", mimeType: "application/json", buffer: Buffer.from(bare) });
  const named = (name) => holds((want) => document.querySelector(".theme select").selectedOptions[0].textContent === want, name);
  const imported = await named("Bare");
  await press("Add rule");
  const edited = await named("Bare (edited)");
  await press("Delete");
  check(imported && edited && (await named("Bare")) && (await become([])), "rules: nor does one in a theme that has no rules");
  check((await places()) === before, "rules: no change moves a node");
  check(errors.length === 0, `rules: no page errors ${errors.join("; ")}`);
  await page.close();
}

{
  const { page, errors } = await open("worker", "arena.html?saveTime=1500");
  const holds = (what, given) => page.waitForFunction(what, given, { timeout: 5000 }).then(() => true, () => false);
  const legend = page.getByLabel("Graph legend");
  const card = page.getByRole("region", { name: "Theme" });
  const becomes = (name) => holds((n) => document.querySelector(".theme select")?.selectedOptions[0].textContent === n, name);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const fill = () => legend.getByRole("button", { name: /^Bank/ }).locator("path").first().getAttribute("fill");
  const pick = (color) => legend.getByLabel("Color", { exact: true }).evaluate((input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    for (const kind of ["input", "change"]) input.dispatchEvent(new Event(kind, { bubbles: true }));
  }, color);
  /** Whether a theme is saved with this color. */
  const isSaved = (c) => Object.entries(localStorage).some(([key, text]) => key.startsWith("cgv-themes:") && text.includes(c));
  const saved = (color) => page.evaluate(isSaved, color);
  await page.waitForFunction(() => window.__cgvArena?.settled && window.__cgvArena.nodes > 1, null, { timeout: 30000 });
  page.setDefaultTimeout(8000);
  await card.getByRole("button", { name: "Copy theme", exact: true }).click();
  await card.getByLabel("Name", { exact: true }).fill("Slow");
  await card.getByRole("button", { name: "Save copy", exact: true }).click();
  await becomes("Slow");
  await legend.getByRole("button", { name: /^Bank/ }).click();
  const first = await fill();

  await pick("#aa00aa");
  await becomes("Slow (edited)");
  await button("Save changes").click();
  await button("Undo").click();
  // At this point it says that nothing differs: it looks like the theme that is still saved.
  const back = await becomes("Slow");
  check(back && (await fill()) === first && !(await saved("#aa00aa")), "slow save: a change is taken back while it is saved");
  await holds(isSaved, "#aa00aa");
  check((await becomes("Slow (edited)")) && (await fill()) === first, `slow save: it stays taken back, and the saved theme differs: ${await fill()}, before ${first}`);

  await pick("#00aaaa");
  await button("Save changes").click();
  await legend.getByLabel("Shape", { exact: true }).getByRole("button", { name: "Circle", exact: true }).click();
  check((await holds(isSaved, "#00aaaa")) && (await becomes("Slow (edited)")) && (await fill()) === "#00aaaa", "slow save: a change made meanwhile is not saved, and lies on top");
  await button("Save changes").click();
  check(await becomes("Slow"), "slow save: it is saved with the next save");

  const rules = legend.locator("section").filter({ has: page.getByRole("heading", { name: "Rules", exact: true }) });
  const states = (list) => holds((want) => {
    const box = [...document.querySelectorAll("[aria-label='Graph legend'] section")].find((at) => at.querySelector("h3").textContent === "Rules");
    return JSON.stringify([...box.querySelectorAll("button[aria-expanded][title]")].map((at) => [at.children[1].textContent, at.children[2].textContent === "Off"])) === want;
  }, JSON.stringify(list));
  const [one, two] = await rules.locator("button[aria-expanded][title]").evaluateAll((all) => all.map((at) => at.children[1].textContent));
  await rules.locator("button[aria-expanded][title]").first().click();
  await rules.getByRole("button", { name: "Turn off", exact: true }).click();
  await button("Save changes").click();
  await rules.getByLabel("Name", { exact: true }).fill("Renamed");
  await rules.getByLabel("Name", { exact: true }).press("Enter");
  await holds(() => Object.entries(localStorage).some(([key, text]) => key.startsWith("cgv-themes:") && text.includes('"enabled":false')));
  await page.waitForTimeout(300);
  const later = (await becomes("Slow (edited)")) && (await states([["Renamed", true], [two, false]]));
  await rules.getByRole("button", { name: "Revert rules", exact: true }).click();
  check(later && (await states([[one, true], [two, false]])) && (await becomes("Slow")), "slow save: a rule that is changed meanwhile lies on top of the theme as it was saved");
  check(errors.length === 0, `slow save: no page errors ${errors.join("; ")}`);
  await page.close();
}

{
  const { page, errors } = await open("worker", "arena.html");
  const legend = page.getByLabel("Graph legend");
  const row = (name) => legend.getByRole("button", { name: new RegExp(`^${name}`) });
  const undo = () => page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.waitForFunction(() => window.__cgvArena?.settled && window.__cgvArena.nodes > 1, null, { timeout: 30000 });
  page.setDefaultTimeout(8000);
  /** The size of what is drawn for the node under the pointer. */
  const box = async (id) => {
    await page.mouse.move(5, 5);
    const at = await page.evaluate((node) => window.__cgvArena.screen(node), id);
    await page.mouse.move(at.x, at.y, { steps: 3 });
    await page.waitForTimeout(250);
    return page.evaluate(() => {
      const canvas = document.querySelector("canvas.sigma-hovers");
      const { width, height } = canvas;
      const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
      let [top, bottom] = [height, -1];
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[4 * (y * width + x) + 3] === 255) { top = Math.min(top, y); bottom = y; break; }
      return Math.max(0, bottom - top + 1) / devicePixelRatio;
    });
  };
  const id = await page.evaluate(() => window.__cgvArena.ids().find((each) => each.includes("Account")));
  const plain = await box(id);
  for (const name of ["Customer account", "Vendor account"]) {
    await row(name).click();
    await legend.getByRole("button", { name: "On hover: name only", exact: true }).click();
    for (const property of ["Risk score", "Name"]) await legend.getByLabel(property, { exact: true }).check();
  }
  check(await legend.getByRole("button", { name: "On hover: Risk score, Name", exact: true }).isVisible(), "hover: the legend has the properties in the order that they were chosen");
  await shot(page, "17-hover-chosen");
  const more = await box(id);
  await shot(page, "17-hover");
  check(plain > 20 && plain < 32 && more > plain + 15, `hover: the properties of a class are shown under the name of its node: ${plain}, then ${more} pixels high`);
  // The box of the node furthest to the right goes to its left, and its label is not there twice.
  const last = await page.evaluate(() => window.__cgvArena.ids().filter((each) => each.includes("Account")).sort((a, b) => window.__cgvArena.screen(b).x - window.__cgvArena.screen(a).x)[0]);
  await box(last);
  const sides = await page.evaluate((node) => {
    const at = window.__cgvArena.screen(node);
    const frame = document.querySelector(".canvas").getBoundingClientRect();
    const inked = (name, from) => {
      const { data } = document.querySelector(`canvas.sigma-${name}`).getContext("2d").getImageData((at.x - frame.left + from) * devicePixelRatio, (at.y - frame.top - 6) * devicePixelRatio, 60 * devicePixelRatio, 12 * devicePixelRatio);
      return data.some((value, i) => i % 4 === 3 && value > 0);
    };
    return { boxLeft: inked("hovers", -90), boxRight: inked("hovers", 30), labelLeft: inked("labels", -90), labelRight: inked("labels", 30) };
  }, last);
  await shot(page, "17-hover-edge");
  check(sides.boxLeft && !sides.boxRight && !sides.labelLeft && !sides.labelRight, `hover: at the edge the box is on the other side, and the label is not drawn twice: ${JSON.stringify(sides)}`);
  await page.mouse.move(5, 5);

  const drawn = async () => { await page.mouse.move(5, 5); await page.waitForTimeout(300); return (await page.locator(".canvas").screenshot()).toString("base64"); };
  await row("Transfers to").click();
  const arrows = legend.getByLabel("Arrow", { exact: true });
  const one = await drawn();
  check((await arrows.getByRole("button", { name: "To the target", exact: true }).getAttribute("aria-pressed")) === "true", "arrows: an edge has one at its target by itself");
  const seen = [one];
  for (const name of ["Both ways", "To the source", "No arrow"]) {
    await arrows.getByRole("button", { name, exact: true }).click();
    seen.push(await drawn());
    await shot(page, `17-arrow-${name.replaceAll(" ", "-").toLowerCase()}`);
  }
  check(new Set(seen).size === 4, "arrows: each choice draws the edges in its own way");
  for (let i = 0; i < 3; i++) await undo();
  check((await drawn()) === one, "arrows: undo goes back to the first");
  check(errors.length === 0, `arrows: no page errors ${errors.join("; ")}`);
  await page.close();
}

{
  const rule = (id, label, value, size, more = {}) => ({ id: `urn:${id}`, label, scope: "node", class: "Account", when: { property: "number", op: ">=", value }, apply: { size }, ...more });
  [sources, classes] = [200, [["Account", 3]]];
  carried = { classes: { Account: { shape: "square" }, Gone: { size: 3 } }, rules: [rule("large", "Large", 2, 30, { enabled: true }), rule("wrong", "Wrong", 2, "big"), rule("all", "All", 1, 12, { priority: 20 })] };
  asked.length = 0;
  const { page, errors } = await open("worker", "arena.html?live");
  page.setDefaultTimeout(8000);
  const holds = (what, given) => page.waitForFunction(what, given, { timeout: 5000 }).then(() => true, () => false);
  const legend = page.getByLabel("Graph legend");
  const card = page.getByRole("region", { name: "Theme" });
  const rules = legend.locator("section").filter({ has: page.getByRole("heading", { name: "Rules", exact: true }) });
  const press = (name) => rules.getByRole("button", { name, exact: true }).click();
  const has = async (name) => (await rules.getByRole("button", { name, exact: true }).count()) > 0;
  const openRule = (name) => rules.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  const become = (want) => holds((w) => {
    const box = [...document.querySelectorAll("[aria-label='Graph legend'] section")].find((at) => at.querySelector("h3").textContent === "Rules");
    return box && [...box.querySelectorAll("[title]")].filter((at) => at.children.length >= 3).map((at) => `${at.children[1].textContent} ${at.children[2].textContent}`).join() === w;
  }, want);
  const themed = (name) => holds((n) => document.querySelector(".theme select").selectedOptions[0].textContent === n, name);
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((each) => each.startsWith("cgv-themes:")))).themes[0].spec.styles.rules?.map(({ id, label, enabled }) => [id, label, enabled ?? true]) ?? null);
  const save = () => card.getByRole("button", { name: "Save changes", exact: true }).click();
  await openAccounts(page);
  const first = "Whole class 0,Proposed 0,Large 2,All 3";
  check(await become(first), `ontology look: its rules are in the legend, below those of the page: ${await rules.innerText()}`);
  await card.getByText("2 styles of the ontology are not used", { exact: true }).click();
  const why = await card.locator("details li").allInnerTexts();
  check(why.length === 2 && why.some((each) => each.startsWith('Rule "Wrong": ')) && why.some((each) => each.includes('"Gone"')), `ontology look: what cannot be used is listed with the reason: ${why.join(" | ")}`);
  await shot(page, "18-ontology-look");
  await legend.getByRole("button", { name: /^Account/ }).click();
  check((await legend.getByRole("button", { name: "Square", exact: true }).getAttribute("aria-pressed")) === "true", "ontology look: a class has the shape that the ontology gives it");
  await openRule("Large");
  check((await rules.getByText("From the ontology", { exact: true }).count()) === 1 && !(await has("Delete")) && !(await has("Move up")) && !(await has("Revert")), "ontology look: a rule says where it is from, and cannot be deleted or moved");
  await shot(page, "18-ontology-rule");
  await press("Turn off");
  check(await become("Whole class 0,Proposed 0,Large Off,All 3") && (await has("Revert")), "ontology look: a rule can be turned off");
  await press("Turn on");
  check((await themed("Automatic (default)")) && (await become(first)), "ontology look: turned on again, it is no change");
  await rules.getByLabel("Name", { exact: true }).fill("Larger");
  await rules.getByLabel("Name", { exact: true }).press("Enter");
  const changed = "Whole class 0,Proposed 0,Larger 2,All 3";
  check(await become(changed), "ontology look: a changed rule keeps its place");
  await press("Add rule");
  check((await has("Move up")) && await rules.getByRole("button", { name: "Move up", exact: true }).isDisabled(), "ontology look: a rule of the theme does not go above those of the ontology");
  await press("Delete");
  await card.getByRole("button", { name: "Save as new theme", exact: true }).click();
  await card.getByLabel("Name", { exact: true }).fill("Mine");
  await card.getByRole("button", { name: "Save copy", exact: true }).click();
  check((await themed("Mine")) && (await become(changed)), "ontology look: and keeps it in a saved theme");
  check(JSON.stringify(await stored()) === '[["urn:large","Larger",true]]', `ontology look: the theme has that rule only: ${JSON.stringify(await stored())}`);
  // The theme's copy has a label that this version of the ontology lacks.
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((each) => each.startsWith("cgv-themes:"));
    const kept = JSON.parse(localStorage.getItem(key));
    kept.themes[0].spec.styles.rules[0].apply.labelAttribute = "gone";
    localStorage.setItem(key, JSON.stringify(kept));
  });
  await page.reload();
  await card.getByRole("combobox").selectOption({ label: "Mine" });
  await openAccounts(page);
  await become(changed);
  await openRule("Larger");
  await press("Revert");
  check(await become(first), "ontology look: it goes back to what the ontology says");
  await save();
  check((await themed("Mine")) && (await stored()) === null && (await become(first)), `ontology look: which the theme then leaves to the ontology: ${JSON.stringify(await stored())}`);
  await openRule("All");
  await press("Turn off");
  await save();
  check((await themed("Mine")) && JSON.stringify(await stored()) === '[["urn:all","All",false]]' && (await become("Whole class 0,Proposed 0,Large 2,All Off")), `ontology look: a theme can turn one off: ${JSON.stringify(await stored())}`);
  check(errors.length === 0, `ontology look: no page errors ${errors.join("; ")}`);
  carried = null;
  await page.close();
}

{
  const near = "SELECT ?near WHERE { $account <near> ?near }";
  const query = (iri, label, more = {}) => ({ iri, turtle: JSON.stringify({ iri, label, sparql: near, inputs: [{ name: "account", classIri: "Account" }], examples: [], offeredOn: ["Account"], ...more }) });
  [sources, classes, unread] = [200, [["Account", 3]], false];
  offered = [query("urn:near", "Near"), query("urn:far", "Far"), query("urn:edge", "On an edge", { offeredOn: ["transfersTo"] }), query("urn:refused", "Refused", { sparql: `${near} MINUS` }), { iri: "urn:bad", turtle: "no Turtle" }, { iri: "", turtle: "none" }];
  asked.length = 0;
  const { page, errors } = await open("worker", "arena.html?live");
  page.setDefaultTimeout(8000);
  const box = page.getByLabel("Ask", { exact: true }).and(page.locator("section"));
  const button = (name) => box.getByRole("button", { name, exact: true });
  const [sparql, saved, dialog] = [box.getByLabel("SPARQL"), box.locator(".saved select"), box.getByRole("alertdialog")];
  const holds = (what, given) => page.waitForFunction(what, given, { timeout: 5000 }).then(() => true, () => false);
  const reach = (wanted) => holds((text) => window.__cgvArena?.ids().sort().join() === text && window.__cgvArena.settled, wanted);
  const lists = (want) => holds((text) => {
    const list = document.querySelector(".question .saved select");
    return list && [...list.options].map((each) => (each.parentElement.label ? `${each.parentElement.label}: ` : "") + each.textContent).join() === text;
  }, want.join());
  const text = async (key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "[]").map(({ iri, turtle }) => ({ iri, ...JSON.parse(turtle) })), key);
  const kept = () => text("cgv-queries:bank");
  const themed = () => page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((each) => each.startsWith("cgv-themes:")))).themes[0].queries.map(({ iri, turtle }) => [iri, JSON.parse(turtle).label]));
  const menu = page.getByRole("menu");
  const openMenu = async (id) => {
    const where = () => page.evaluate((node) => window.__cgvArena.screen(node), id);
    let at = await where();
    for (let tries = 20, was = null; tries > 0 && !(was && Math.hypot(was.x - at.x, was.y - at.y) < 0.5); tries -= 1) {
      await page.waitForTimeout(250);
      [was, at] = [at, await where()];
    }
    await page.mouse.click(at.x, at.y, { button: "right" });
    await menu.waitFor();
  };
  /** What the menu of a1 has of the queries here. */
  const offers = async (want) => {
    await openMenu("a1");
    const found = (await menu.getByRole("menuitem").allTextContents()).filter((each) => /^(Near|Far|Close|On an edge)/.test(each));
    await page.keyboard.press("Escape");
    return same(found.sort(), want) || (console.log("info  the menu has", found), false);
  };
  const toggle = () => page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  await openAccounts(page);
  await reach("a1,a2,a3");
  check(await offers(["Far", "Near"]), "ontology actions: a right-click on a node offers those of its class");
  await openMenu("a1");
  await shot(page, "19-ontology-actions");
  await menu.getByRole("menuitem", { name: "Near", exact: true }).click();
  check(await reach("a1,a2,a21,a3") && asked.at(-1).body.template === offered[0].turtle && asked.at(-1).body.nodes.account.keys.number === 1, "ontology actions: one runs as the ontology has it");

  await toggle();
  check(await lists(["Saved queries", "Ontology: Far", "Ontology: Near", "Ontology: On an edge"]), "ontology actions: they are among the saved queries, under a name of their own");
  await box.getByText("3 saved queries cannot be read", { exact: true }).click();
  check(same((await box.locator(".saved details li").allInnerTexts()).map((each) => each.trim()), ["Ontology, urn:refused: MINUS is not allowed in a template.", "Ontology, urn:bad: The saved query is not Turtle.", "Ontology: The saved query is not Turtle."]) && (await box.locator(".saved details button").count()) === 0, "ontology actions: one that cannot be read is told, takes no other along, and cannot be deleted");
  await saved.selectOption({ label: "On an edge" });
  check((await box.getByText("In the menu of").count()) === 0, "ontology actions: one on a relationship is not said to be in the menu of a node");
  await saved.selectOption({ label: "Far" });
  check(await box.getByText("In the menu of Account nodes.").isVisible() && await button("Rename query").isVisible() && (await button("Delete query").count()) + (await button("Revert query").count()) === 0, "ontology actions: one can be renamed, and not deleted");
  await shot(page, "19-ontology-query");
  await button("Rename query").click();
  check((await box.getByLabel("Keep in").count()) === 0, "ontology actions: with a theme that cannot be changed, a change is the reader's own");
  await box.getByLabel("Show in the menu of Account nodes").uncheck();
  await button("Rename").click();
  check(await lists(["New query", "My queries: Far", "Ontology: Near", "Ontology: On an edge"]) && same((await kept()).map(({ iri, offeredOn }) => [iri, offeredOn]), [["urn:far", []]]), `ontology actions: a copy goes before the one of the ontology: ${JSON.stringify(await kept())}`);
  check(await offers(["Near"]), "ontology actions: one can be taken out of the menu");
  await page.reload();
  await openAccounts(page);
  await reach("a1,a2,a3");
  check(await offers(["Near"]), "ontology actions: and stays out of it");
  await toggle();
  await saved.selectOption({ label: "Far" });
  await button("Revert query").click();
  check(await dialog.getByText('Replace "Far" with the one in the ontology? This cannot be undone.', { exact: true }).isVisible(), "ontology actions: before a copy is dropped, it is said what takes its place");
  await shot(page, "19-ontology-revert");
  await dialog.getByRole("button", { name: "Revert", exact: true }).click();
  check(await lists(["New query", "Ontology: Far", "Ontology: Near", "Ontology: On an edge"]) && (await kept()).length === 0 && (await saved.evaluate((list) => list.selectedOptions[0].textContent)) === "Far", "ontology actions: then the ontology's is back, also in the box");
  check(await offers(["Far", "Near"]), "ontology actions: and back in the menu");

  const card = page.getByRole("region", { name: "Theme" });
  await card.getByRole("button", { name: "Copy theme", exact: true }).click();
  await card.getByRole("textbox", { name: "Name" }).fill("Mine");
  await card.getByRole("button", { name: "Save copy", exact: true }).click();
  await holds(() => document.querySelector(".theme select").selectedOptions[0].textContent === "Mine");
  await saved.selectOption({ label: "Near" });
  await sparql.fill(`${near} LIMIT 5`);
  await button("Save changes").click();
  check(await lists(["New query", "Mine: Near", "Ontology: Far", "Ontology: On an edge"]) && same(await themed(), [["urn:near", "Near"]]) && (await kept()).length === 0, "ontology actions: a change goes into the theme in use, if that takes it");
  await saved.selectOption({ label: "Far" });
  await button("Rename query").click();
  check((await box.getByLabel("Keep in").evaluate((list) => list.selectedOptions[0].textContent)) === 'Theme "Mine"', "ontology actions: the reader chooses where a renamed one is kept");
  await box.getByLabel("Keep in").selectOption("own");
  await box.getByLabel("Name", { exact: true }).fill("Close");
  await button("Rename").click();
  check(await lists(["New query", "Mine: Near", "My queries: Close", "Ontology: On an edge"]) && (await kept())[0]?.iri === "urn:far" && same((await kept())[0].offeredOn, ["Account"]), "ontology actions: a new name leaves it in the menu");
  check(await offers(["Close", "Near"]), "ontology actions: the menu has what goes before, once");
  await openMenu("a1");
  await menu.getByRole("menuitem", { name: "Near", exact: true }).click();
  await reach("a1,a2,a21,a3");
  check(JSON.parse(asked.at(-1).body.template).sparql.endsWith("LIMIT 5"), "ontology actions: and runs it as it was changed");
  await card.getByRole("combobox").first().selectOption({ label: "Automatic (default)" });
  check(await lists(["New query", "My queries: Close", "Ontology: Near", "Ontology: On an edge"]), "ontology actions: with another theme the ontology's is there again");
  await saved.selectOption({ label: "On an edge" });
  await button("Rename query").click();
  await box.getByLabel("Show in the menu of Account nodes").check();
  await button("Rename").click();
  check(await lists(["New query", "My queries: Close", "My queries: On an edge", "Ontology: Near"]) && same((await kept())[1].offeredOn, ["transfersTo", "Account"]), `ontology actions: put into a menu, one stays on its relationship: ${JSON.stringify((await kept())[1]?.offeredOn)}`);

  // The own ones cannot be read, and there are copies among them.
  await page.evaluate(() => {
    const own = JSON.parse(localStorage.getItem("cgv-queries:bank"));
    own.push({ iri: "urn:loose", turtle: JSON.stringify({ iri: "urn:loose", label: "Loose", sparql: "SELECT ?x WHERE { ?x <is> $v }", inputs: [{ name: "v" }], examples: [] }) });
    sessionStorage.setItem("own", JSON.stringify(own));
    localStorage.setItem("cgv-queries:bank", "{");
  });
  await page.reload();
  await openAccounts(page);
  await toggle();
  check(await lists(["Saved queries", "Ontology: Far", "Ontology: Near", "Ontology: On an edge"]), "ontology actions: they are there also if the reader's own cannot be read");
  await saved.selectOption({ label: "Far" });
  await button("Rename query").click();
  await box.getByLabel("Name", { exact: true }).fill("Written over");
  await page.evaluate(() => localStorage.setItem("cgv-queries:bank", sessionStorage.getItem("own")));
  await button("Rename").click();
  check(await box.getByText("Your own queries could not be read, so this is not saved. Try again.", { exact: true }).waitFor({ timeout: 5000 }).then(() => true, () => false) && same((await kept()).map(({ label }) => label), ["Close", "On an edge", "Loose"]), "ontology actions: then a change does not write over a copy that is not known");
  check(await lists(["New query", "My queries: Close", "My queries: Loose", "My queries: On an edge", "Ontology: Near"]), "ontology actions: and the copies are there once they can be read");
  await box.getByRole("button", { name: "Cancel", exact: true }).click();
  await saved.selectOption({ label: "Close" });
  await sparql.fill(`${near} LIMIT 9`);
  await button("Revert query").click();
  check(await dialog.getByText('Replace "Close" with the one in the ontology? What you changed since you saved is lost too. This cannot be undone.', { exact: true }).isVisible(), "ontology actions: it is said that a revert drops what is not saved");
  await dialog.getByRole("button", { name: "Revert", exact: true }).click();
  check(await lists(["New query", "My queries: Loose", "My queries: On an edge", "Ontology: Far", "Ontology: Near"]) && (await sparql.inputValue()) === near, "ontology actions: and then the box has what the ontology says");
  await page.evaluate(() => localStorage.setItem("cgv-queries:bank", JSON.stringify([...JSON.parse(localStorage.getItem("cgv-queries:bank")), { iri: "urn:far", turtle: "unread" }])));
  await page.reload();
  await openAccounts(page);
  await toggle();
  await saved.selectOption({ label: "Far" });
  await button("Rename query").click();
  await button("Rename").click();
  check(await box.getByText("There is a copy that cannot be read. Delete it to save this one.", { exact: true }).waitFor({ timeout: 5000 }).then(() => true, () => false) && (await page.evaluate(() => localStorage.getItem("cgv-queries:bank"))).includes('"unread"'), "ontology actions: a change does not write over a copy that cannot be read");
  await box.getByRole("button", { name: "Cancel", exact: true }).click();
  await saved.selectOption({ label: "Loose" });
  check((await box.getByLabel("Type of v").evaluate((list) => list.selectedOptions[0].textContent)) === "Text", "ontology actions: an input of no said type is a text");
  check(errors.length === 0, `ontology actions: no page errors ${errors.join("; ")}`);
  offered = null;
  await page.close();
}

{
  const query = (iri, label, sparql, inputs, offeredOn) => ({ iri, turtle: JSON.stringify({ iri, label, sparql, inputs, examples: [], offeredOn }) });
  const [CANVAS, decimal] = ["https://arango.ai/ns/conceptual-graph-visualizer#Canvas", "http://www.w3.org/2001/XMLSchema#decimal"];
  const [from, to] = ["sourceNode", "targetNode"].map((name) => ({ name, classIri: "Account" }));
  [sources, classes, unread] = [200, [["Account", 3], ["Bank", 1]], false];
  offered = [
    query("urn:through", "Through", "SELECT ?x WHERE { $sourceNode <near> ?x . ?x <near> $targetNode }", [from, to], ["transfersTo"]),
    query("urn:above", "Through with", "SELECT ?x WHERE { $targetNode <near> ?x . FILTER(?x > $least) }", [to, { name: "least", datatype: decimal }], ["transfersTo"]),
    query("urn:bank", "To a bank", "SELECT ?x WHERE { $targetNode <near> ?x }", [{ name: "targetNode", classIri: "Bank" }], ["transfersTo"]),
    query("urn:other", "Of another", "SELECT ?x WHERE { $targetNode <near> ?x }", [to], ["refersTo"]),
    query("urn:both", "Both", "SELECT ?x WHERE { $targetNode <near> ?x }", [to], ["refersTo", "transfersTo"]),
    query("urn:top", "Top", "SELECT ?top WHERE { ?top <is> ?x }", [], [CANVAS]),
    query("urn:least", "Top with", "SELECT ?top WHERE { ?top <risk> ?x . FILTER(?x > $least) }", [{ name: "least", datatype: decimal }], [CANVAS, "Account"]),
  ];
  asked.length = 0;
  const { page, errors } = await open("worker", "arena.html?live");
  page.setDefaultTimeout(8000);
  const box = page.getByLabel("Ask", { exact: true }).and(page.locator("section"));
  const button = (name) => box.getByRole("button", { name, exact: true });
  const [sparql, saved, menu, form] = [box.getByLabel("SPARQL"), box.locator(".saved select"), page.getByRole("menu"), page.getByRole("region", { name: "Action" })];
  const holds = (what, given) => page.waitForFunction(what, given, { timeout: 5000 }).then(() => true, () => false);
  const reach = (wanted) => holds((text) => window.__cgvArena?.ids().sort().join() === text && window.__cgvArena.settled, wanted);
  const queries = () => asked.filter(({ path }) => path.endsWith("/query")).map(({ body }) => body);
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem("cgv-queries:bank") ?? "[]").map(({ turtle }) => JSON.parse(turtle)));
  /** Opens the menu between two nodes, or on the empty canvas, and says which actions it has. */
  const openMenu = async (...ids) => {
    const where = () => page.evaluate((nodes) => {
      const frame = document.querySelector(".canvas").getBoundingClientRect();
      if (nodes.length === 0) return { x: frame.left + 12, y: frame.bottom - 12 };
      const at = nodes.map((node) => window.__cgvArena.screen(node));
      return { x: (at[0].x + at[1].x) / 2, y: (at[0].y + at[1].y) / 2 };
    }, ids);
    let at = await where();
    for (let tries = 20, was = null; tries > 0 && !(was && Math.hypot(was.x - at.x, was.y - at.y) < 0.5); tries -= 1) {
      await page.waitForTimeout(250);
      [was, at] = [at, await where()];
    }
    await page.mouse.click(at.x, at.y, { button: "right" });
    await menu.waitFor();
    return menu.getByRole("menuitem").evaluateAll((all) => all.filter((each) => /^(Through|To a|Of an|Top|Mine)/.test(each.textContent)).map((each) => each.textContent + (each.ariaDisabled === "true" ? ` (${each.title})` : "")));
  };
  const choose = (name) => menu.getByRole("menuitem", { name, exact: true }).click();
  await openAccounts(page);
  await reach("Bank,a1,a2,a3");
  const onEdge = await openMenu("a1", "a2");
  check(same(onEdge, ["Through", "Through with", "To a bank (Its query has no input that takes this selection.)"]), `edge actions: the menu of an edge has those of its relationship, and says why one cannot run: ${JSON.stringify(onEdge)}`);
  await shot(page, "20-edge-actions");
  await choose("Through");
  check(await reach("Bank,a1,a2,a3,a33") && same(Object.entries(queries().at(-1).nodes).map(([name, { keys }]) => [name, keys.number]).sort(), [["sourceNode", 1], ["targetNode", 2]]), "edge actions: one takes the nodes at both ends, and what it finds is added");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  check(await reach("Bank,a1,a2,a3"), "edge actions: undo takes it back in one step");
  const link = await page.evaluate(() => window.__cgvArena.edgeMiddle(window.__cgvArena.edgeList().find(({ source, target }) => source === "a1" && target === "a2").id));
  await page.mouse.click(link.x, link.y);
  const isChosen = () => holds(() => window.__cgvArena.selectedEdge !== null && window.__cgvArena.selected.length === 0);
  const wasChosen = await isChosen();
  await openMenu("a1", "a2");
  await choose("Through");
  await reach("Bank,a1,a2,a3,a33") && await holds(() => window.__cgvArena.selected.join() === "a33");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await reach("Bank,a1,a2,a3");
  check(wasChosen && await isChosen(), "edge actions: after an undo the edge that was selected is selected again");
  await openMenu("a1", "a2");
  const before = queries().length;
  await choose("Through with");
  check(await form.getByRole("heading", { name: "Through with: Account 1 transfers to Account 2" }).isVisible() && (await form.getByRole("group").count()) === 1 && queries().length === before, "edge actions: one that asks for more says what it runs from, and asks for the rest only");
  await shot(page, "20-edge-form");
  await form.getByLabel("least", { exact: true }).fill("0.5");
  await form.getByRole("button", { name: "Run", exact: true }).click();
  check(await reach("Bank,a1,a2,a3,a32") && same(Object.keys(queries().at(-1).nodes), ["targetNode"]) && same(queries().at(-1).inputs, { least: "0.5" }), "edge actions: then it runs with that and the one end that it takes");

  const onCanvas = await openMenu();
  check(same(onCanvas, ["Top", "Top with"]), `canvas actions: the empty canvas has its own: ${JSON.stringify(onCanvas)}`);
  check(same(await menu.getByRole("group", { name: "Queries", exact: true }).getByRole("menuitem").allInnerTexts(), ["Top", "Top with"]), "canvas actions: they stand under a heading");
  await shot(page, "20-canvas-actions");
  await choose("Top");
  check(await reach("Bank,a1,a2,a3,a32,a50,a51") && same(queries().at(-1).nodes, {}), "canvas actions: what one finds is added to the graph");
  await openMenu();
  await choose("Top with");
  check(await form.getByRole("heading", { name: "Top with", exact: true }).isVisible() && (await form.getByRole("group").count()) === 1, "canvas actions: one with an input asks for it");
  await page.keyboard.press("Escape");

  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  await saved.selectOption({ label: "Through" });
  check(await box.getByText('In the menu of "Transfers to" edges.', { exact: true }).isVisible(), "edge actions: the Ask box says in which menu a query is");
  await saved.selectOption({ label: "Top with" });
  check(await box.getByText("In the menu of the empty canvas.", { exact: true }).isVisible(), "canvas actions: and leaves out one where nothing fills the query");
  await saved.selectOption({ label: "New query" });
  await sparql.fill("SELECT ?mine WHERE { $sourceNode <near> ?mine . ?mine <near> $targetNode }");
  for (const name of ["sourceNode", "targetNode"]) await box.getByLabel(`Type of ${name}`).selectOption({ label: "Account" });
  await button("Save").click();
  await box.getByLabel("Name", { exact: true }).fill("Mine");
  const edges = box.getByLabel("Show in the menu of edges");
  check(!(await box.getByLabel("Show in the menu of Account nodes").isChecked()) && !(await box.getByLabel("Show in the menu of the empty canvas").isChecked()) && same(await edges.locator("option").allTextContents(), ["None", "Refers to", "Transfers to"]), "edge actions: a query that takes the ends of an edge can be put on the relationships that fit");
  await edges.selectOption({ label: "Transfers to" });
  await box.getByLabel("Show in the menu of the empty canvas").check();
  await shot(page, "20-edge-save");
  await button("Save query").click();
  check(await box.getByText('In the menu of "Transfers to" edges and the empty canvas.', { exact: true }).waitFor().then(() => true, () => false) && same((await kept())[0].offeredOn, [CANVAS, "transfersTo"]), `edge actions: and is in the menus that the reader chose: ${JSON.stringify((await kept())[0]?.offeredOn)}`);
  await button("Rename query").click();
  await edges.selectOption({ label: "Refers to" });
  await button("Rename").click();
  check(await holds(() => localStorage.getItem("cgv-queries:bank").includes("refersTo")) && same((await kept())[0].offeredOn, [CANVAS, "refersTo"]), "edge actions: a change of one menu leaves the others");
  await button("Close").click();
  check(!(await openMenu("a1", "a2")).includes("Mine"), "edge actions: it is gone from the menu that it was taken out of");
  await page.keyboard.press("Escape");
  check((await openMenu()).includes("Mine"), "canvas actions: and still in the other");
  await page.keyboard.press("Escape");
  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  // Its input is for a class that no relationship here links.
  await saved.selectOption({ label: "To a bank" });
  await button("Rename query").click();
  check((await edges.inputValue()) === "transfersTo" && same(await edges.locator("option").allTextContents(), ["None", "Transfers to"]), "edge actions: the form shows a relationship that a query is on also if it does not fit");
  await button("Cancel").click();
  await saved.selectOption({ label: "Both" });
  await button("Rename query").click();
  check(same(await edges.locator("option").allTextContents(), ["None", "Transfers to, Refers to", "Refers to", "Transfers to"]) && (await edges.locator("option:checked").textContent()) === "Transfers to, Refers to", "edge actions: and all of them if it is on several");
  await edges.selectOption({ label: "None" });
  await button("Rename").click();
  const both = async () => (await kept()).find(({ iri }) => iri === "urn:both");
  check(await holds(() => localStorage.getItem("cgv-queries:bank").includes("urn:both")) && same((await both()).offeredOn, []), `edge actions: none takes it out of every one: ${JSON.stringify((await both())?.offeredOn)}`);
  await saved.selectOption({ label: "New query" });
  await sparql.fill("SELECT ?refused WHERE { ?refused <near> ?x MINUS { ?x <near> 1 } }");
  await button("Save").click();
  await box.getByLabel("Name", { exact: true }).fill("Mine too");
  await box.getByLabel("Show in the menu of the empty canvas").check();
  await button("Save query").click();
  check(await box.getByText("Plain query, so in no menu. MINUS is not allowed in a template.", { exact: true }).waitFor().then(() => true, () => false), "canvas actions: a query that no menu can offer says so");
  await button("Rename query").click();
  await box.getByLabel("Show in the menu of the empty canvas").uncheck();
  await button("Rename").click();
  await box.getByText("Plain query. MINUS is not allowed in a template.", { exact: true }).waitFor();
  await button("Rename query").click();
  check((await box.getByLabel("Show in the menu of the empty canvas").count()) === 0, "canvas actions: and cannot be put into one");
  await button("Cancel").click();
  check(errors.length === 0, `edge actions: no page errors ${errors.join("; ")}`);
  offered = null;
  await page.close();
}

{
  const decimal = "http://www.w3.org/2001/XMLSchema#decimal";
  const query = (iri, label, sparql, inputs) => ({ iri, turtle: JSON.stringify({ iri, label, sparql, inputs, examples: [], offeredOn: ["Account"] }) });
  const [taker, risk] = [{ name: "account", classIri: "Account" }, { name: "riskScore", datatype: decimal, property: "riskScore" }];
  [sources, classes, unread, scored] = [200, [["Account", 3], ["Bank", 1]], false, true];
  offered = [
    query("urn:above", "Riskier", "SELECT ?x WHERE { $account <near> ?x . FILTER(?x > $riskScore) }", [taker, risk]),
    query("urn:both", "Riskier with", "SELECT ?x WHERE { $account <near> ?x . FILTER(?x > $riskScore && ?x < $most) }", [taker, risk, { name: "most", datatype: decimal }]),
    query("urn:known", "Known", "SELECT ?known WHERE { ?known <risk> $riskScore }", [risk]),
    { iri: "urn:edge", turtle: JSON.stringify({ iri: "urn:edge", label: "On an edge", sparql: "SELECT ?x WHERE { $sourceNode <near> ?x . FILTER(?x > $amount) }", inputs: [{ name: "sourceNode", classIri: "Account" }, { name: "amount", datatype: decimal, property: "amount" }], examples: [], offeredOn: ["transfersTo"] }) },
    { iri: "urn:amount", turtle: JSON.stringify({ iri: "urn:amount", label: "Of its amount", sparql: "SELECT ?x WHERE { ?x <paid> $amount }", inputs: [{ name: "amount", datatype: decimal, property: "amount" }], examples: [], offeredOn: ["transfersTo"] }) },
    query("urn:value", "By its name", "SELECT ?x WHERE { $account <near> ?x . ?x <named> $valueOf }", [taker, { name: "valueOf", datatype: decimal }]),
    query("urn:own", "Own", "SELECT ?known WHERE { ?known <risk> $least }", [{ name: "least", datatype: decimal, property: "least" }]),
  ];
  asked.length = 0;
  const { page, errors } = await open("worker", "arena.html?live");
  page.setDefaultTimeout(8000);
  const box = page.getByLabel("Ask", { exact: true }).and(page.locator("section"));
  const [menu, form] = [page.getByRole("menu"), page.getByRole("region", { name: "Action" })];
  const holds = (what, given) => page.waitForFunction(what, given, { timeout: 5000 }).then(() => true, () => false);
  const reach = (wanted) => holds((text) => window.__cgvArena?.ids().sort().join() === text && window.__cgvArena.settled, wanted);
  const queries = () => asked.filter(({ path }) => path.endsWith("/query")).map(({ body }) => body);
  const openMenu = async (id) => {
    let [was, at] = [null, await page.evaluate((node) => window.__cgvArena.screen(node), id)];
    for (let tries = 20; tries > 0 && !(was && Math.hypot(was.x - at.x, was.y - at.y) < 0.5); tries -= 1) {
      await page.waitForTimeout(250);
      [was, at] = [at, await page.evaluate((node) => window.__cgvArena.screen(node), id)];
    }
    await page.mouse.click(at.x, at.y, { button: "right" });
    await menu.waitFor();
    return menu.getByRole("group", { name: "Queries", exact: true }).getByRole("menuitem").evaluateAll((all) => all.map((each) => each.textContent + (each.ariaDisabled === "true" ? ` (${each.title})` : "")));
  };
  const choose = (name) => menu.getByRole("menuitem", { name, exact: true }).click();
  await openAccounts(page);
  await reach("Bank,a1,a2,a3");
  const [lacking, where] = [await openMenu("a2"), "Risk score is not loaded."];
  check(same(lacking, ["By its name", ...["Known", "Riskier", "Riskier with"].map((name) => `${name} (${where})`)]), `own values: a query that takes a value of the node is switched off if it is not known: ${JSON.stringify(lacking)}`);
  await shot(page, "21-value-unknown");
  await page.keyboard.press("Escape");
  const onFirst = await openMenu("a1");
  check(same(onFirst, ["By its name", "Known", "Riskier", "Riskier with"]), `own values: and is there if it is: ${JSON.stringify(onFirst)}`);
  await choose("Riskier");
  check(await reach("Bank,a1,a2,a21,a3") && same(queries().at(-1).inputs, { riskScore: "0.5" }) && same(Object.keys(queries().at(-1).nodes), ["account"]), `own values: it runs with the value, and does not ask for it: ${JSON.stringify(queries().at(-1))}`);
  await openMenu("a1");
  await choose("Riskier with");
  check((await form.getByRole("group").count()) === 1 && await form.getByLabel("most", { exact: true }).isVisible(), "own values: what the node does not have is asked for");
  await form.getByLabel("most", { exact: true }).fill("3");
  await form.getByRole("button", { name: "Run", exact: true }).click();
  const note = page.getByText("This query found only what is already in the graph.");
  check(await note.first().waitFor().then(() => true, () => false) && same(queries().at(-1).inputs, { most: "3", riskScore: "0.5" }), "own values: both go to the source, and a query that finds nothing new says so");
  check((await page.getByRole("status").filter({ has: note }).count()) > 0 && (await page.getByRole("alert").count()) === 0, "own values: which is no error");
  await shot(page, "21-nothing-new");
  await openMenu("a21");
  await choose("Riskier");
  check(await reach("Bank,a1,a2,a21,a3,a41") && (await note.count()) === 0, "own values: that goes when another finds something");
  await openMenu("a1");
  await choose("By its name");
  check(await form.getByLabel("valueOf", { exact: true }).isVisible(), "own values: an input can have the name of anything");
  await page.keyboard.press("Escape");
  await openMenu("a1");
  await choose("Known");
  check(await note.first().waitFor().then(() => true, () => false) && same([queries().at(-1).inputs, queries().at(-1).nodes], [{ riskScore: "0.5" }, {}]), "own values: a query can take a value and no node");

  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  const saved = box.locator(".saved select");
  await box.getByLabel("SPARQL").fill("SELECT ?known WHERE { ?known <is> 1 }");
  await box.getByRole("button", { name: "Run query", exact: true }).click();
  check(await reach("a1,a2") && (await note.count()) === 0, "own values: an answer in the place of the graph takes the note away");
  await saved.selectOption({ label: "Known" });
  await box.getByRole("button", { name: "Discard", exact: true }).click({ timeout: 1000 }).catch(() => {});
  await box.getByText("In the menu of Account nodes.", { exact: true }).waitFor();
  check(await box.getByText("In the menu of Account nodes.", { exact: true }).isVisible(), "own values: the Ask box says that it is in a menu");
  await saved.selectOption({ label: "Own" });
  check((await box.getByText("In the menu of", { exact: false }).count()) === 0, "own values: and not of one that takes nothing from a node");
  await saved.selectOption({ label: "New query" });
  await box.getByLabel("SPARQL").fill("SELECT ?mine WHERE { $account <near> ?mine . FILTER(?mine > $riskScore && ?mine > $least) }");
  await box.getByLabel("Type of account").selectOption({ label: "Account" });
  for (const name of ["riskScore", "least"]) await box.getByLabel(`Type of ${name}`).selectOption({ label: "Number" });
  await box.getByRole("button", { name: "Save", exact: true }).click();
  await box.getByLabel("Name", { exact: true }).fill("Mine");
  const fill = box.getByLabel("Fill riskScore with the Risk score of the node");
  check(!(await fill.isChecked()) && (await box.getByLabel(/^Fill /).count()) === 1, "own values: an input with the name of a property can take it from the node");
  await fill.check();
  await shot(page, "21-value-save");
  await box.getByRole("button", { name: "Save query", exact: true }).click();
  await box.getByText("In the menu of Account nodes.", { exact: true }).waitFor();
  const kept = await page.evaluate(() => JSON.parse(JSON.parse(localStorage.getItem("cgv-queries:bank"))[0].turtle).inputs.map(({ name, property }) => [name, property ?? null]));
  check(same(kept, [["account", null], ["riskScore", "riskScore"], ["least", null]]), `own values: and is saved so: ${JSON.stringify(kept)}`);
  const copy = async (label, change = async () => {}) => {
    await saved.selectOption({ label });
    await change();
    await box.getByRole("button", { name: "Save as new", exact: true }).click();
    const own = await box.getByLabel(/^Fill /).evaluateAll((all) => all.map((each) => each.checked));
    await box.getByRole("button", { name: "Save query", exact: true }).click();
    await holds((name) => localStorage.getItem("cgv-queries:bank").includes(name), `Copy of ${label}`);
    const { inputs, offeredOn } = await page.evaluate((name) => JSON.parse(localStorage.getItem("cgv-queries:bank")).map(({ turtle }) => JSON.parse(turtle)).find((each) => each.label === name), `Copy of ${label}`);
    return [own, inputs.map(({ property }) => property ?? null), offeredOn];
  };
  const optional = await copy("Riskier", () => box.getByRole("group", { name: "Input riskScore" }).getByLabel("Optional").check());
  check(same(optional, [[true], [null, "riskScore"], ["Account"]]), `own values: a copy that makes the input optional still takes it from the node: ${JSON.stringify(optional)}`);
  const onlyValue = await copy("Known");
  check(same(onlyValue, [[true], ["riskScore"], ["Account"]]), `own values: and so does one of a query that takes no node: ${JSON.stringify(onlyValue)}`);
  const ofEdge = await copy("On an edge");
  check(same(ofEdge, [[], [null, "amount"], ["transfersTo"]]), `own values: a copy keeps what the form does not show: ${JSON.stringify(ofEdge)}`);
  const amounts = await copy("Of its amount");
  check(same(amounts, [[], ["amount"], ["transfersTo"]]), `own values: also of a query that takes only a value of an edge: ${JSON.stringify(amounts)}`);
  const known = async () => (await page.evaluate(() => JSON.parse(localStorage.getItem("cgv-queries:bank")).map(({ turtle }) => JSON.parse(turtle)))).find(({ label }) => label === "Copy of Known").offeredOn;
  const inMenu = box.getByLabel("Show in the menu of Account nodes");
  await saved.selectOption({ label: "Copy of Known" });
  for (const wanted of [false, true]) {
    await box.getByRole("button", { name: "Rename query", exact: true }).click();
    await inMenu.setChecked(wanted);
    await box.getByRole("button", { name: "Rename", exact: true }).click();
    await inMenu.waitFor({ state: "detached" });
    check(same(await known(), wanted ? ["Account"] : []), `own values: a query that takes only values can be ${wanted ? "put back into" : "taken out of"} a menu: ${JSON.stringify(await known())}`);
  }
  await saved.selectOption({ label: "New query" });
  await box.getByLabel("SPARQL").fill("SELECT ?new WHERE { ?new <risk> $riskScore }");
  await box.getByLabel("Type of riskScore").selectOption({ label: "Number" });
  await box.getByRole("button", { name: "Save", exact: true }).click();
  await box.getByLabel("Name", { exact: true }).fill("Alike");
  const before = await inMenu.isChecked();
  await inMenu.check();
  check(!before && await box.getByLabel("Fill riskScore with the Risk score of the node").isChecked(), "own values: a new one can be put into a menu too, and then takes its values");
  await box.getByRole("button", { name: "Save query", exact: true }).click();
  check(await box.getByText("In the menu of Account nodes.", { exact: true }).waitFor().then(() => true, () => false), "own values: and it is there");
  check(errors.length === 0, `own values: no page errors ${errors.join("; ")}`);
  [offered, scored] = [null, false];
  await page.close();
}

// A value that a later answer hides.
{
  [sources, classes, scored] = [200, [["Account", 3], ["Bank", 1]], true];
  offered = [{ iri: "urn:riskier", turtle: JSON.stringify({ iri: "urn:riskier", label: "Riskier", sparql: "SELECT ?near WHERE { $account <near> ?near . FILTER(?near > $riskScore) }", inputs: [{ name: "account", classIri: "Account" }, { name: "riskScore", datatype: "http://www.w3.org/2001/XMLSchema#decimal", property: "riskScore" }], examples: [], offeredOn: ["Account"] }) }];
  const { page, errors } = await open("worker", "arena.html?live");
  page.setDefaultTimeout(8000);
  const [menu, panel] = [page.getByRole("menu"), page.getByRole("complementary", { name: "Details" })];
  const reach = (wanted) => page.waitForFunction((text) => window.__cgvArena?.ids().sort().join() === text && window.__cgvArena.settled, wanted, { timeout: 8000 }).then(() => true, () => false);
  const openMenu = async (id) => {
    const at = await page.evaluate((node) => window.__cgvArena.screen(node), id);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await menu.waitFor();
  };
  const score = async () => {
    await page.evaluate(() => window.__cgvArena.select("a1"));
    return panel.locator("dt", { hasText: "Risk score" }).locator("xpath=following-sibling::dd[1]").innerText();
  };
  await openAccounts(page);
  await reach("Bank,a1,a2,a3");
  const before = await score();
  await page.route("**/expand", (route) => route.fulfill({ json: {
    nodes: [{ id: "a1", label: "Account 1", class: "Account", attributeState: { riskScore: "masked" } }, { id: "a4", label: "Account 4", class: "Account" }],
    edges: [{ id: "t14", source: "a1", target: "a4", property: "transfersTo" }], meta: { abstractionLevel: "instance" },
  } }));
  await openMenu("a1");
  await menu.getByRole("menuitem", { name: "Expand", exact: true }).click();
  await reach("Bank,a1,a2,a3,a4");
  const after = await score();
  check(before === "0.5" && after === "Hidden by policy", `hidden values: the details say so, also of one that was shown before (${before}, then ${after})`);
  await shot(page, "24-hidden-value");
  await openMenu("a1");
  const item = menu.getByRole("menuitem", { name: "Riskier", exact: true });
  check((await item.getAttribute("aria-disabled")) === "true" && (await item.getAttribute("title")) === "Risk score is hidden by policy.", `hidden values: a query that needs one is switched off, and says why (${await item.getAttribute("title")})`);
  await shot(page, "24-hidden-value-menu");
  check(errors.length === 0, `hidden values: no page errors ${errors.join("; ")}`);
  await page.close();
  [scored, offered] = [false, null];
}

// Classes shown with their instances.
{
  [sources, classes] = [200, [["Account", 3], ["Bank", 1], ["Branch", 1]]];
  const { page, errors } = await open("worker", "arena.html?live");
  page.setDefaultTimeout(8000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const menu = page.getByRole("menu");
  const ids = () => page.evaluate(() => window.__cgvArena.ids().sort().join());
  const reach = (wanted) => page.waitForFunction((text) => window.__cgvArena?.ids().sort().join() === text && window.__cgvArena.settled, wanted, { timeout: 8000 }).then(() => true, () => false);
  const select = (id) => page.evaluate((node) => window.__cgvArena.select(node), id);
  /** From each instance to its class. */
  const typed = () => page.evaluate(() => window.__cgvArena.edgeList().filter(({ source, target }) => /^[abr]\d/.test(source) && !/^[abr]\d/.test(target)).map(({ source, target }) => `${source} ${target}`).sort().join());
  const on = button("Show classes");
  await reach("Account,Bank,Branch");
  check((await on.getAttribute("aria-pressed")) === "false", "show classes: it is off at first");
  await showAccounts(page);
  check(await reach("Bank,Branch,a1,a2,a3") && (await typed()) === "", "show classes: off, instances take the place of their class");
  await on.click();
  check(await reach("Account,Bank,Branch,a1,a2,a3") && (await typed()) === "a1 Account,a2 Account,a3 Account" && (await on.getAttribute("aria-pressed")) === "true", `show classes: on, the class is back, and each instance links to it (${await typed()})`);
  check((await page.locator("#status").innerText()).startsWith("3 classes, 3 nodes") && await page.getByRole("complementary", { name: "Details" }).getByText("Type", { exact: true }).first().isVisible(), "show classes: the legend names the links");
  await shot(page, "23-show-classes");
  // Has nothing new, and so adds no step to what is undone below.
  await select("Account");
  await button("Show instances").click();
  await page.waitForTimeout(400);
  await select("Bank");
  await button("Show instances").click();
  check(await reach("Account,Bank,Branch,a1,a2,a3,b1") && (await typed()).endsWith("b1 Bank"), `show classes: a class that is opened stays, linked to its instances (${await typed()})`);
  await button("Undo").click();
  check(await reach("Account,Bank,Branch,a1,a2,a3"), "show classes: one undo takes back what was opened");
  await button("Undo").click();
  check(await reach("Bank,Branch,a1,a2,a3") && (await typed()) === "" && (await on.getAttribute("aria-pressed")) === "false", "show classes: and one the switch itself");
  await button("Redo").click();
  await button("Redo").click();
  check(await reach("Account,Bank,Branch,a1,a2,a3,b1") && (await on.getAttribute("aria-pressed")) === "true", "show classes: redo switches it on again");

  const right = async (id, item) => {
    const at = await page.evaluate((node) => window.__cgvArena.screen(node), id);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await menu.getByRole("menuitem", { name: item, exact: true }).click();
  };
  // A made-up source fails the first expansion.
  asked.push({ path: "/expand", body: {} });
  await right("a2", "Expand");
  await page.waitForFunction(() => window.__cgvArena.selected.length > 0 && !window.__cgvArena.selected.includes("a2") && window.__cgvArena.settled, null, { timeout: 8000 }).catch(() => {});
  const more = (await ids()).split(",").filter((id) => /^a\d/.test(id));
  check(more.length > 3 && more.every((id) => id.startsWith("a")) && (await typed()).split(",").filter((each) => each.endsWith(" Account")).length === more.length, `show classes: what an expansion adds is linked too (${await typed()})`);
  await right("a2", "Collapse");
  await page.waitForFunction((n) => window.__cgvArena.ids().length < n, (await ids()).split(",").length, { timeout: 5000 }).catch(() => {});
  check((await ids()).includes("Account") && (await ids()).split(",").filter((id) => /^a\d/.test(id)).length < more.length, `show classes: collapse takes the neighbors, and no class (${await ids()})`);

  await page.waitForFunction(() => window.__cgvArena.settled);
  const link = await page.evaluate(() => window.__cgvArena.edgeMiddle(window.__cgvArena.edgeList().find(({ source, target }) => source === "b1" && target === "Bank").id));
  await page.mouse.click(link.x, link.y);
  const card = page.getByRole("region", { name: "Edge" });
  const said = await card.innerText().catch(() => "");
  check(/Type/.test(said) && said.includes("First Bank"), `show classes: a click on such a link says what it is (${said.replace(/\s+/g, " ")})`);
  await shot(page, "23-type-link");
  await on.click();
  const left = (await ids()).split(",");
  check(await page.waitForFunction(() => !window.__cgvArena.ids().includes("Account")).then(() => true, () => false), "show classes: off, the classes that are opened go");
  check((await ids()).includes("Branch") && !(await ids()).split(",").includes("Bank") && (await typed()) === "", `show classes: and one that is not stays (${left.join()} to ${await ids()})`);
  await on.click();
  await button("Class overview").click();
  check(await reach("Account,Bank,Branch") && (await on.getAttribute("aria-pressed")) === "true", "show classes: the overview keeps the switch");
  await select("Bank");
  await button("Show instances").click();
  await reach("Account,Bank,Branch,b1");
  await page.route("**/expand", (route) => route.fulfill({ json: { nodes: [{ id: "a1", label: "First", class: "Account" }, bank], edges: [{ id: "h1", source: "a1", target: "b1", property: "heldAt" }], meta: { abstractionLevel: "instance" } } }));
  await right("b1", "Expand");
  check(await reach("Account,Bank,Branch,a1,b1") && (await typed()) === "a1 Account,b1 Bank", `show classes: a node links to a class of the overview (${await typed()})`);
  await on.click();
  check(await reach("Account,Branch,a1,b1"), `show classes: off, a class of the overview that was not opened since stays (${await ids()})`);
  await on.click();
  await reach("Account,Bank,Branch,a1,b1");
  await right("b1", "Remove from view");
  await reach("Account,Bank,Branch,a1");
  await on.click();
  check(await reach("Account,Branch,a1"), `show classes: off, a class that it brought goes, also with none of its instances left (${await ids()})`);
  await button("Class overview").click();
  await reach("Account,Bank,Branch");
  await showAccounts(page);
  // The page knows a5 from before.
  await reach("Bank,Branch,a1,a2,a3,a5");
  await right("a1", "Expand");
  await reach("Bank,Branch,a1,a2,a3,a5,b1");
  await on.click();
  await reach("Account,Bank,Branch,a1,a2,a3,a5,b1");
  await select("Bank");
  await button("Show instances").click();
  await page.waitForTimeout(400);
  await on.click();
  check(await reach("Branch,a1,a2,a3,a5,b1"), `show classes: off, a class goes that was opened with its instances there already (${await ids()})`);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(300);
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "show classes: the toolbar fits a phone");
  await shot(page, "23-narrow");
  check(errors.length === 0, `show classes: no page errors ${errors.join("; ")}`);
  await page.close();
}

// The same where classes have classes above them, and where the reader has removed some.
{
  [sources, classes] = [200, [["Account", 3], ["Bank", 1], ["Savings", 1]]];
  const { page, errors } = await open("worker", "arena.html?live");
  page.setDefaultTimeout(8000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const ids = () => page.evaluate(() => window.__cgvArena.ids().sort().join());
  const reach = (wanted) => page.waitForFunction((text) => window.__cgvArena?.ids().sort().join() === text && window.__cgvArena.settled, wanted, { timeout: 8000 }).then(() => true, () => false);
  const ofA1 = () => page.evaluate(() => window.__cgvArena.edgeList().filter(({ source, target }) => source === "a1" && /^[A-Z]/.test(target)).map(({ target }) => target).sort().join());
  const right = async (id, item) => {
    await page.waitForFunction(() => window.__cgvArena.settled);
    const at = await page.evaluate((node) => window.__cgvArena.screen(node), id);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: item, exact: true }).click();
  };
  let answer;
  await page.route("**/expand", (route) => route.fulfill({ json: { edges: [{ id: "h1", source: "a1", target: "b1", property: "heldAt" }], meta: { abstractionLevel: "instance" }, ...answer } }));
  await reach("Account,Bank,Savings");
  await showAccounts(page);
  await reach("Bank,Savings,a1,a2,a3");
  await button("Show classes").click();
  await reach("Account,Bank,Savings,a1,a2,a3");
  const first = { id: "a1", label: "First", locator: { classIri: "Account", keys: { number: 1 } } };
  answer = { nodes: [{ ...first, class: "Savings" }, bank] };
  await right("a1", "Expand");
  check(await reach("Account,Bank,Savings,a1,a2,a3,b1") && (await ofA1()) === "Savings", `show classes: a node links to its closest class (${await ofA1()}, ${await ids()})`);
  // A later answer that names only a class further up, and something new.
  answer = { nodes: [{ ...first, class: "Account" }, { id: "b2", label: "Second Bank", class: "Bank" }], edges: [{ id: "h2", source: "b1", target: "b2", property: "partOf" }] };
  await right("b1", "Expand");
  check(await reach("Account,Bank,Savings,a1,a2,a3,b1,b2") && (await ofA1()) === "Savings", `show classes: also after an answer that names one further up (${await ofA1()}, ${await ids()})`);

  await page.locator("h1").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.waitForFunction(() => window.__cgvArena.selected.length === window.__cgvArena.nodes);
  await right("a2", "Remove from view");
  await reach("");
  // That of the empty canvas, which adds the classes as it does at first.
  await button("Class overview").last().click();
  await reach("Account,Bank,Savings");
  await button("Show classes").click();
  await page.waitForTimeout(300);
  check((await ids()) === "Account,Bank,Savings", `show classes: off, classes that the reader brought back stay (${await ids()})`);
  check(errors.length === 0, `show classes: no page errors with classes above others ${errors.join("; ")}`);
  await page.close();
}

// A class whose instances are all of a class below it, what the legend counts, and what is selected after an undo.
{
  [sources, classes] = [200, [["Account", 3], ["Bank", 1], ["Savings", 1]]];
  const { page, errors } = await open("worker", "arena.html?live");
  page.setDefaultTimeout(8000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const ids = () => page.evaluate(() => window.__cgvArena.ids().sort().join());
  const reach = (wanted) => page.waitForFunction((text) => window.__cgvArena?.ids().sort().join() === text && window.__cgvArena.settled, wanted, { timeout: 8000 }).then(() => true, () => false);
  const selects = (wanted) => page.waitForFunction((text) => [...window.__cgvArena.selected].sort().join() === text, wanted, { timeout: 5000 }).then(() => true, () => false);
  const selected = () => page.evaluate(() => [...window.__cgvArena.selected].sort().join());
  const counts = () => page.getByLabel("Graph legend").evaluate((box) => [...box.querySelectorAll("button[aria-expanded][title] > span:nth-child(2)")].map((at) => `${at.textContent} ${at.nextElementSibling.textContent}`.trim()).join());
  const right = async (id, item) => {
    await page.waitForFunction(() => window.__cgvArena.settled);
    const at = await page.evaluate((node) => window.__cgvArena.screen(node), id);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: item, exact: true }).click();
  };
  const answers = (nodes, edges = []) => (route) => route.fulfill({ json: { nodes, edges, meta: { abstractionLevel: "instance" } } });
  const nest = { id: "s1", label: "Nest egg", class: "Savings", locator: { classIri: "Savings", keys: { number: 7 } } };
  const second = { id: "b2", label: "Second Bank", class: "Bank", locator: { classIri: "Bank", keys: { number: 9 } } };
  await reach("Account,Bank,Savings");
  check((await counts()).startsWith("Account,Bank,Savings,"), `show classes: the legend counts no instances where there are only classes (${await counts()})`);
  await page.route("**/load", answers([nest]));
  await page.evaluate(() => window.__cgvArena.select("Savings"));
  await button("Show instances").click();
  await reach("Account,Bank,s1");
  await right("Account", "Remove from view");
  await reach("Bank,s1");
  await button("Show classes").click();
  check(await reach("Account,Bank,Savings,s1"), `show classes: the class above the one of an instance comes too (${await ids()})`);
  check(await page.evaluate(() => window.__cgvArena.edgeList().some(({ source, target }) => source === "Savings" && target === "Account") && !window.__cgvArena.edgeList().some(({ source, target }) => source === "s1" && target === "Account")), "show classes: linked to the class below it, and not to the instance");
  check((await counts()).startsWith("Account,Bank,Savings 1,"), `show classes: the legend does not count a class among its instances (${await counts()})`);
  await shot(page, "25-classes-above");
  await button("Show classes").click();
  check(await reach("Bank,s1"), `show classes: and goes with it (${await ids()})`);

  await page.route("**/expand", answers([nest, bank], [{ id: "h1", source: "s1", target: "b1", property: "heldAt" }]));
  await right("s1", "Expand");
  await reach("Bank,b1,s1");
  const first = await selects("b1");
  await page.unroute("**/expand");
  await page.route("**/expand", answers([bank, second], [{ id: "h2", source: "b1", target: "b2", property: "partOf" }]));
  await right("b1", "Expand");
  await reach("Bank,b1,b2,s1");
  const further = await selects("b2");
  await button("Undo").click();
  await reach("Bank,b1,s1");
  const back = [await selects("b1")];
  await button("Undo").click();
  await reach("Bank,s1");
  back.push(await selects("s1"));
  check(first && further && back.every(Boolean), `undo: what was expanded is selected again, step by step (${[first, further, ...back].join()}, ${await selected()})`);
  await button("Redo").click();
  await reach("Bank,b1,s1");
  await page.evaluate(() => window.__cgvArena.select("b1"));
  await right("b1", "Remove from view");
  await reach("Bank,s1");
  check(await selects(""), `undo: a node that is removed leaves nothing selected (${await selected()})`);
  await button("Undo").click();
  await reach("Bank,b1,s1");
  check(await selects("b1"), `undo: and is selected again with its undo (${await selected()})`);
  await button("Undo").click();
  await reach("Bank,s1");
  await page.unroute("**/expand");
  await page.route("**/expand", (route) => answers([nest, bank, ...(route.request().postData().includes("Bank") ? [second] : [])], [{ id: "h1", source: "s1", target: "b1", property: "heldAt" }, ...(route.request().postData().includes("Bank") ? [{ id: "h2", source: "b1", target: "b2", property: "partOf" }] : [])])(route));
  await right("s1", "Expand");
  await reach("Bank,b1,s1") && await selects("b1");
  await right("b1", "Expand");
  await reach("Bank,b1,b2,s1") && await selects("b2");
  // The second before the first is drawn.
  await page.evaluate(() => { for (let i = 0; i < 2; i++) document.querySelector('[aria-label="Undo"]').click(); });
  check(await reach("Bank,s1") && await selects("s1"), `undo: two at once go back to what was selected before both (${await ids()}, ${await selected()})`);
  await right("s1", "Expand");
  await reach("Bank,b1,s1") && await selects("b1");
  // By hand, which is another selection than the one of the answer.
  await page.evaluate(() => window.__cgvArena.select("b1"));
  await button("Undo").click();
  check(await reach("Bank,s1") && await selects("s1"), `undo: also after one of the new nodes was selected by hand (${await selected()})`);
  await right("s1", "Expand");
  await reach("Bank,b1,s1") && await selects("b1");
  await right("b1", "Remove from view");
  await reach("Bank,s1");
  await right("Bank", "Pin");
  await page.waitForFunction(() => window.__cgvArena.pinned.includes("Bank"));
  await page.evaluate(() => window.__cgvArena.select(null));
  await button("Undo").click();
  await page.waitForFunction(() => !window.__cgvArena.pinned.includes("Bank"));
  // Time for a selection that should not come.
  await page.waitForTimeout(300);
  check(await selects(""), `undo: one of something else selects nothing (${await selected()})`);
  await button("Undo").click();
  check(await reach("Bank,b1,s1") && await selects("b1"), `undo: and the one of the removal still selects the node (${await selected()})`);
  await button("Undo").click();
  check(await reach("Bank,s1") && await selects("s1"), `undo: and the one before it what was expanded (${await selected()})`);
  await right("s1", "Expand");
  await reach("Bank,b1,s1") && await selects("b1");
  await right("b1", "Expand");
  await reach("Bank,b1,b2,s1") && await selects("b2");
  await page.unroute("**/expand");
  await page.route("**/expand", answers([{ ...second, label: "Second Bank of the West" }, { id: "b3", label: "Third Bank", class: "Bank" }], [{ id: "h3", source: "b2", target: "b3", property: "partOf" }]));
  await right("b2", "Expand");
  await reach("Bank,b1,b2,b3,s1") && await selects("b3");
  await page.evaluate(() => window.__cgvArena.select(null));
  await button("Undo").click();
  await reach("Bank,b1,b2,s1");
  await page.waitForTimeout(300);
  check(await ids() === "Bank,b1,b2,s1" && await selects(""), `undo: a node that only gets its old name back is not selected (${await ids()}, ${await selected()})`);
  check(errors.length === 0, `undo: no page errors ${errors.join("; ")}`);
  await page.close();
}

{
  const [near, decimal] = ["SELECT ?near WHERE { $account <near> ?near . FILTER(?near > $riskScore) }", "http://www.w3.org/2001/XMLSchema#decimal"];
  const query = (iri, label, more) => ({ iri, turtle: JSON.stringify({ iri, label, sparql: near, inputs: [{ name: "account", classIri: "Account" }, { name: "riskScore", datatype: decimal, property: "riskScore" }], examples: [], offeredOn: ["Account"], ...more }) });
  [sources, classes, scored] = [200, [["Account", 3], ["Bank", 1]], true];
  cited = '# Finds instances of Account by Number.\nSELECT ?account WHERE { ?account a <https://example.org/bank#Account> ; <https://example.org/bank#number> "1" }';
  offered = [
    query("urn:near", "Near", { description: "Finds what is near an account." }),
    query("urn:between", "Between", { sparql: "SELECT ?x WHERE { $sourceNode ?x $targetNode }", inputs: [{ name: "sourceNode", classIri: "Account" }, { name: "targetNode", classIri: "Bank" }], offeredOn: ["heldAt"] }),
    query("urn:held", "Held", { offeredOn: ["heldAt"] }),
    query("urn:apart", "Apart", { sparql: "SELECT ?x WHERE { $targetNode ?x ?y { $sourceNode ?x ?y } UNION { ?y ?x $sourceNode } }", inputs: [{ name: "sourceNode", classIri: "Account", noNode: true }, { name: "targetNode", classIri: "Bank" }], offeredOn: ["heldAt"] }),
  ];
  asked.length = 0;
  const { page, errors } = await open("worker", "arena.html?live");
  page.setDefaultTimeout(8000);
  const [panel, form, menu] = [page.getByRole("complementary", { name: "Details" }), page.getByRole("region", { name: "Action" }), page.getByRole("menu")];
  const list = panel.getByRole("list", { name: "Queries" });
  const holds = (what, given) => page.waitForFunction(what, given, { timeout: 5000 }).then(() => true, () => false);
  const selected = (wanted) => holds((text) => window.__cgvArena.selected.slice().sort().join() === text && window.__cgvArena.settled, wanted);
  const select = (id) => page.evaluate((node) => window.__cgvArena.select(node), id);
  const last = () => asked.filter(({ path }) => path.endsWith("/query")).at(-1)?.body;
  const texts = (options) => options.evaluateAll((all) => all.map((each) => each.textContent));
  await holds(() => window.__cgvArena?.ids().length === 2 && window.__cgvArena.settled);
  await select("Account");
  check(same(await texts(list.getByRole("button")), ["NearFinds what is near an account."]), `queries of a class: the panel lists them, each with what it does: ${JSON.stringify(await texts(list.getByRole("button")))}`);
  await select("Bank");
  check((await list.count()) === 0, "queries of a class: one without any has no list");
  const at = await page.evaluate(() => window.__cgvArena.screen("Account"));
  await page.mouse.click(at.x, at.y, { button: "right" });
  check(same(await texts(menu.getByRole("group", { name: "Queries", exact: true }).getByRole("menuitem")), ["Near"]), "queries of a class: its menu has them too");
  await page.keyboard.press("Escape");
  await select("Account");
  await list.getByRole("button", { name: "Near" }).click();
  const [node, risk] = [form.getByLabel("account", { exact: true }), form.getByLabel("riskScore", { exact: true })];
  await node.waitFor();
  check(same(await texts(node.locator("option")), ["Choose", "Account 1", "Account 2"]) && asked.at(-1).body.classIris.join() === "Account", "queries of a class: one asks which instance to start from, and lists those that the source can be asked about");
  await shot(page, "22-class-query");
  await node.selectOption({ label: "Account 1" });
  check((await risk.inputValue()) === "0.5", "queries of a class: the chosen one gives its own values");
  await node.selectOption({ label: "Account 2" });
  check((await risk.inputValue()) === "", "queries of a class: which do not stay for another that has none");
  const [ran, why] = [asked.length, form.getByText("Risk score is not loaded.", { exact: true })];
  await form.getByRole("button", { name: "Run", exact: true }).click();
  await page.waitForTimeout(200);
  check(await why.isVisible() && asked.length === ran && (await form.count()) === 1, "queries of a class: one whose value is not known says so, as its own menu does, and the query does not run without it");
  await risk.fill("7");
  check((await why.count()) === 0, "queries of a class: until the reader gives it");
  await node.selectOption({ label: "Account 1" });
  check((await risk.inputValue()) === "7", "queries of a class: what the reader wrote stays");
  await form.getByRole("button", { name: "Run", exact: true }).click();
  check(await selected("a1,a21") && last().nodes.account.keys.number === 1 && last().inputs.riskScore === "7", `queries of a class: it runs from that one, and what it found is selected: ${JSON.stringify(last())}`);
  check((await form.count()) === 0 && (await page.evaluate(() => window.__cgvArena.ids().includes("Account"))), "queries of a class: the form closes, and the class stays");
  await select("a1");
  await list.getByRole("button", { name: "Near" }).click();
  await page.getByText("This query found only what is already in the graph.").first().waitFor();
  check(await selected("a1") && last().inputs.riskScore === "0.5", "queries of a node: one runs from the panel, and as nothing is new the selection stays");

  const link = await page.evaluate(() => window.__cgvArena.edgeMiddle("s2"));
  await page.mouse.click(link.x, link.y);
  await list.getByRole("button", { name: "Between" }).click();
  await form.getByLabel("sourceNode", { exact: true }).selectOption({ label: "Account 2" });
  await form.getByLabel("targetNode", { exact: true }).selectOption({ label: "First Bank" });
  await shot(page, "22-relationship-query");
  await form.getByRole("button", { name: "Run", exact: true }).click();
  check(await selected("a2,a33") && last().nodes.sourceNode.keys.number === 2 && last().nodes.targetNode.classIri === "Bank", "queries of a relationship: one between classes asks for the node at each end");
  const moved = await page.evaluate(() => window.__cgvArena.edgeMiddle("s2"));
  await page.mouse.click(moved.x, moved.y);
  await list.getByRole("button", { name: "Apart" }).click();
  await form.getByLabel("targetNode", { exact: true }).selectOption({ label: "First Bank" });
  await form.getByLabel("sourceNode", { exact: true }).fill("urn:account:7");
  await form.getByRole("button", { name: "Run", exact: true }).click();
  await form.waitFor({ state: "detached" });
  check(last().inputs.sourceNode === "urn:account:7" && last().nodes.targetNode.classIri === "Bank", `queries of a relationship: where a node cannot go, its IRI can be written: ${JSON.stringify(last())}`);

  await holds(() => window.__cgvArena.settled);
  const middle = await page.evaluate(() => window.__cgvArena.edgeMiddle("s2"));
  await page.mouse.click(middle.x, middle.y);
  await list.getByRole("button", { name: "Held" }).click();
  await node.selectOption({ label: "Account 1" });
  const given = await risk.inputValue();
  await node.selectOption({ label: "Account 2" });
  check(given === "0.5" && await why.isVisible(), "queries of a relationship: a node gives its values also where its own menu does not have the query");
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  // The graph has the form's room again.
  await page.waitForTimeout(300);

  // What an answer does to the selection.
  const expand = async (id) => {
    const at = await page.evaluate((node) => window.__cgvArena.screen(node), id);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await menu.getByRole("menuitem", { name: "Expand", exact: true }).click();
  };
  const late = (from, nodes) => page.route("**/expand", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.fulfill({ json: { nodes: nodes.map((id) => ({ id, label: id, class: "Bank" })), edges: nodes.map((id) => ({ id: `to ${id}`, source: from, target: id, property: "heldAt" })), meta: { abstractionLevel: "instance" } } });
  });
  const count = () => page.evaluate(() => window.__cgvArena.ids().length);
  const had = await count();
  await late("a1", Array.from({ length: 50_001 }, (_, i) => `many${i}`));
  await expand("a1");
  await page.getByText(/exceeds the admission ceiling/).first().waitFor();
  check((await count()) === had && await selected("a1"), "selection: it stays if the graph has no room for what is new");
  await page.unroute("**/expand");
  await late("a2", ["late1"]);
  await expand("a2");
  await select("a21");
  check(await holds(() => window.__cgvArena.ids().includes("late1")) && await selected("a21"), "selection: an answer does not take away what the reader selected while waiting");
  await page.unroute("**/expand");

  // The panel's width.
  const [border, wide] = [page.getByRole("separator", { name: "Panel width" }), async () => Math.round((await panel.boundingBox()).width)];
  const edgeOf = async () => (await panel.boundingBox()).x;
  const taken = (await edgeOf()) + 5;
  await page.mouse.move(taken, 300);
  await page.mouse.down();
  await page.mouse.move(taken - 200, 300, { steps: 4 });
  await page.mouse.up();
  check((await wide()) === 544, `panel: its border can be dragged (${await wide()} pixels)`);
  await border.press("ArrowLeft");
  check((await wide()) === 568 && (await border.getAttribute("aria-valuenow")) === "568", "panel: or moved with the arrow keys");
  await page.reload();
  await holds(() => window.__cgvArena?.ids().length === 2 && window.__cgvArena.settled);
  check((await wide()) === 568, "panel: the width is remembered");
  await showAccounts(page);
  check(await selected("a1,a2,a3"), "opened classes: their instances are selected");
  await select("a1");
  await panel.locator("summary", { hasText: "SPARQL" }).click();
  const shown = panel.locator("pre");
  const text = await shown.innerText();
  check(text.startsWith("# Finds instances of Account by Number.\nPREFIX ") && text.includes(" bank:Account ;") && text.split("https://").length === 2, `shown query: it has a comment, and prefixes in place of its IRIs: ${JSON.stringify(text)}`);
  const inks = (where) => where.locator("span").evaluateAll((all) => new Set(all.map((each) => getComputedStyle(each).color)).size);
  check((await inks(shown)) >= 4, "shown query: its parts are in color");
  await shot(page, "22-shown-query");
  await page.getByRole("toolbar").getByRole("button", { name: "Ask", exact: true }).click();
  const [field, under] = [page.getByLabel("SPARQL", { exact: true }), page.locator(".code pre")];
  await field.fill(`${cited}\n${"# more\n".repeat(40)}`);
  await field.evaluate((each) => { each.scrollTop = 200; });
  await page.waitForTimeout(200);
  const lies = await under.evaluate((each) => [each.textContent, each.scrollTop, each.scrollHeight]);
  const [typed, height] = await field.evaluate((each) => [each.value, each.scrollHeight]);
  check(lies[0] === `${typed}\n` && lies[1] === 200 && Math.abs(lies[2] - height) <= 2 && (await inks(under)) >= 4, `Ask box: the colors lie under the text that is written, also when it is scrolled (${lies.slice(1).join()}, ${height})`);
  await shot(page, "22-ask-colors");
  await border.press("Home");
  const most = await wide();
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.waitForTimeout(200);
  const narrow = [await wide(), Number(await border.getAttribute("aria-valuenow"))];
  await border.press("ArrowRight");
  check(narrow.join() === "656,656" && (await wide()) === 632, `panel: in a narrower window its border moves from where it is drawn (${narrow.join()}, ${await wide()})`);
  await page.setViewportSize({ width: 1280, height: 800 });
  await border.press("End");
  const least = await wide();
  await border.dblclick();
  check(most === 1280 - 344 && least === 280 && (await wide()) === 344, `panel: it has a largest and a smallest width, and a double click resets it (${most}, ${least}, ${await wide()})`);
  check(errors.length === 0, `queries of a class: no page errors ${errors.join("; ")}`);
  [offered, scored, cited] = [null, false, null];
  await page.close();
}

await browser.close();
server.close();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nAll browser checks passed");
process.exit(failures.length ? 1 : 0);
