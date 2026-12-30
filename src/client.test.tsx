// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArrivalShell, HARBOUR_GUIDE } from "./components/arrival-shell";
import { MIN_LONG_SIDE_PX, MIN_SHORT_SIDE_PX } from "./systems/viewport-gate";

const indexHtml = readFileSync(resolve("index.html"), "utf8");
const shell = new DOMParser().parseFromString(indexHtml, "text/html");
const profile = `${MIN_LONG_SIDE_PX}×${MIN_SHORT_SIDE_PX}`;

function setViewport(sw: number, sh: number, width: number, height: number): void {
  vi.stubGlobal("screen", { width: sw, height: sh });
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
}

function addPoster(): HTMLElement {
  const poster = document.createElement("div");
  poster.id = "pv-poster";
  document.body.appendChild(poster);
  return poster;
}

describe("first-byte welcome and admission through main", () => {
  let dispose: (() => void) | undefined;
  const loadHarbour = vi.fn(() => ({ HarbourApp: () => <div>world runtime</div> }));
  const matchMedia = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    loadHarbour.mockClear();
    matchMedia.mockClear();
    vi.stubGlobal("matchMedia", matchMedia);
    vi.stubGlobal("fetch", vi.fn());
    vi.doMock("./error-reporter", () => ({ installClientErrorReporter: vi.fn(), reportClientError: vi.fn() }));
    vi.doMock("./harbour/app/harbour-app", loadHarbour);
    document.body.innerHTML = shell.body.innerHTML;
  });

  afterEach(() => {
    act(() => dispose?.());
    dispose = undefined;
    document.body.replaceChildren();
    delete document.documentElement.dataset.pvGate;
    vi.doUnmock("./harbour/app/harbour-app");
    vi.doUnmock("./error-reporter");
    vi.unstubAllGlobals();
    expect(matchMedia).not.toHaveBeenCalledWith(expect.stringMatching(/orientation\s*:/i));
  });

  async function start() {
    await act(async () => {
      dispose = (await import("./main")).disposeAdmission;
      await vi.dynamicImportSettled();
    });
  }

  it.each([
    [390, 844, 1440, 900, false], [719, 600, 720, 600, false], [599, 720, 600, 720, false],
    [720, 600, 720, 599, true], [600, 720, 600, 719, true],
  ])("keeps the welcome for screen %s×%s and window %s×%s without loading the world", async (sw, sh, w, h, capable) => {
    setViewport(sw, sh, w, h);
    const page = document.getElementById("pv-welcome")!;
    await start();
    expect(document.documentElement.dataset.pvGate).toBe("welcome");
    expect(page.dataset.screenCapable).toBe(String(capable));
    expect(page.querySelector<HTMLButtonElement>("[data-pv-copy]")?.hidden).toBe(false);
    expect(document.getElementById("pv-poster")).toBeNull();
    expect(loadHarbour).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [720, 600, 600, 720], [600, 720, 720, 600], [744, 1133, 744, 1000], [1133, 744, 1133, 670],
  ])("admits screen %s×%s and window %s×%s either way round and keeps the poster", async (sw, sh, w, h) => {
    setViewport(sw, sh, w, h);
    await start();
    expect(document.documentElement.dataset.pvGate).toBe("arrival");
    expect(await screen.findByText("world runtime")).toBeTruthy();
    expect(document.getElementById("pv-poster")).not.toBeNull();
  });

  it("unmounts on shrink and readmits at the rotated boundary", async () => {
    const resize = (width: number, height: number) => act(async () => {
      setViewport(2560, 1440, width, height);
      window.dispatchEvent(new Event("resize"));
      await vi.dynamicImportSettled();
    });
    setViewport(2560, 1440, 720, 600);
    await start();
    expect(await screen.findByText("world runtime")).toBeTruthy();
    await resize(719, 600);
    expect(screen.queryByText("world runtime")).toBeNull();
    expect(document.querySelector("[data-pv-gauge]")?.textContent).toContain("719 of 720 px");
    await resize(600, 720);
    expect(await screen.findByText("world runtime")).toBeTruthy();
  });
});

describe("harbour chunk failure", () => {
  afterEach(() => { cleanup(); vi.doUnmock("./harbour/app/harbour-app"); vi.doUnmock("./error-reporter"); vi.resetModules(); });

  it("reports a failed lazy harbour and asks for it again on the next mount", async () => {
    const reportClientError = vi.fn();
    vi.resetModules();
    vi.doMock("./error-reporter", () => ({ reportClientError }));
    vi.doMock("./harbour/app/harbour-app", () => { throw new Error("chunk failed"); });
    const { PharosVilleClient: Client } = await import("./client");
    const first = render(<Client />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("could not load"));
    expect(reportClientError).toHaveBeenCalledExactlyOnceWith("render", { code: "module-load" }, "harbour-app-load");
    first.unmount();
    vi.doMock("./harbour/app/harbour-app", () => ({ HarbourApp: () => <div>world runtime</div> }));
    render(<Client />);
    await waitFor(() => expect(screen.getByText("world runtime")).toBeTruthy());
  });

  it("shows a root crash on the arrival shell, over the poster and out of the revealed state", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.resetModules();
    vi.doMock("./error-reporter", () => ({ reportClientError: vi.fn() }));
    vi.doMock("./harbour/app/harbour-app", () => ({ HarbourApp: () => { throw new Error("render failed"); } }));
    const poster = addPoster();
    document.documentElement.setAttribute("data-pv-live", "");
    const { App } = await import("./App");
    render(<App />);
    const reload = await screen.findByRole("button", { name: "Reload harbour" });
    // .pv-arrival stands at z-index 20 over the poster's 5 (arrival-shell.css), but fades out while the page is live
    expect(reload.closest(".pv-arrival")).not.toBeNull();
    await waitFor(() => expect(document.documentElement.hasAttribute("data-pv-live")).toBe(false));
    expect(poster.isConnected).toBe(true);
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["https://pharos.watch/", "https://pharos.watch/stability-index/"]);
    poster.remove();
    vi.restoreAllMocks();
  });
});

describe("first-paint poster and arrival shell", () => {
  afterEach(cleanup);

  it("keeps identity, the guide and useful links without executing a module", () => {
    expect(shell.title).toBe("PharosVille: a living stablecoin harbour");
    expect(shell.querySelector("#root h1")?.textContent).toBe("PharosVille");
    expect([...shell.querySelectorAll("#root dt")].map((node) => node.textContent)).toEqual(HARBOUR_GUIDE.map((row) => row.term));
    expect([...shell.querySelectorAll("#root dd")].map((node) => node.textContent)).toEqual(HARBOUR_GUIDE.map((row) => row.text));
    expect(HARBOUR_GUIDE[0].text).toMatch(/core stablecoin.*Tokenized fund boats.*Reserve Anchorage/);
    // D20: without JavaScript the card is finished; only admission (main.tsx) writes "Raising the harbour."
    expect(shell.querySelector("#root [role=status]")?.textContent).toBe("");
    expect(indexHtml).not.toContain("Raising the harbour.");
    expect(shell.querySelectorAll("#root nav a")).toHaveLength(2);
    expect(shell.querySelector("#root img, #root canvas")).toBeNull();
    expect(shell.querySelector('link[href="/arrival-shell.css"]')).not.toBeNull();
    expect(shell.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe("https://pharosville.pharos.watch/");
    expect(shell.querySelector('meta[property="og:image"]')?.getAttribute("content")).toBe("https://pharosville.pharos.watch/og-card.png");
  });

  it("paints a poster outside the React root, an illustration with no live numbers and no inline script", () => {
    const poster = shell.querySelector("body > #pv-poster");
    expect(poster?.getAttribute("aria-hidden")).toBe("true");
    const sources = [...(poster?.querySelectorAll("source, img") ?? [])].map((node) => node.getAttribute("srcset") ?? node.getAttribute("src"));
    expect(sources.join(" ")).toMatch(/\/harbour\/poster-1600\.avif/);
    expect(sources.join(" ")).toMatch(/\/harbour\/poster-1600\.webp/);
    // The CSP (public/_headers) pins no script hash: the shell must stay script-free apart from the module entry.
    expect([...shell.querySelectorAll("script")].map((node) => node.getAttribute("src"))).toEqual(["/src/main.tsx"]);
    expect(readFileSync(resolve(process.cwd(), "public/_headers"), "utf8")).not.toMatch(/sha256-/);
    expect(shell.body.textContent).not.toMatch(/PSI \d|\$\d|\d+(?:\.\d+)?\s*%/);
  });

  it("keeps the no-JS, loading and small-screen guide descriptions identical", () => {
    const descriptions = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map((node) => node.textContent);
    const noJsCopy = descriptions(shell, "#root .pv-arrival__guide dd");
    const arrival = render(<ArrivalShell stage="Raising the harbour." />);
    expect(noJsCopy).toHaveLength(3);
    expect(descriptions(arrival.container, ".pv-arrival__guide dd")).toEqual(noJsCopy);
    expect(descriptions(shell, "#pv-welcome .pharosville-narrow__guide dd")).toEqual(noJsCopy);
  });

  it("serves both size explanations and the handoff controls before JavaScript runs", () => {
    const page = shell.getElementById("pv-welcome")!;
    expect(page.closest("#root")).toBeNull();
    expect(page.querySelector("h1")?.textContent).toBe("PharosVille");
    expect(page.querySelector('.pharosville-narrow__reason[data-pv-branch="screen"]')?.textContent)
      .toBe("The live harbour needs a larger screen. Explore the same readings on Pharos.");
    expect(page.querySelector('.pharosville-narrow__reason[data-pv-branch="window"]')?.textContent)
      .toBe(`Give this window at least ${profile} CSS pixels, either way round. The harbour opens automatically.`);
    expect(page.querySelector(".pharosville-narrow__size")?.textContent).toContain("no live readings are embedded here");
    expect(page.querySelector('.pharosville-narrow__size [data-pv-branch="screen"]')?.textContent)
      .toContain(`at least ${profile}, with either dimension first`);
    const analytics = page.querySelector(".pharosville-narrow__actions a");
    expect(analytics?.textContent).toBe("Open Pharos analytics");
    expect(analytics?.getAttribute("href")).toBe("https://pharos.watch/");
    expect(page.querySelector("figcaption")?.textContent).toBe("Illustration, not live readings");
    // the reason and the action precede the illustration; the handoff stays inert until the welcome's module wires it
    expect(page.querySelector(".pharosville-narrow__gate + .pharosville-gate__illustration")).not.toBeNull();
    expect(page.querySelector<HTMLButtonElement>("[data-pv-copy]")?.hidden).toBe(true);
    expect(page.querySelector<HTMLButtonElement>("[data-pv-copy]")?.textContent).toBe("Copy harbour link");
    expect(page.querySelector("[data-pv-copy-status]")?.getAttribute("role")).toBe("status");
    // the illustration stays honest by day and by night, and loads only where the welcome shows
    const still = page.querySelector("img")!;
    expect(still.getAttribute("loading")).toBe("lazy");
    expect(still.getAttribute("alt")).toMatch(/Illustration, not live readings\.$/);
    expect(still.getAttribute("data-pv-night-alt")).toMatch(/Illustration, not live readings\.$/);
    expect(page.querySelectorAll("[data-pv-night]")).toHaveLength(3);
    // d-links' edge hook stays one empty, hidden element
    expect(page.querySelectorAll("#pv-shared-subject")).toHaveLength(1);
    expect(page.querySelector("#pv-shared-subject")?.hasAttribute("hidden")).toBe(true);
    expect(page.querySelectorAll("details")).toHaveLength(2);
    const links = page.querySelectorAll('nav[aria-label="Pharos analytics"] a');
    expect([...links].map((a) => a.getAttribute("href"))).toEqual(
      ["stability-index", "stablecoins", "chains", "depeg", "cemetery"].map((path) => `https://pharos.watch/${path}/`),
    );
  });

  it("names the stability index one way across the welcome surfaces (Q15)", () => {
    const links = shell.querySelectorAll('#pv-welcome a[href="https://pharos.watch/stability-index/"]');
    expect(links).toHaveLength(2);
    for (const link of links) expect(link.textContent).toBe("Pharos Stability Index — market-wide stability");
    expect(indexHtml).not.toMatch(/fleet-wide health score|Peg Stability Index/);
  });

  it("teaches the welcome's details in the harbour's own approved words", () => {
    const approved = ["src/harbour/ui/Ledger.tsx", "src/harbour/ui/facts.ts"].map((file) => readFileSync(resolve(process.cwd(), file), "utf8")).join("\n");
    const paragraphs = shell.querySelectorAll("#pv-welcome details p:not(:has(a))");
    const sentences = [...paragraphs].flatMap((p) => p.textContent.trim().split(/(?<=\.) /));
    expect(sentences.length).toBeGreaterThan(5);
    for (const sentence of sentences) expect(approved, sentence).toContain(sentence);
  });

  it("retains the guide and links when the lazy harbour module rejects", async () => {
    vi.resetModules();
    vi.doMock("./harbour/app/harbour-app", () => { throw new Error("test module transfer failure"); });
    try {
      const { PharosVilleClient: FreshClient } = await import("./client");
      render(<FreshClient />);
      await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/could not load/));
      expect(screen.getByRole("link", { name: "Open Pharos analytics" }).getAttribute("href")).toBe("https://pharos.watch/");
    } finally {
      vi.doUnmock("./harbour/app/harbour-app");
      vi.resetModules();
    }
  });
});
