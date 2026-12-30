import * as THREE from "three";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import { aoHeightTexture, renderGround, type GroundService } from "./ground";
import { getHarbourMaterials } from "./materials";
import { SunRig } from "./sun";
import { updateSway } from "./sway";
import { graphicsValidity } from "../engine/graphics";
import { archipelagoHandoff } from "./archipelago-system";

/**
 * The v3 archipelago static root: ArchipelagoSystem's woodblock cells (handed over via archipelagoHandoff) take the
 * island's place in the ground height field and its AO. Owns the key/fill/world lights and the fitted sun shadow,
 * publishes the 'ground' height-field service, and adds the dev fallback sea when no ocean system is present.
 */
export class IslandSystem implements WorldSystem {
  readonly name = "island";
  readonly sun = new SunRig(4096);
  private root: THREE.Object3D | null = null;
  private fallbackSea: THREE.Mesh | null = null;
  private readonly fallbackBg = new THREE.Color();
  private ground: GroundService | null = null;
  /** v3: the root is the archipelago's (ArchipelagoSystem owns and removes it). */
  private borrowed = false;
  /** The AO heights this system baked, and the shared default they replaced. */
  private ao: { uniform: THREE.IUniform<THREE.Texture>; texture: THREE.Texture; previous: THREE.Texture } | null = null;

  async init(ctx: EngineContext): Promise<void> {
    const layout = ctx.services.get("layout");
    if (!layout) throw new Error("[harbour] island needs the layout service");
    const mats = getHarbourMaterials(ctx);
    const preparation = ctx.services.get("preparation");
    const { min, max } = layout.bounds;
    this.sun.bounds.set(min[0], min[2], max[0], max[2]);
    this.sun.topY = Math.min(60, max[1]);
    ctx.scene.add(this.sun.group);
    ctx.services.set("sun", this.sun);

    const boundsXZ: [number, number, number, number] = [min[0], min[2], max[0], max[2]];
    const handoff = archipelagoHandoff(ctx);
    this.borrowed = !!handoff;
    this.root = handoff?.root ?? new THREE.Group();
    if (!handoff) { this.root.name = "harbour-archipelago-empty"; ctx.scene.add(this.root); }
    this.root.updateMatrixWorld(true);
    const ground = await renderGround(ctx.renderer, this.root, boundsXZ, 1024, ctx.signal, preparation);
    this.ground = ground;
    graphicsValidity(ctx)?.assertValid();
    ctx.services.set("ground", ground);
    const [minX, minZ, maxX, maxZ] = boundsXZ;
    const uniform = mats.ao.uAOTex, texture = aoHeightTexture(ground, 512);
    this.ao = { uniform, texture, previous: uniform.value };
    uniform.value = texture;
    mats.ao.uAOBounds.value.set(minX, maxZ, 1 / (maxX - minX), 1 / (maxZ - minZ));
    this.addFallbackSea(ctx);
  }

  /**
   * Dev scaffolding only: when no ocean system registered its wake service, show a flat style C sea
   * so the shell can be judged on its own. Removed automatically once the ocean lands.
   */
  private addFallbackSea(ctx: EngineContext): void {
    if (ctx.services.has("wake")) return;
    this.fallbackSea = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color("#143F55") }));
    this.fallbackSea.name = "harbour-fallback-sea";
    this.fallbackSea.receiveShadow = false;
    ctx.scene.add(this.fallbackSea);
    if (!ctx.scene.background) ctx.scene.background = this.fallbackBg;
  }

  resize(): void { this.sun.resize(); }

  update(frame: FrameState, ctx: EngineContext): void {
    this.sun.update(ctx, frame.delta);
    // after the rig: a tier change has just replaced the key light's shadow target, and the woodblock surfaces must
    // bind that live depth texture (ArchipelagoSystem updates first, and would bind the disposed / never-drawn one)
    archipelagoHandoff(ctx)?.materials.update(ctx);
    updateSway(ctx); // 08-T3: reduced motion stills the leaf / cloth sway
    if (ctx.scene.background === this.fallbackBg) this.fallbackBg.copy(ctx.uniforms.uHorizon.value).lerp(ctx.uniforms.uZenith.value, 0.25);
    if (this.fallbackSea) (this.fallbackSea.material as THREE.MeshBasicMaterial).color.set("#143F55").multiplyScalar(1 - 0.75 * ctx.uniforms.uNight.value);
  }

  dispose(ctx: EngineContext): void {
    this.sun.dispose();
    ctx.services.delete("sun");
    if (this.root && !this.borrowed) ctx.scene.remove(this.root);
    this.borrowed = false;
    this.root = null;
    if (this.fallbackSea) {
      ctx.scene.remove(this.fallbackSea);
      this.fallbackSea.geometry.dispose(); (this.fallbackSea.material as THREE.Material).dispose();
      this.fallbackSea = null;
    }
    if (ctx.scene.background === this.fallbackBg) ctx.scene.background = null;
    if (this.ao) {
      if (this.ao.uniform.value === this.ao.texture) this.ao.uniform.value = this.ao.previous;
      this.ao.texture.dispose();
      this.ao = null;
    }
    // Engine disposes systems in reverse registration order: lights has released its pillar sampler.
    this.ground?.dispose();
    this.ground = null;
    ctx.services.delete("ground");
    ctx.services.delete("lights");
  }
}
