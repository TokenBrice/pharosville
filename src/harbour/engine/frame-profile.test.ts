import { describe, expect, it, vi } from "vitest";
import { FrameProfile } from "./frame-profile";

describe("FrameProfile", () => {
  it("wraps in chronological order, retains sums/max, and resets every population", () => {
    const profile = new FrameProfile(3);
    for (let frame = 1; frame <= 5; frame++) {
      profile.frames++; profile.tag("stage:fleet");
      profile.ms.TOTAL = (profile.ms.TOTAL ?? 0) + frame;
      profile.max.TOTAL = frame;
      profile.record({ frame, revision: 2, tier: "low", dpr: 1, cpuMs: frame, rafGapMs: frame * 2 });
    }
    expect(profile.snapshot()).toMatchObject({ frames: 5, ms: { TOTAL: 15 }, max: { TOTAL: 5 }, cpu: { samples: 3, p50Ms: 4, p95Ms: 5, p99Ms: 5 } });
    expect(profile.snapshot().samples.map((s) => s.frame)).toEqual([3, 4, 5]);
    expect(profile.snapshot().samples[0].tags).toEqual(["stage:fleet"]);
    profile.reset();
    expect(profile.snapshot()).toMatchObject({ frames: 0, ms: {}, max: {}, samples: [], cpu: { p95Ms: null } });
  });

  it("preserves GL calls during upload profiling, tags reused-buffer uploads and removes its hooks", () => {
    const profile = new FrameProfile();
    const original = vi.fn(() => 42);
    const gl = { bufferSubData: original } as unknown as WebGL2RenderingContext;
    profile.trackUploads(gl);
    expect(gl.bufferSubData(1, 0, new Float32Array([1]))).toBe(42);
    profile.record({ frame: 1, revision: 1, tier: "high", dpr: 1, cpuMs: 2, rafGapMs: 16 });
    expect(profile.snapshot().samples[0].tags).toEqual(["upload:bufferSubData"]);
    expect(original).toHaveBeenCalledOnce();
    expect(original.mock.contexts[0]).toBe(gl);
    profile.dispose();
    expect(gl.bufferSubData).toBe(original);
  });
});
