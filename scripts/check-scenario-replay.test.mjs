import { test } from "node:test";
import { goldenInitScript, goldenSetupScript } from "./perf/golden-controls.mjs";
import { createReplay, replayInitScript, replaySnapshot } from "./perf/snapshot-replay.mjs";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/scenarios/current.json", import.meta.url), "utf8"));
const globals = { fetch: () => { throw new Error("Unexpected real fetch"); }, location: { href: "https://fixture.test/", origin: "https://fixture.test" }, URL, Request, Response, Headers, DOMException, Date: class extends Date {}, setTimeout, clearTimeout };
globals.window = globals;
runInNewContext(replayInitScript(fixture), globals);
assert.equal((await globals.window.fetch("/api/stablecoins")).status, 200);
globals.window.__scenario.advanceTo(60_000);
assert.equal(globals.Date.now(), fixture.epoch + 60_000);
assert.equal(new globals.Date().getTime(), fixture.epoch + 60_000);
assert.equal(new globals.Date(0).getTime(), 0);
assert.throws(() => globals.window.__scenario.advanceTo(0));
const replay = createReplay(fixture);
await assert.rejects(() => replay.fetch("/api/missing"));
console.log("Serialized scenario replay self-check passed");

function capture(snapshot) {
  let clock = 500;
  const window = { ...globals, fetch: async () => "network", performance: { now: () => clock } };
  window.window = window;
  runInNewContext(`(${replaySnapshot.toString()})(${JSON.stringify(snapshot)})`, window);
  return { fetch: window.fetch, advance: (ms) => { clock += ms; } };
}

test("capture accepts the canonical steps and leaves non-API requests alone", async () => {
  const { fetch } = capture(fixture);
  assert.equal((await fetch("/api/stablecoins")).status, 200);
  assert.equal(await fetch("/asset.js"), "network");
  assert.equal(await fetch("https://other.test/api/chains"), "network");
  await assert.rejects(fetch("/api/missing"), /snapshot missing/);
  await assert.rejects(fetch("http://["), TypeError);
});

for (const status of [204, 205, 304]) test(`capture replays ${status} without a body`, async () => {
  const { fetch } = capture({ responses: { "/api/chains": { status, headers: { etag: "v1", "content-length": "1" }, body: "x" } } });
  const response = await fetch("/api/chains");
  assert.equal(response.status, status);
  assert.equal(response.body, null);
  assert.equal(response.headers.get("etag"), "v1");
  assert.equal(response.headers.get("content-length"), null);
});

test("capture applies sparse updates and exact query matches at the same offsets as scenario replay", async () => {
  const scenario = { epoch: 1000, steps: [
    { atMs: 0, responses: { "/api/a": { body: "base" }, "/api/a?q=1": { body: "specific" }, "/api/b": { body: "retained" } } },
    { atMs: 50, responses: { "/api/a": { body: "updated" }, "/api/c": { failure: true } } },
  ] };
  const actual = capture(scenario), expected = createReplay(scenario);
  for (const ms of [0, 50]) {
    actual.advance(ms); expected.advanceTo(ms);
    for (const path of ["/api/a?q=1", "/api/a?q=2", "/api/b"]) {
      assert.equal(await (await actual.fetch(path)).text(), await (await expected.fetch(path)).text());
    }
  }
  await assert.rejects(actual.fetch("/api/c"), /transport failure/);
  await assert.rejects(actual.fetch("/api/a", { signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.throws(() => capture({ steps: [] }), /Invalid API snapshot/);
});

test("capture accepts every scenario fixture and cancels pending requests", async () => {
  const dir = new URL("../tests/fixtures/scenarios/", import.meta.url);
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".json"))) {
    const scenario = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
    const { fetch } = capture(scenario);
    const [path, row] = Object.entries(scenario.steps[0].responses)[0];
    if (row.delayMs) {
      const controller = new AbortController();
      const pending = fetch(path, { signal: controller.signal });
      controller.abort();
      await assert.rejects(pending, { name: "AbortError" });
    } else {
      assert.equal((await fetch(path)).status, row.status ?? 200, file);
    }
  }
});

test("golden initialization replays the selected step with a pinned clock, RNG and boot frame", async () => {
  const scenario = { epoch: 1000, steps: [
    { atMs: 0, responses: { "/api/a": { body: "before" } } },
    { atMs: 50, responses: { "/api/a": { body: "after" } } },
  ] };
  const context = {
    ...globals, Date: class extends Date {}, requestAnimationFrame: callback => callback(123),
    document: { documentElement: { appendChild() {} }, createElement: () => ({}) },
    fetch: async () => "network",
  };
  context.window = context;
  runInNewContext(goldenInitScript(scenario, { atMs: 50, epoch: 1050, seed: 42 }), context);
  assert.equal(await (await context.fetch("/api/a")).text(), "after");
  assert.equal(await context.fetch("https://other.test/api/a"), "network");
  assert.equal(context.Date.now(), 1050);
  context.__goldenNow += 10;
  assert.equal(new context.Date().getTime(), 1060);
  assert.equal(runInNewContext("Math.random()", context), 0.2523451747838408);
  assert.equal(context.requestAnimationFrame(t => t), 0);
  await assert.rejects(runInNewContext(goldenSetupScript({}), context), /No Harbour engine/);
});
