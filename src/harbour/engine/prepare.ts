import * as THREE from "three";
import { PREPARATION_DEFINES, type EngineContext, type PreparationEntry, type PreparationService } from "./types";
import { getHarbourMaterials } from "../world/materials";
import { graphicsValidity } from "./graphics";
import { PreparationQueue, type PreparationPriority, type SubmissionOptions } from "./preparation-queue";

const aborted = () => new DOMException("Preparation superseded", "AbortError");
export const isPreparationAbort = (error: unknown): boolean => error instanceof DOMException && error.name === "AbortError";
type Restore = () => void;
export type PreparationPrioritySource = PreparationPriority | (() => PreparationPriority);
export interface PreparedPrograms { readonly sources: ReadonlySet<THREE.Material>; readonly status: "complete" | "timed-out"; dispose(): void }
interface PreparedProgram { isReady(): boolean; getUniforms(): unknown; getAttributes(): unknown }
const PREPARATION_TIMEOUT_MS = 30000;
const DETACHED_ATTEMPTS = 3;

/**
 * Prepare a detached root before publication, retrying supersession. Repeated live-material replacement must not erase
 * a system's scenery: once the attempts run out it is shown as is. Resolves false when cancelled; other errors reject.
 */
export async function prepareDetached(
  preparation: Pick<PreparationService, "prepareGroup"> | undefined, root: THREE.Object3D, label: string, cancelled: () => boolean,
): Promise<boolean> {
  for (let attempt = 1; preparation && !cancelled(); attempt++) {
    try { await preparation.prepareGroup(root); break; }
    catch (error) {
      if (cancelled()) return false;
      if (!isPreparationAbort(error)) throw error;
      if (attempt < DETACHED_ATTEMPTS) continue;
      console.warn(`[harbour] ${label} preparation repeatedly superseded; showing current scenery`, error);
      break;
    }
  }
  return !cancelled();
}

/** A deadline in visible time: the preparation queue runs on animation frames, which a hidden tab never gets. */
function visibleDeadline(ms: number, expire: () => void): () => void {
  const page = typeof document === "undefined" ? undefined : document;
  let remaining = ms, since = 0, timer: number | undefined;
  const pause = () => {
    if (timer === undefined) return;
    clearTimeout(timer); timer = undefined;
    remaining -= performance.now() - since;
  };
  const sync = () => {
    if (page?.hidden) { pause(); return; }
    if (timer !== undefined) return;
    since = performance.now();
    timer = window.setTimeout(expire, Math.max(0, remaining));
  };
  page?.addEventListener?.("visibilitychange", sync);
  sync();
  return () => { clearTimeout(timer); page?.removeEventListener?.("visibilitychange", sync); };
}

type DefinesRecord = Record<string, string | number | boolean>;

/** Material-owner hook: target-tier defines for a cloned preparation material (clone-local; live defines stay intact). */
function preparationDefinesOf(material: THREE.Material): DefinesRecord | undefined {
  const hook = (material as unknown as Record<PropertyKey, unknown>)[PREPARATION_DEFINES];
  return typeof hook === "function" ? (hook as () => DefinesRecord | undefined)() : undefined;
}

/** The program-affecting shader-stage identity: Three interns custom shader code by exact source string. */
interface FingerprintContext {
  /** This pass's memo: a material is fingerprinted once per collection (or per verification). */
  readonly cache: WeakMap<THREE.Material, string>;
  readonly shaderIds: Map<string, number>;
  /** Cross-pass signatures (collection only: verification always recomputes from live state). */
  readonly store?: SignatureStore;
}

/** Bound on interned shader sources; past it the table and every stored signature restart together. */
const SHADER_ID_CAP = 2048;

interface StoredSignature {
  readonly generation: number;
  readonly version: number;
  readonly programKey: string;
  readonly defines: string;
  readonly envMap: unknown;
  readonly toneMapped: boolean;
  readonly transparent: boolean;
  readonly key: string;
}

/**
 * Material fingerprints kept across preparation passes (boot, each tier, late groups, seasons), so a repeated pass does
 * not rebuild every material's full program identity. An entry stands while everything Three itself re-keys a live
 * program on still matches: `material.version` (needsUpdate), the custom program cache key and the defines — both
 * read under the pass's tier scope, so scoped Low/High variants never share an entry — plus transparency, the
 * auto-detected tone-mapping flag and environment map. Shader ids are interned in the same table for the store's
 * lifetime: stored keys embed them, so the two only ever reset together (replacing the Map so active passes keep theirs).
 */
export class SignatureStore {
  shaderIds = new Map<string, number>();
  private entries = new WeakMap<THREE.Material, StoredSignature>();
  private generation = 0;
  hits = 0;
  misses = 0;

  /** Start of a collection pass: never resets mid-pass, so one pass's keys always share one id table. */
  begin(): void { if (this.shaderIds.size > SHADER_ID_CAP) this.clear(); }

  lookup(material: THREE.Material, programKey: string, defines: string): string | undefined {
    const entry = this.entries.get(material);
    const m = material as unknown as Record<string, unknown>;
    if (entry && entry.generation === this.generation && entry.version === material.version && entry.programKey === programKey
      && entry.defines === defines && entry.envMap === (m.envMap ?? null) && entry.toneMapped === !!m.toneMapped
      && entry.transparent === !!material.transparent) {
      this.hits++;
      return entry.key;
    }
    this.misses++;
    return undefined;
  }

  remember(material: THREE.Material, programKey: string, defines: string, key: string): void {
    const m = material as unknown as Record<string, unknown>;
    this.entries.set(material, {
      generation: this.generation, version: material.version, programKey, defines, envMap: m.envMap ?? null,
      toneMapped: !!m.toneMapped, transparent: !!material.transparent, key,
    });
  }

  forget(material: THREE.Material | undefined): void { if (material) this.entries.delete(material); }

  clear(): void { this.shaderIds = new Map(); this.entries = new WeakMap(); this.generation++; }
}

const TEXTURE_PROGRAM_SLOTS = [
  "map", "alphaMap", "aoMap", "lightMap", "bumpMap", "normalMap", "displacementMap", "emissiveMap",
  "metalnessMap", "roughnessMap", "anisotropyMap", "clearcoatMap", "clearcoatNormalMap", "clearcoatRoughnessMap",
  "iridescenceMap", "iridescenceThicknessMap", "sheenColorMap", "sheenRoughnessMap", "specularMap",
  "specularColorMap", "specularIntensityMap", "transmissionMap", "thicknessMap", "gradientMap", "matcap", "envMap",
] as const;

function internShader(ctx: FingerprintContext, code: string): number {
  if (!code) return 0;
  let id = ctx.shaderIds.get(code);
  if (id === undefined) { id = ctx.shaderIds.size + 1; ctx.shaderIds.set(code, id); }
  return id;
}

function definesKey(defines: unknown): string {
  if (!defines || typeof defines !== "object") return "-";
  const record = defines as Record<string, unknown>;
  return Object.keys(record).sort().map((key) => `${key}=${String(record[key])}`).join(",");
}

/**
 * All material-level inputs to Three r186's WebGLPrograms parameters/cache key (uniform values and colours do not
 * affect the linked program). Uses the scoped target defines hook when an owner supplies one.
 */
function materialFingerprint(material: THREE.Material, ctx: FingerprintContext): string {
  const cached = ctx.cache.get(material);
  if (cached !== undefined) return cached;
  const m = material as unknown as Record<string, unknown>;
  const defines = definesKey(preparationDefinesOf(material) ?? m.defines);
  const programKey = material.customProgramCacheKey();
  const stored = ctx.store?.lookup(material, programKey, defines);
  if (stored !== undefined) { ctx.cache.set(material, stored); return stored; }
  const parts: unknown[] = [
    m.type, m.isRawShaderMaterial ? 1 : 0, m.glslVersion ?? "", m.precision ?? "",
    m.side ?? 0, m.shadowSide ?? -1, m.transparent ? 1 : 0, m.blending ?? 0,
    m.alphaToCoverage ? 1 : 0, (m.alphaTest as number | undefined ?? 0) > 0 ? 1 : 0, m.alphaHash ? 1 : 0,
    m.premultipliedAlpha ? 1 : 0, m.dithering ? 1 : 0, m.toneMapped ? 1 : 0,
    m.vertexColors ? 1 : 0, m.wireframe ? 1 : 0, m.flatShading ? 1 : 0, m.fog ? 1 : 0,
    m.sizeAttenuation ? 1 : 0, m.combine ?? 0, m.normalMapType ?? 0,
    m.depthPacking ?? -1, m.forceSinglePass ? 1 : 0,
    m.clipIntersection ? 1 : 0, m.clipShadows ? 1 : 0, m.clipping ? 1 : 0,
    (m.clippingPlanes as unknown[] | null | undefined)?.length ?? 0, m.index0AttributeName ?? "",
  ];
  const extensions = m.extensions as { clipCullDistance?: boolean; multiDraw?: boolean } | undefined;
  parts.push(extensions?.clipCullDistance ? 1 : 0, extensions?.multiDraw ? 1 : 0);
  parts.push(defines);
  const vertexShader = typeof m.vertexShader === "string" ? m.vertexShader : "";
  const fragmentShader = typeof m.fragmentShader === "string" ? m.fragmentShader : "";
  parts.push(internShader(ctx, vertexShader), internShader(ctx, fragmentShader));
  parts.push(programKey);
  for (const slot of TEXTURE_PROGRAM_SLOTS) {
    const texture = m[slot] as (THREE.Texture & { channel?: number; isVideoTexture?: boolean }) | null | undefined;
    if (!texture) { parts.push("-"); continue; }
    let tag = `${texture.channel ?? 0}`;
    if (slot === "normalMap") tag += `:${texture.format}`;
    if (slot === "map" || slot === "emissiveMap") tag += `:${texture.isVideoTexture ? 1 : 0}:${texture.colorSpace}`;
    if (slot === "envMap") {
      const image = texture.image as { width?: number; height?: number } | null | undefined;
      tag += `:${texture.mapping}:${image?.width ?? 0}x${image?.height ?? 0}`;
    }
    parts.push(tag);
  }
  parts.push(
    (m.anisotropy as number | undefined ?? 0) > 0 ? 1 : 0,
    (m.clearcoat as number | undefined ?? 0) > 0 ? 1 : 0,
    (m.dispersion as number | undefined ?? 0) > 0 ? 1 : 0,
    (m.retroreflectivity as number | undefined ?? 0) > 0 ? 1 : 0,
    (m.iridescence as number | undefined ?? 0) > 0 ? 1 : 0,
    (m.sheen as number | undefined ?? 0) > 0 ? 1 : 0,
    (m.transmission as number | undefined ?? 0) > 0 ? 1 : 0,
  );
  const key = parts.join("|");
  ctx.cache.set(material, key);
  ctx.store?.remember(material, programKey, defines, key);
  return key;
}

/** Geometry/object traits that alter Three's program parameters (object type, batching, attributes, morphs). */
function objectFingerprint(object: THREE.Object3D): string {
  const o = object as unknown as Record<string, unknown>;
  const kind = o.isSprite ? "sprite" : o.isPoints ? "points" : o.isLine ? "line" : o.isMesh ? "mesh" : "other";
  const geometry = o.geometry as THREE.BufferGeometry | undefined;
  const attrs = geometry?.attributes as Record<string, THREE.BufferAttribute | undefined> | undefined;
  const morph = geometry?.morphAttributes as Record<string, unknown[] | undefined> | undefined;
  const instanced = o.isInstancedMesh === true, batched = o.isBatchedMesh === true, skinned = o.isSkinnedMesh === true;
  return [
    kind, instanced ? 1 : 0, batched ? 1 : 0, skinned ? 1 : 0,
    instanced && o.instanceColor !== null && o.instanceColor !== undefined ? 1 : 0,
    batched && o._colorsTexture !== null && o._colorsTexture !== undefined ? 1 : 0,
    instanced && o.morphTexture !== null && o.morphTexture !== undefined ? 1 : 0,
    attrs?.position ? 1 : 0, attrs?.normal ? 1 : 0, attrs?.tangent ? 1 : 0,
    attrs?.color ? attrs.color.itemSize : 0,
    attrs?.uv ? 1 : 0, attrs?.uv1 ? 1 : 0, attrs?.uv2 ? 1 : 0, attrs?.uv3 ? 1 : 0,
    morph?.position?.length ?? 0, morph?.normal?.length ?? 0, morph?.color?.length ?? 0,
  ].join(",");
}

/** Screen vs render-target output variant: controls outputColorSpace and toneMapping in Three's parameters. */
function targetVariant(target: THREE.WebGLRenderTarget | null): string {
  if (!target) return "screen";
  const xr = (target as THREE.WebGLRenderTarget & { isXRRenderTarget?: boolean }).isXRRenderTarget === true;
  return xr ? `xr:${target.texture.colorSpace}` : "rt";
}

function collectVisibleLights(root: THREE.Object3D, camera: THREE.Camera, out: THREE.Light[]): void {
  const visit = (object: THREE.Object3D): void => {
    if (!object.visible) return;
    if ((object as THREE.Light).isLight && object.layers.test(camera.layers)) out.push(object as THREE.Light);
    const children = object.children;
    for (let i = 0; i < children.length; i++) visit(children[i]);
  };
  visit(root);
}

/** A tiny lights-only stand-in scene matching what renderer.compile gathers from the source scene + camera. */
function standInScene(source: THREE.Scene | undefined, camera: THREE.Camera): THREE.Scene {
  const standIn = new THREE.Scene();
  if (!source) return standIn;
  const lights: THREE.Light[] = [];
  collectVisibleLights(source, camera, lights);
  standIn.fog = source.fog;
  standIn.environment = source.environment;
  standIn.environmentRotation.copy(source.environmentRotation);
  // Borrow the visible layer-compatible lights without reparenting them: compile only traverses children.
  for (const light of lights) standIn.children.push(light);
  return standIn;
}

function lightingSignature(standIn: THREE.Scene, globals: string): string {
  let sun = 0, directional = 0, point = 0, spot = 0, rectArea = 0, hemi = 0, probe = 0;
  // Three interleaves per-type shadow-map counts (including spotShadow) into its program parameters:
  // keep every count in the signature so shadow variants never collide in the dedupe cache.
  let sunShadow = 0, directionalShadow = 0, pointShadow = 0, spotShadow = 0, shadows = 0;
  for (const child of standIn.children) {
    const light = child as THREE.Light & { isSunLight?: boolean; isLightProbe?: boolean };
    if (!light.isLight) continue;
    if (light.castShadow) shadows++;
    if (light.isSunLight) { sun++; if (light.castShadow) sunShadow++; }
    else if ((light as THREE.DirectionalLight).isDirectionalLight) { directional++; if (light.castShadow) directionalShadow++; }
    else if ((light as THREE.SpotLight).isSpotLight) { spot++; if (light.castShadow) spotShadow++; }
    else if ((light as THREE.PointLight).isPointLight) { point++; if (light.castShadow) pointShadow++; }
    else if ((light as THREE.RectAreaLight).isRectAreaLight) rectArea++;
    else if ((light as THREE.HemisphereLight).isHemisphereLight) hemi++;
    else if (light.isLightProbe) probe++;
  }
  const fog = standIn.fog ? ((standIn.fog as THREE.FogExp2).isFogExp2 ? "e" : "f") : "-";
  const environment = standIn.environment as (THREE.Texture & { image?: { width?: number; height?: number } | null }) | null;
  const env = environment ? `${environment.mapping}:${environment.image?.width ?? 0}x${environment.image?.height ?? 0}` : "-";
  return `L${sun},${directional},${point},${spot},${rectArea},${hemi},${probe};S${sunShadow},${directionalShadow},${pointShadow},${spotShadow},${shadows};F${fog};E${env};G${globals}`;
}

/** A cancelled consumer stops waiting without cancelling a shared warm-up. */
export function preparationConsumer<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  if (signal.aborted) return Promise.reject(aborted());
  return new Promise<T>((resolve, reject) => {
    const cancel = () => { signal.removeEventListener("abort", cancel); reject(aborted()); };
    signal.addEventListener("abort", cancel, { once: true });
    void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

/**
 * ShaderMaterial.copy deep-clones uniforms (and drops render-target textures). Clone its other state
 * through a read-only source view instead, then share uniforms: preparation never writes their values.
 * Keeping the real subclass preserves postprocessing's define setters without mutating the live source.
 */
export function preparationMaterial<T extends THREE.Material>(source: T): T {
  let material: T;
  if (source instanceof THREE.ShaderMaterial) {
    const copySource = Object.create(source) as T & THREE.ShaderMaterial;
    copySource.uniforms = {};
    copySource.uniformsGroups = [];
    const shader = copySource.clone() as T & THREE.ShaderMaterial;
    shader.uniforms = source.uniforms;
    shader.uniformsGroups = source.uniformsGroups;
    material = shader;
  } else material = source.clone();
  material.onBeforeCompile = source.onBeforeCompile;
  const variant = preparationDefinesOf(source);
  if (variant) (material as unknown as { defines?: DefinesRecord }).defines = { ...variant };
  const key = source.customProgramCacheKey();
  material.customProgramCacheKey = () => key;
  return material;
}

/** Mirrors r186's PCF getDepthMaterial parameters, not its private material cache. */
export function preparationDepth(object: THREE.Mesh, source: THREE.Material): THREE.Material {
  const depth = object.customDepthMaterial ? preparationMaterial(object.customDepthMaterial) : new THREE.MeshDepthMaterial();
  const colour = source as THREE.MeshStandardMaterial;
  const material = depth as THREE.MeshDepthMaterial;
  material.visible = source.visible;
  material.side = source.shadowSide ?? (source.side === THREE.FrontSide ? THREE.BackSide : source.side === THREE.BackSide ? THREE.FrontSide : THREE.DoubleSide);
  material.wireframe = colour.wireframe;
  material.map = colour.map;
  material.alphaMap = colour.alphaMap;
  material.alphaTest = source.alphaToCoverage ? 0.5 : source.alphaTest;
  material.clipShadows = source.clipShadows;
  material.clippingPlanes = source.clippingPlanes;
  material.clipIntersection = source.clipIntersection;
  material.displacementMap = colour.displacementMap;
  material.displacementScale = colour.displacementScale;
  material.displacementBias = colour.displacementBias;
  return depth;
}

/** Shared bounded submissions and owned programs; compiler polling never sees live material state. */
export class ProgramPreparation implements PreparationService {
  private readonly entries = new Set<PreparationEntry>();
  private readonly held = new Map<THREE.Object3D, PreparedPrograms>();
  private readonly uploads = new WeakMap<THREE.Texture, number>();
  readonly queue = new PreparationQueue();
  private readonly pendingUploads = new WeakMap<THREE.Texture, Promise<void>>();
  /** Running batches; the value marks those covering the whole world (superseded by any change to it). */
  private readonly active = new Map<AbortController, boolean>();
  private readonly retiring = new Map<THREE.Material, number>();
  /** World identity: what every attached and registered program was prepared against. */
  private epoch = 0;
  /** Shared state (season, lighting, teardown) that detached groups and passes were prepared against. */
  private groupEpoch = 0;
  private seasonRequest = 0;
  private disposed = false;
  private timeoutWarned = false;
  private current: PreparedPrograms | undefined;
  private readonly signatures = new SignatureStore();
  constructor(private readonly ctx: EngineContext) {}

  get generation(): number { return this.epoch; }
  get stats() { return this.queue.stats; }
  /** Cross-pass material signature reuse (diagnostics and tests). */
  get signatureStats(): { readonly hits: number; readonly misses: number; readonly shaders: number } {
    return { hits: this.signatures.hits, misses: this.signatures.misses, shaders: this.signatures.shaderIds.size };
  }

  submit<T>(work: (deadline: number) => T, options: SubmissionOptions = {}): Promise<T> {
    return this.queue.submit(work, { signal: this.ctx.signal, ...options });
  }

  register(entry: PreparationEntry): () => void {
    this.entries.add(entry); this.invalidateWorld();
    return () => { this.entries.delete(entry); this.held.get(entry.root)?.dispose(); this.held.delete(entry.root); this.invalidateWorld(); };
  }

  /** Cancellation also covers queued submissions and compiler polling ownership. */
  invalidate(): void {
    this.epoch++; this.groupEpoch++;
    for (const controller of [...this.active.keys()]) controller.abort();
  }

  /** The attached scene or registered passes changed: detached groups in flight are unaffected and keep going. */
  invalidateWorld(): void {
    this.epoch++;
    for (const [controller, world] of [...this.active]) if (world) controller.abort();
  }

  async stageTexture(texture: THREE.Texture, options: SubmissionOptions = {}): Promise<void> {
    if (texture.isRenderTargetTexture || !texture.image || this.uploads.get(texture) === texture.version) return;
    const pending = this.pendingUploads.get(texture);
    if (pending) {
      try { await preparationConsumer(pending, options.signal); }
      catch (error) { if (!isPreparationAbort(error) || options.signal?.aborted || this.disposed) throw error; }
      return this.stageTexture(texture, options);
    }
    const upload = this.submit(() => {
      if (this.uploads.get(texture) === texture.version) return;
      this.ctx.renderer.initTexture(texture);
      this.uploads.set(texture, texture.version);
    }, options);
    this.pendingUploads.set(texture, upload);
    try { await upload; } finally { if (this.pendingUploads.get(texture) === upload) this.pendingUploads.delete(texture); }
  }

  /**
   * A canvas texture uploaded in bands of `rows` canvas rows, one band per submission: a whole large canvas is one
   * indivisible texSubImage2D (B17's 3072×2400 logo atlas: 54 ms at CPU ×4). The storage is allocated first with no
   * pixels (three's `dataReady`); each band is copied 1:1 onto a band-sized canvas and uploaded at its (flipped)
   * offset with the same unpack state, and the last band generates the mip chain. Same texels as stageTexture.
   */
  async stageTextureRows(texture: THREE.Texture, rows: number, options: SubmissionOptions = {}): Promise<void> {
    const image = texture.image as HTMLCanvasElement | undefined;
    if (texture.isRenderTargetTexture || !image || this.uploads.get(texture) === texture.version) return;
    if (this.pendingUploads.has(texture) || !(rows > 0 && rows < image.height)) return this.stageTexture(texture, options);
    const renderer = this.ctx.renderer, gl = renderer.getContext(), { width, height } = image;
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = rows;
    const g = canvas.getContext("2d")!, band = new THREE.CanvasTexture(canvas), at = new THREE.Vector2();
    const version = texture.version, mips = texture.generateMipmaps;
    // uploadTexture's colour-space unpack for this texture (copyTextureToTexture leaves it as last set)
    const working = THREE.ColorManagement.getPrimaries(THREE.ColorManagement.workingColorSpace);
    const conversion = texture.colorSpace === THREE.NoColorSpace || THREE.ColorManagement.getPrimaries(texture.colorSpace) === working ? gl.NONE : gl.BROWSER_DEFAULT_WEBGL;
    const upload = (async () => {
      await this.submit(() => {
        texture.source.dataReady = false;
        try { renderer.initTexture(texture); } finally { texture.source.dataReady = true; }
      }, options);
      for (let y = 0; y < height; y += rows) {
        await this.submit(() => {
          const h = Math.min(rows, height - y);
          if (canvas.height !== h) canvas.height = h;
          g.clearRect(0, 0, width, h);
          g.drawImage(image, 0, y, width, h, 0, 0, width, h);
          renderer.state.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, conversion);
          texture.generateMipmaps = mips && y + h >= height;
          try { renderer.copyTextureToTexture(band, texture, null, at.set(0, texture.flipY ? height - y - h : y)); }
          finally { texture.generateMipmaps = mips; }
        }, options);
      }
      this.uploads.set(texture, version);
    })();
    this.pendingUploads.set(texture, upload);
    try { await upload; } finally {
      if (this.pendingUploads.get(texture) === upload) this.pendingUploads.delete(texture);
      canvas.width = canvas.height = 0;
    }
  }

  stageTextures(root: THREE.Object3D, options: SubmissionOptions = {}): void {
    const textures = new Set<THREE.Texture>();
    const seen = new Set<THREE.Material>();
    root.traverse((object) => {
      const material = (object as THREE.Mesh).material;
      for (const m of Array.isArray(material) ? material : material ? [material] : []) {
        // instanced scenery shares a handful of materials: scan each one's texture slots once
        if (seen.has(m)) continue;
        seen.add(m);
        for (const value of Object.values(m)) if (value instanceof THREE.Texture) textures.add(value);
        if (m instanceof THREE.ShaderMaterial) for (const uniform of Object.values(m.uniforms)) {
          if (uniform.value instanceof THREE.Texture) textures.add(uniform.value);
        }
      }
    });
    void Promise.all([...textures].map((texture) => this.stageTexture(texture, options))).catch((error: unknown) => {
      if (!isPreparationAbort(error)) console.error("[harbour] texture preparation failed", error);
    });
  }

  async prepareGroup(root: THREE.Object3D): Promise<void> {
    // Scene and season changes retry detached additions against the new current state.
    while (!this.disposed) {
      const epoch = this.groupEpoch;
      try {
        const batch = await this.prepare([{ root, camera: this.ctx.camera, target: () => this.ctx.composer.inputBuffer, scene: this.ctx.scene }]);
        if (epoch !== this.groupEpoch) { batch.dispose(); continue; }
        this.held.get(root)?.dispose();
        const sources = new Set<THREE.Material>();
        root.traverse((object) => {
          const material = (object as THREE.Mesh).material;
          for (const source of Array.isArray(material) ? material : material ? [material] : []) sources.add(source);
        });
        const release = () => {
          batch.dispose();
          for (const source of sources) source.removeEventListener("dispose", release);
          this.held.delete(root);
        };
        for (const source of sources) source.addEventListener("dispose", release);
        this.held.set(root, { sources: batch.sources, status: batch.status, dispose: release });
        // The root may be published under any attached parent, where no scene event reports it: tier batches
        // prepared without it are stale, but other work in flight stays valid.
        this.epoch++;
        return;
      } catch (error) { if (!isPreparationAbort(error) || this.disposed || epoch === this.groupEpoch) throw error; }
    }
    throw aborted();
  }

  async prepareSeason(scope: () => Restore, commit: () => void): Promise<void> {
    const request = ++this.seasonRequest;
    this.invalidate();
    while (!this.disposed && request === this.seasonRequest) {
      const epoch = this.epoch;
      try {
        const batch = await this.prepareWorld(scope);
        if (this.disposed || epoch !== this.epoch || request !== this.seasonRequest) { batch.dispose(); continue; }
        commit(); this.adopt(batch); this.invalidate();
        return;
      } catch (error) { if (!isPreparationAbort(error) || this.disposed || epoch === this.epoch) throw error; }
    }
    throw aborted();
  }

  async prepareWorld(scope?: () => Restore, priority: PreparationPrioritySource = "visible", signal?: AbortSignal): Promise<PreparedPrograms> {
    if (this.disposed) throw aborted();
    return this.prepare([
      { root: this.ctx.scene, camera: this.ctx.camera, target: () => this.ctx.composer.inputBuffer, scene: this.ctx.scene },
      ...this.entries,
    ], scope, signal, priority, true);
  }

  adopt(batch: PreparedPrograms): void {
    this.current?.dispose(); this.current = batch;
    // A world preparation now owns all attached late material variants too.
    for (const old of this.held.values()) {
      let covered = true;
      for (const source of old.sources) if (!batch.sources.has(source)) { covered = false; break; }
      if (covered) old.dispose();
    }
  }

  private programs(material: THREE.Material) {
    const properties = this.ctx.renderer.properties.get(material) as { programs?: Map<unknown, PreparedProgram> };
    return properties.programs?.values() ?? [];
  }

  /** ANGLE may still query a cancelled link. Keep its material alive until KHR completion or teardown. */
  private pollRetiring(): void {
    void this.submit((deadline) => {
      for (const [material, expires] of this.retiring) {
        if (performance.now() >= expires || Array.from(this.programs(material)).every((p) => p.isReady())) {
          this.retiring.delete(material);
          material.dispose();
        }
        if (performance.now() >= deadline) break;
      }
      if (this.retiring.size) this.pollRetiring();
    }, { priority: "background", nextFrame: true }).catch((error: unknown) => {
      if (!isPreparationAbort(error)) console.error("[harbour] shader retirement failed", error);
    });
  }

  async prepare(entries: readonly PreparationEntry[], scope?: () => Restore, signal?: AbortSignal, priority: PreparationPrioritySource = "visible", world = false): Promise<PreparedPrograms> {
    const resolvePriority = (): PreparationPriority => (typeof priority === "function" ? priority() : priority);
    const controller = new AbortController();
    const currentEpoch = () => (world ? this.epoch : this.groupEpoch), epoch = currentEpoch();
    const cancel = () => controller.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted || this.disposed) controller.abort();
    this.active.set(controller, world);
    const materials: THREE.Material[] = [];
    // Matches the colour/depth format of r186's PCF map, including during boot before a live map exists.
    const shadowTarget = new THREE.WebGLRenderTarget(1, 1);
    shadowTarget.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
    shadowTarget.depthTexture.compareFunction = THREE.LessEqualCompare;
    const parallel = this.ctx.renderer.extensions.has("KHR_parallel_shader_compile");
    const observedSources = new Set<THREE.Material>();
    let released = false, complete = false;
    const batch: PreparedPrograms & { status: PreparedPrograms["status"] } = { sources: observedSources, status: "complete", dispose: () => {
      if (released) return;
      released = true;
      if (parallel && !complete && !this.disposed && materials.length) {
        const schedule = !this.retiring.size;
        const expires = performance.now() + PREPARATION_TIMEOUT_MS;
        for (const material of materials) this.retiring.set(material, expires);
        if (schedule) this.pollRetiring();
      } else for (const material of materials) material.dispose();
      materials.length = 0; shadowTarget.dispose();
    } };
    let timedOut = false;
    const clearDeadline = visibleDeadline(PREPARATION_TIMEOUT_MS, () => { timedOut = true; cancel(); });
    const onAbort = () => { if (!timedOut) batch.dispose(); };
    controller.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const { renderer } = this.ctx;
      const r = renderer as unknown as {
        toneMapping?: number; outputColorSpace?: string; localClippingEnabled?: boolean; clippingPlanes?: unknown[];
        shadowMap?: { enabled?: boolean; type?: number };
      };
      const globals = `tm:${r.toneMapping ?? ""};oc:${r.outputColorSpace ?? ""};sm:${r.shadowMap?.enabled ? 1 : 0}:${r.shadowMap?.type ?? ""};clip:${r.localClippingEnabled ? 1 : 0}:${r.clippingPlanes?.length ?? 0}`;
      this.signatures.begin();
      const fingerprints: FingerprintContext = { cache: new WeakMap(), shaderIds: this.signatures.shaderIds, store: this.signatures };
      const standIns = new Map<THREE.Scene | undefined, Map<THREE.Camera, { scene: THREE.Scene; lighting: string }>>();
      const standInFor = (scene: THREE.Scene | undefined, camera: THREE.Camera): { scene: THREE.Scene; lighting: string } => {
        let byCamera = standIns.get(scene);
        if (!byCamera) { byCamera = new Map(); standIns.set(scene, byCamera); }
        let entry = byCamera.get(camera);
        if (!entry) {
          const standIn = standInScene(scene, camera);
          entry = { scene: standIn, lighting: lightingSignature(standIn, globals) };
          byCamera.set(camera, entry);
        }
        return entry;
      };
      type RenderableObject = THREE.Object3D & {
        material: THREE.Material | THREE.Material[]; castShadow: boolean; customDepthMaterial?: THREE.Material;
      };
      interface CompileWork {
        readonly entry: PreparationEntry;
        readonly object: RenderableObject;
        readonly source: THREE.Material;
        readonly shadow: boolean;
        readonly standIn: THREE.Scene;
        readonly lighting: string;
        readonly targetKind: string;
        readonly key: string;
      }
      const work = new Map<string, CompileWork>();
      const signatureOf = (item: Pick<CompileWork, "object" | "source" | "shadow" | "lighting" | "targetKind">, ctx: FingerprintContext): string => {
        const sourceKey = materialFingerprint(item.source, ctx);
        const customDepth = item.object.customDepthMaterial
          ? `cd:${materialFingerprint(item.object.customDepthMaterial, ctx)}`
          : "-";
        return `${item.shadow ? "d" : "c"}|${item.object.castShadow ? 1 : 0}|${item.targetKind}|${objectFingerprint(item.object)}|${sourceKey}|${customDepth}|${item.lighting}`;
      };

      // Collect unique program-affecting signatures synchronously under the tier scope.
      let restoreCollection: Restore | undefined;
      try {
        restoreCollection = scope?.();
        for (const entry of entries) {
          getHarbourMaterials(this.ctx).prepareSeasonDepth(entry.root);
          const objects: RenderableObject[] = [];
          entry.root.traverse((object) => { if ((object as RenderableObject).material) objects.push(object as RenderableObject); });
          this.stageTextures(entry.root, { signal: controller.signal, priority: resolvePriority() });
          let colorTargetKind: string | undefined;
          const standIn = standInFor(entry.scene, entry.camera);
          for (const object of objects) {
            const sources = Array.isArray(object.material) ? object.material : [object.material];
            for (const source of sources) {
              if (!observedSources.has(source)) { observedSources.add(source); source.addEventListener("dispose", cancel); }
              if (object.castShadow && object.customDepthMaterial && !observedSources.has(object.customDepthMaterial)) {
                observedSources.add(object.customDepthMaterial); object.customDepthMaterial.addEventListener("dispose", cancel);
              }
              for (const shadow of object.castShadow ? [false, true] : [false]) {
                const targetKind = shadow ? "rt" : (colorTargetKind ??= targetVariant(entry.target()));
                const probe = { object, source, shadow, lighting: standIn.lighting, targetKind };
                const key = signatureOf(probe, fingerprints);
                if (!work.has(key)) work.set(key, { entry, ...probe, standIn: standIn.scene, key });
              }
            }
          }
        }
      } finally {
        restoreCollection?.();
      }

      for (const item of work.values()) {
        await this.submit(() => {
          const target = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
          const object = item.object, source = item.source;
          const live = object.material, children = object.children;
          let restore: Restore | undefined;
          let material: THREE.Material | undefined;
          try {
            restore = scope?.();
            const resolvedTarget = item.shadow ? shadowTarget : item.entry.target();
            const targetKind = item.shadow ? "rt" : targetVariant(resolvedTarget);
            const verifyCtx: FingerprintContext = { cache: new WeakMap(), shaderIds: fingerprints.shaderIds };
            const verified = signatureOf({ ...item, targetKind }, verifyCtx);
            if (verified !== item.key) {
              // changed since collection: the retry recomputes these from live state
              this.signatures.forget(source); this.signatures.forget(object.customDepthMaterial);
              throw aborted();
            }
            material = item.shadow ? preparationDepth(object as unknown as THREE.Mesh, source) : preparationMaterial(source);
            materials.push(material);
            object.material = material;
            object.children = [];
            renderer.setRenderTarget(resolvedTarget);
            // compileAsync adds an independent timer per material. Only our cancellable queue polls KHR.
            const compile = () => renderer.compile(object, item.entry.camera, item.standIn);
            const graphics = graphicsValidity(this.ctx);
            if (graphics) graphics.checkPreparation(compile); else compile();
          } finally {
            object.material = live; object.children = children;
            restore?.();
            renderer.setRenderTarget(target, face, mip);
          }
        }, { signal: controller.signal, priority: resolvePriority() });
      }

      // Reflect each unique WebGLProgram once after KHR completion.
      const reflected = new Set<PreparedProgram>();
      for (const material of materials) {
        // Reflect only owned programs. Without KHR one indivisible driver call can exceed the allowance.
        for (const program of this.programs(material)) {
          if (reflected.has(program)) continue;
          reflected.add(program);
          if (parallel) {
            let ready = await this.submit(() => program.isReady(), { signal: controller.signal, priority: resolvePriority() });
            while (!ready) ready = await this.submit(() => program.isReady(), { signal: controller.signal, priority: resolvePriority(), nextFrame: true });
          }
          await this.submit(() => {
            const reflect = () => { program.getUniforms(); program.getAttributes(); };
            const graphics = graphicsValidity(this.ctx);
            if (graphics) graphics.checkPreparation(reflect); else reflect();
          }, { signal: controller.signal, priority: resolvePriority() });
        }
      }
      if (controller.signal.aborted) throw aborted();
      graphicsValidity(this.ctx)?.assertValid();
      complete = true;
      return batch;
    } catch (error) {
      try { graphicsValidity(this.ctx)?.assertValid(); } catch (failure) { batch.dispose(); throw failure; }
      if (timedOut && !this.disposed && !signal?.aborted && epoch === currentEpoch()) {
        // Preparation is an optimization, never permission to erase scenery. Keep submitted program
        // references alive for the first real draw; it may synchronously finish the remaining work.
        if (!this.timeoutWarned) {
          this.timeoutWarned = true;
          console.warn("[harbour] shader preparation timed out; showing scenery with possible first-use compilation", error);
        }
        batch.status = "timed-out";
        return batch;
      }
      batch.dispose();
      throw error;
    }
    finally {
      clearDeadline(); this.active.delete(controller);
      signal?.removeEventListener("abort", cancel);
      for (const source of observedSources) source.removeEventListener("dispose", cancel);
      controller.signal.removeEventListener("abort", onAbort);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.invalidate();
    this.queue.dispose();
    for (const material of this.retiring.keys()) material.dispose();
    this.retiring.clear();
    this.current?.dispose();
    for (const batch of this.held.values()) batch.dispose();
    this.held.clear(); this.entries.clear();
    this.signatures.clear();
  }
}
