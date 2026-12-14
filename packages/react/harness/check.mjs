#!/usr/bin/env node
// A real-browser check of the built harness (run `npm run harness:build` first):
//
//   node harness/check.mjs [directory for screenshots]
//
// It serves harness/dist under a strict content security policy, opens it in Chromium, and
// checks that the graph is drawn, that a change of spec or theme moves no node, that a change
// of layout does, and that without 'wasm-unsafe-eval' the page says the core could not load.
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

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".wasm": "application/wasm", ".map": "application/json" };
const policy = (scripts) =>
  `default-src 'none'; script-src ${scripts}; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
const POLICIES = { allowed: policy("'self' 'wasm-unsafe-eval'"), refused: policy("'self'") };

const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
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

async function open(which) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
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
  await page.goto(`${origin}/${which}/`);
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
  check(/Customer Account · \d+/.test(legend) && /Unknown class · \d+/.test(legend) && /High risk/.test(legend), "the legend lists classes, unknown-class nodes and the rule that applied");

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

await browser.close();
server.close();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nAll browser checks passed");
process.exit(failures.length ? 1 : 0);
