import { afterEach, describe, expect, it, vi } from "vitest";
import { PerspectiveCamera, Vector3 } from "three";
import { CameraRig } from "../engine/camera-rig";
import type { EngineContext } from "../engine/types";
import layoutJson from "../data/layout.json";
import { waterlineRail } from "./framing";
import { devCamera, LayoutSystem } from "./layout-system";
import type { HarbourLayout } from "./types";

const prodLayout = layoutJson as unknown as HarbourLayout;

describe("development camera URL", () => {
  const rig = new CameraRig(new PerspectiveCamera());
  it("ignores every production cam override", () => expect(devCamera("1,2,3,400,26", rig, false)).toBeNull());
  it.each(["", "1,2,3", "1,,3,400", "1,2,3,0", "1,2,3,-1", "1,2,3,NaN", "1,2,3,Infinity", "1,2,3,400,4", "1,2,3,400,86", "1,2,3,400,26,5"])("rejects malformed/unsafe %s", (raw) => expect(devCamera(raw, rig, true)).toBeNull());
  it("accepts exactly four/five finite values, bounding pan/distance and pitch endpoints", () => {
    expect(devCamera("1,2,3,400", rig, true)).toEqual([1, 2, 3, 400]);
    expect(devCamera("999999,2,-999999,999999,5", rig, true)).toEqual([600, 2, -600, 900, 5]);
    expect(devCamera("1,2,3,1,85", rig, true)).toEqual([1, 2, 3, 90, 85]);
  });
});

describe("?view=waterline on the archipelago", () => {
  const boot = async (search: string) => {
    vi.stubGlobal("location", { search });
    const camera = new PerspectiveCamera(37, 1.6), rig = new CameraRig(camera);
    const ctx = { camera, rig, services: new Map(), assets: { json: async () => prodLayout } } as unknown as EngineContext;
    const system = new LayoutSystem();
    await system.init(ctx);
    return { system, rig, ctx, camera };
  };
  afterEach(() => vi.unstubAllGlobals());

  it("lands on the Waterline rail itself (a cut), not on a free copy of its pose", async () => {
    const { rig, camera } = await boot("?view=waterline");
    expect(rig.mode).toBe("rail");
    expect(rig.railProgress).toBe(0);
    const eye = waterlineRail(prodLayout)!.points[0];
    expect(camera.position.distanceTo(new Vector3(...eye))).toBeLessThan(1e-6);
  });

  it("stays on the rail through a resize (a tablet turned round)", async () => {
    const { system, rig, ctx, camera } = await boot("?view=waterline");
    camera.aspect = 0.75; camera.updateProjectionMatrix();
    system.resize(768, 1024, ctx);
    expect(rig.mode).toBe("rail");
  });

  it("leaves the other views as free presets", async () => {
    const { rig } = await boot("?view=passage");
    expect(rig.mode).not.toBe("rail");
  });

  it.each(["toString", "constructor", "__proto__", "hasOwnProperty"])("ignores inherited preset key %s", async (view) => {
    const fallback = await boot("");
    const resolved = await boot(`?view=${view}`);
    expect(resolved.rig.mode).toBe(fallback.rig.mode);
    expect(resolved.camera.position.toArray()).toEqual(fallback.camera.position.toArray());
  });
});
