import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { clipboardStub, evaluateLinks, linkSmokeUrls } from "../../scripts/harbour/links-smoke.mjs";
import { linksEvidence } from "./qa-fixtures.mjs";

describe("built subject links smoke", () => {
  it("constructs canonical-only sharing and distinct subjects without capture/debug parameters", () => {
    expect(linkSmokeUrls("http://localhost:4180/?prof=gpu&extras=none#t=12", "usdc-circle")).toMatchObject({ home: "http://localhost:4180/", first: "http://localhost:4180/?sel=ship.usdc-circle", canonical: "https://pharosville.pharos.watch/?sel=ship.usdc-circle" });
    for (const bad of ["USDC", "../secret", "<script>", "a&b", ""]) expect(() => linkSmokeUrls("http://localhost/", bad)).toThrow();
    expect(() => linkSmokeUrls("http://localhost/", "usdc-circle", "ship.usdc-circle")).toThrow();
    expect(() => linkSmokeUrls("javascript:alert(1)", "usdc-circle")).toThrow();
  });
  it("stubs writeText before navigation without reading or granting clipboard permissions", async () => {
    const window = {}, navigator = {};
    runInNewContext(`(${clipboardStub.toString()})()`, { window, navigator, localStorage: { setItem() {} } });
    await navigator.clipboard.writeText("subject URL");
    expect(window.__linksCopied).toEqual(["subject URL"]);
    expect(navigator.clipboard.readText).toBeUndefined();
  });
  it("requires history +1, Back/Forward, closed panel, canonical copy, reopened subject and zero warnings", () => {
    expect(evaluateLinks(linksEvidence()).exitCode).toBe(0);
    for (const mutate of [
      (v) => delete v.observation.back,
      (v) => v.observation.second.historyAfter++,
      (v) => v.observation.back.subject = "ship.other",
      (v) => v.observation.reopened.title = "Wrong coin",
      (v) => v.observation.forward.url = "http://localhost/?sel=ship.wrong",
      (v) => v.observation.closed.url = "http://localhost/?sel=ship.usdc-circle",
      (v) => v.observation.copied.url += "&t=12",
      (v) => v.consoleErrors.push("[warning] failed request"),
      (v) => delete v.consoleErrors,
    ]) { const data = linksEvidence(); mutate(data); expect(evaluateLinks(data).exitCode).toBe(1); }
    const sw = linksEvidence(); sw.provenance.gpu = "SwiftShader"; expect(evaluateLinks(sw).exitCode).toBe(78);
  });
  it("is wired beside arrival in the local GPU arm and uses the shared browser only", () => {
    const gate = readFileSync(new URL("../../scripts/pharosville/validate-deploy-gate.mjs", import.meta.url), "utf8");
    expect(gate).toContain('"scripts/harbour/links-smoke.mjs"');
    expect(gate.indexOf('"scripts/harbour/links-smoke.mjs"')).toBeGreaterThan(gate.indexOf('"scripts/harbour/arrival-smoke.mjs"'));
    const smoke = readFileSync(new URL("../../scripts/harbour/links-smoke.mjs", import.meta.url), "utf8");
    expect(smoke).toContain("await captureLock()"); expect(smoke).toContain("await connectShared()");
    expect(smoke).not.toMatch(/chromium\.launch|readText\(|grantPermissions/);
  });
});
