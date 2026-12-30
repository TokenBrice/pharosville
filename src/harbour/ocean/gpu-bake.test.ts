import type { Services } from "../engine/services";
import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineContext } from "../engine/types";
import { ProgramPreparation } from "../engine/prepare";
import { createWorldUniforms } from "../engine/uniforms";
import { bakeTexture } from "./gpu-bake";
import { acquireFxTextures } from "./textures";

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("window", globalThis); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function harness() {
  const previous = new THREE.WebGLRenderTarget(), controller = new AbortController();
  let target: THREE.WebGLRenderTarget | null = previous;
  const reflected = vi.fn(), draws: { target: THREE.WebGLRenderTarget; mipmaps: boolean; at: number }[] = [];
  const renderer = {
    autoClear: true, extensions: { has: () => false }, initTexture: vi.fn(),
    getRenderTarget: () => target, getActiveCubeFace: () => 2, getActiveMipmapLevel: () => 3,
    setRenderTarget: vi.fn((next: THREE.WebGLRenderTarget | null) => { target = next; }),
    compile: vi.fn(), properties: { get: () => ({ programs: new Map([[0, { getUniforms: reflected, getAttributes: reflected }]]) }) },
    render: vi.fn(() => {
      expect(reflected).toHaveBeenCalled();
      draws.push({ target: target!, mipmaps: target!.texture.generateMipmaps, at: Date.now() });
    }),
  };
  const ctx = { renderer, signal: controller.signal, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), uniforms: createWorldUniforms(), services: new Map() as Services } as unknown as EngineContext;
  const preparation = new ProgramPreparation(ctx); ctx.services.set("preparation", preparation);
  return { ctx, renderer, previous, controller, draws, preparation };
}

describe("prepared startup bakes", () => {
  it("prepares against the actual target, draws once and publishes only the complete bake", async () => {
    const h = harness(); let published = false;
    const pending = bakeTexture(h.ctx, "void main() { gl_FragColor = vec4(1.0); }", { width: 8, height: 8 }).then((target) => { published = true; return target; });
    expect(h.renderer.render).not.toHaveBeenCalled();
    // Without KHR, compilation and reflection finish in the same submission frame.
    await vi.advanceTimersByTimeAsync(64);
    const texture = await pending;
    expect(h.renderer.compile).toHaveBeenCalledOnce();
    expect(published).toBe(true);
    expect(h.draws).toHaveLength(1);
    expect(h.draws.map((d) => d.mipmaps)).toEqual([true]);
    expect(h.draws.every((d) => d.target === texture)).toBe(true);
    expect(texture.width).toBe(8); expect(texture.height).toBe(8);
    expect(h.renderer.setRenderTarget).toHaveBeenLastCalledWith(h.previous, 2, 3); expect(h.renderer.autoClear).toBe(true);
    texture.dispose(); h.preparation.dispose(); expect(vi.getTimerCount()).toBe(0);
  });

  it("restores the renderer after a failed procedural draw", async () => {
    const other = harness(); other.renderer.render.mockImplementation(() => { throw new Error("draw failed"); });
    const failed = bakeTexture(other.ctx, "void main() { gl_FragColor = vec4(1.0); }", { width: 8, height: 8 });
    const failure = expect(failed).rejects.toThrow("draw failed");
    await vi.advanceTimersByTimeAsync(100); await failure;
    expect(other.renderer.getRenderTarget()).toBe(other.previous); expect(other.renderer.autoClear).toBe(true);
    other.preparation.dispose(); expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects publication when cancellation occurs inside the final draw", async () => {
    const h = harness();
    const render = h.renderer.render.getMockImplementation()!;
    h.renderer.render.mockImplementation(() => { render(); h.controller.abort(); });
    const pending = bakeTexture(h.ctx, "void main() { gl_FragColor = vec4(1.0); }", { width: 8, height: 8 });
    const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(100); await cancelled;
    expect(h.draws).toHaveLength(1); expect(h.renderer.getRenderTarget()).toBe(h.previous);
    h.preparation.dispose();
  });
});

describe("shared FX textures", () => {
  const KEY = "fx:textures";

  it("keeps the bake alive for a caller still awaiting when its sibling releases", async () => {
    const h = harness();
    const second = vi.fn();
    const first = acquireFxTextures(h.ctx).then((fx) => { fx.release(); return fx; });
    const waiting = acquireFxTextures(h.ctx).then((fx) => { second(h.ctx.services.has(KEY)); return fx; });
    await vi.advanceTimersByTimeAsync(100);
    await first;
    const fx = await waiting;
    expect(second).toHaveBeenCalledWith(true);
    const freed = vi.fn();
    h.draws[0]!.target.addEventListener("dispose", freed);
    expect(freed).not.toHaveBeenCalled();
    fx.release();
    expect(freed).toHaveBeenCalledOnce();
    expect(h.ctx.services.has(KEY)).toBe(false);
    h.preparation.dispose();
  });

  it("ignores a repeated release and bakes again once every claim is gone", async () => {
    const h = harness();
    const both = Promise.all([acquireFxTextures(h.ctx), acquireFxTextures(h.ctx)]);
    await vi.advanceTimersByTimeAsync(100);
    const [a, b] = await both, freed = vi.fn();
    expect(h.draws).toHaveLength(1);
    h.draws[0]!.target.addEventListener("dispose", freed);
    a.release(); a.release();
    expect(freed).not.toHaveBeenCalled();
    b.release(); b.release();
    expect(freed).toHaveBeenCalledOnce();
    const again = acquireFxTextures(h.ctx);
    await vi.advanceTimersByTimeAsync(100);
    const fresh = await again;
    expect(h.draws).toHaveLength(2);
    a.release();
    expect(h.ctx.services.has(KEY)).toBe(true);
    fresh.release();
    h.preparation.dispose();
  });

  it("evicts a failed bake so the next caller retries", async () => {
    const h = harness(), render = h.renderer.render.getMockImplementation()!;
    h.renderer.render.mockImplementationOnce(() => { throw new Error("draw failed"); });
    const failed = Promise.allSettled([acquireFxTextures(h.ctx), acquireFxTextures(h.ctx)]);
    await vi.advanceTimersByTimeAsync(100);
    expect((await failed).map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(h.ctx.services.has(KEY)).toBe(false);
    h.renderer.render.mockImplementation(render);
    const retry = acquireFxTextures(h.ctx);
    await vi.advanceTimersByTimeAsync(100);
    (await retry).release();
    expect(h.ctx.services.has(KEY)).toBe(false);
    h.preparation.dispose();
  });
});
