import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ calls: [] as string[], fail: "" }));
const step = (name: string) => { h.calls.push(name); if (h.fail === name) throw new Error(name); };

vi.mock("three", async (importOriginal) => {
  class WebGLRenderer {
    debug = { checkShaderErrors: false, onShaderError: null };
    shadowMap = {}; info = {};
    domElement = Object.assign(new EventTarget(), {
      remove: () => step("canvas.remove"), style: {},
      addEventListener: (type: string) => step(`+${type}`), removeEventListener: (type: string) => step(`-${type}`),
    });
    getContext() { return { MAX_VIEWPORT_DIMS: "dims", getParameter: (name?: string) => (name === "dims" ? [8192, 8192] : 8192), getExtension: () => null }; }
    getPixelRatio() { return 1; }
    setDrawingBufferSize() { step("resize"); }
    dispose() { step("renderer.dispose"); }
  }
  return { ...(await importOriginal<typeof import("three")>()), WebGLRenderer };
});
vi.mock("postprocessing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("postprocessing")>()),
  EffectComposer: class { setSize() {} dispose() { step("composer.dispose"); } },
}));
vi.mock("./post", () => ({
  PostChain: class {
    bloom = {};
    constructor() { step("post"); }
    setQuality() {} installDepthPrepass() { step("depth"); } dispose() { step("post.dispose"); }
  },
}));
vi.mock("./prefetch", () => ({ prefetchHarbour: () => step("prefetch") }));

import { Engine } from "./engine";

describe("engine construction", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); h.calls.length = 0; h.fail = ""; });

  it.each(["post", "depth", "resize", "prefetch"])("releases everything it took when %s fails, and rethrows", (fail) => {
    const listening = new Map<string, number>();
    const count = (d: number) => (type: string) => { listening.set(type, (listening.get(type) ?? 0) + d); };
    const global = { addEventListener: count(1), removeEventListener: count(-1) };
    vi.stubGlobal("window", { ...global });
    vi.stubGlobal("addEventListener", global.addEventListener); vi.stubGlobal("removeEventListener", global.removeEventListener);
    vi.stubGlobal("document", { hidden: false, ...global, querySelector: () => null });
    vi.stubGlobal("location", { search: "", hash: "" });
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal("matchMedia", () => ({ matches: false, ...global }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.fail = fail;
    const container = { appendChild: vi.fn(), clientWidth: 1000, clientHeight: 700 } as unknown as HTMLElement;
    expect(() => new Engine(container)).toThrowError(fail);
    expect(warn).not.toHaveBeenCalled();
    expect(h.calls.at(-1)).toBe("renderer.dispose");
    for (const call of ["-webglcontextlost", "-webglcontextrestored", "canvas.remove", "composer.dispose"]) expect(h.calls).toContain(call);
    expect(h.calls.includes("post.dispose")).toBe(fail !== "post");
    expect([...listening].filter(([, n]) => n !== 0)).toEqual([]);
    expect(window.__harbour).toBeUndefined();
  });
});
