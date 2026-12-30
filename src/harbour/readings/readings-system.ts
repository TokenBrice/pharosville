import { sceneParams } from "./scene-params";
import * as THREE from "three";
import { ensureMotionService, MotionClock } from "../engine/motion";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import type { HarbourModel, HarbourPayloads, StormFlag } from "../model/types";
import { HarbourEventHub } from "../model/event-hub";
import type { EventKind } from "../model/events";
import { acquireFxTextures, type FxTextures } from "../ocean/textures";
import { getHarbourMaterials } from "../world/materials";
import {
  applyDevCueOverrides, applyDevOverrides, deriveTargets, DEV_OVERRIDE_KEYS, TIDE_FULL_SCALE_PCT,
  type AlertCoin, type LampStep, type LandmarkId, type LandmarkReading, type OfficeState, type TideReading, type WorldTargets,
} from "./bind";
import type { StaleFog } from "./fog";
import { StormCones, type SignalRig } from "./storm-cones";
import { abortable } from "../engine/transport";

/**
 * READINGS: binds model.readings to the world services every time the model updates, always easing
 * (2–4 s; the fog 10 s), never popping. See bind.ts for the grammar.
 *
 * The stale fog amount (service `fog`) is eased here on every layout. v3 prints it as the woodblock composite's sumi
 * fog (PostChain reads `readings.fog`); only v1/v2 load the legacy sea-smoke pass (fog.ts, its own lazy chunk).
 *
 * Service 'readings' (for the UI): per-landmark freshness (current / stale / unknown + age), the
 * tide reading, the mint/burn flow scope (the Mint and the Burn read it: src/harbour/civic), the fog amount. Registered right after the data system so
 * the weather director (next) reads its targets before the sky and the island use them.
 *
 * Dev only: ?psi=TREMOR|none ?psiScore=55 ?offpeg=0.06 ?dews=ALERT ?cones=3 ?tide=-0.8 ?stale=1
 * (see bind.ts applyDevOverrides). The engine's own ?sea= ?cloud= ?wind= ?lamp= ?reach= win.
 * D-3 cues (dev): ?stormflags=N ?maiden=N|id,id ?office=Ethereum:works,Tron:furled (bind.ts applyDevCueOverrides).
 * ?moment=<kind>[:<coin id>] (dev) puts one synthetic event (marked "(dev)") through the Day book and the
 * rarity budget once the fleet is in, for the lanes that stage moments.
 *
 * Service 'events' (model/event-hub.ts): the event detector, the rarity scheduler and the Day book.
 */
export interface ReadingsService {
  /** Bumped whenever the targets change. */
  readonly version: number;
  readonly landmarks: Readonly<Record<LandmarkId, LandmarkReading>>;
  /** Wall-clock ms the landmark ages were measured at (add elapsed time for a live age). */
  readonly asOfMs: number;
  readonly tide: Readonly<TideReading & { fullScalePct: number }>;
  /** Mint/burn flows: the 24 h net and the chains the data covers (the Mint and the Burn show it, D19). */
  readonly flows: Readonly<{ net24hUsd: number | null; scope: string[]; available: boolean; stale: boolean }>;
  readonly psi: Readonly<WorldTargets["psi"]>;
  /** Shapes on the storm station's mast = the supply-weighted DEWS level (0 Calm … 4 Danger); null = no reading. */
  readonly cones: number | null;
  /** The weather band the mast and the sky both show (null = no stress reading). */
  readonly stormBand: NonNullable<WorldTargets["weather"]>["band"] | null;
  /** The DEWS weather target (continuous level 0..4) the weather director eases toward; null = no stress reading. */
  readonly weather: WorldTargets["weather"];
  /** Red pennant at the masthead (band DANGER). */
  readonly pennant: boolean;
  /** The individual coins at Alert or worse, worst first (the panel lists them; the mast does not count them). */
  readonly alerts: readonly AlertCoin[];
  /** Sea fog now, 0..1 (only ever non-zero when the fleet data is stale/unavailable). */
  readonly fog: number;
  /** DA-04: coins flying a masthead storm signal, worst first, ≤ 5 (render from here: dev ?stormflags=N applies). */
  readonly stormFlags: readonly StormFlag[];
  /** DA-07: coin ids on their maiden voyage (render from here: dev ?maiden= applies). */
  readonly maidens: readonly string[];
  /** T6: chain name → harbour office state (works ≥ +8 % 30 d, held to +6 %; furled ≤ −8 %; neutral when stale). */
  readonly offices: Readonly<Record<string, OfficeState>>;
  /** True when dev URL overrides are bending the readings. */
  readonly overridden: boolean;
  subscribe(fn: () => void): () => void;
}


/** Lantern glow colour per lamp step (linear-ish multipliers for the lighthouse glow sprite). */
const LANTERN: Array<[number, number, number]> = [[1.0, 0.86, 0.62], [1.0, 0.58, 0.2], [1.0, 0.2, 0.11]];
/** Beam / halo colour per lamp step: warm white, amber, signal red. */
const BEAM_HEX = ["#FFE8C2", "#FFA63D", "#FF4A36"] as const;
/** Lens emissive per step (the cached 'lens' material). */
const LENS_HEX = ["#FFE0A8", "#FFB04A", "#FF5A3E"] as const;
const FOG_IN_SEC = 10, FOG_OUT_SEC = 6;
const SWEEP_TAU = 1.2, LIT_SEC = 2.5;
/** Daytime lens boost under a caution lamp (× uLamp ≈ 0.4 at noon): a steady lit glass + the rhythm flare. */
const DAY_LAMP = 14, DAY_FLASH = 40;

export class ReadingsSystem implements WorldSystem {
  readonly name = "readings";
  private model: HarbourModel | null = null;
  private targets: WorldTargets | null = null;
  private version = 0;
  private readonly listeners = new Set<() => void>();
  private readonly q = sceneParams(location.search);
  private readonly dev = import.meta.env.DEV && DEV_OVERRIDE_KEYS.some((k) => this.q.has(k));
  private fx: FxTextures | null = null;
  private fog: StaleFog | null = null;
  private clock: MotionClock | null = null;
  private readonly decorativeTime = new THREE.Uniform(0);
  private fogS = 0;
  private periodS = 12;
  private litS = 1;
  /** The lamp last sent to the beam (-1 dark); null until the first, so that a PSI first installed as unavailable puts it out too. */
  private lastLamp: number | null = null;
  private lastReach = -1;
  private lastSea: number | null = -1;
  private windS = 0.3;
  private alertS = 0;
  private cones: StormCones | null = null;
  private signalMissing = false;
  /**
   * The visitor has watched the station's current reading fly, so a band change hauls in view. False until the first
   * known reading is up, and again from a tab hide: the reading found on the return is placed at once, not hauled.
   */
  private signalSeen = false;
  private readonly onVisibility = (): void => { if (document.hidden) this.signalSeen = false; };
  private landmarksBound = false;
  private bindTries = 0;
  private heldFor: boolean | null = null;
  /** The Pharos lamp glass: its own material so it can go dark (unknown PSI) and take the lamp colour. */
  private lensMat: THREE.MeshStandardMaterial | null = null;
  private readonly lensLevel: THREE.IUniform<number> = { value: 1 };
  /** The 'events' service (model/event-hub.ts): detector + rarity scheduler + Day book. */
  private readonly events = new HarbourEventHub(Date.now());
  /** Dev only: `?moment=<kind>[:<coin id>]` injects one synthetic event once the fleet is in. */
  private devMoment: string | null = import.meta.env.DEV ? this.q.get("moment") : null;

  async init(ctx: EngineContext): Promise<void> {
    document.addEventListener("visibilitychange", this.onVisibility);
    // v1/v2 only: the legacy sea-smoke pass and its noise (v3's woodblock composite carries the stale bank as its sumi fog)
    if (ctx.services.get("layout")?.version !== 3) {
      this.fx = await acquireFxTextures(ctx);
      const { StaleFog } = await abortable(import("./fog"), ctx.signal);
      this.fog = new StaleFog(ctx.composer, ctx.camera, this.fx.noise, this.decorativeTime);
    }
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- getters below read live system state
    const sys = this;
    const svc: ReadingsService = {
      get version() { return sys.version; },
      get landmarks() { return sys.targets?.landmarks ?? EMPTY_LANDMARKS; },
      get asOfMs() { return sys.model?.builtAtMs ?? 0; },
      get tide() { return { ...(sys.targets?.tide ?? { pct: null, level: 0 }), fullScalePct: TIDE_FULL_SCALE_PCT }; },
      get flows() {
        const f = sys.targets?.flows;
        return { net24hUsd: f?.net24hUsd ?? null, scope: f?.scope ?? [], available: f?.available ?? false, stale: f?.stale ?? false };
      },
      get psi() { return sys.targets?.psi ?? { lit: false, sweepSec: 12, reach: 0, lamp: 0 as LampStep, band: null, score: null, qualified: false }; },
      get cones() { return sys.targets?.cones ?? null; },
      get stormBand() { return sys.targets?.weather?.band ?? null; },
      get weather() { return sys.targets?.weather ?? null; },
      get pennant() { return sys.targets?.pennant ?? false; },
      get alerts() { return sys.targets?.alerts ?? []; },
      get fog() { return sys.fogS; },
      get offices() { return sys.targets?.offices ?? {}; },
      get stormFlags() { return sys.targets?.stormFlags ?? []; },
      get maidens() { return sys.targets?.maidens ?? []; },
      get overridden() { return sys.dev; },
      subscribe(fn) { sys.listeners.add(fn); return () => sys.listeners.delete(fn); },
    };
    ctx.services.set("readings", svc);
    ctx.services.set("events", this.events);
  }

  /**
   * The payloads the installed model was built from. The live feed moves on while the next fleet is being prepared, and
   * reading it beside an older model would pair two polls (and spend the newer poll's events on the older reading).
   */
  private modelPayloads(ctx: EngineContext): Readonly<HarbourPayloads> | undefined {
    return ctx.services.get("model-payloads") ?? ctx.services.get("feed")?.payloads;
  }

  /** After every model build: the event detector reads the accepted readings (the sim already reacted). */
  private observeEvents(ctx: EngineContext, model: HarbourModel, nowMs: number, reduced: boolean): void {
    const payloads = this.modelPayloads(ctx);
    if (payloads) this.events.observe(model, payloads, nowMs, reduced);
    if (this.devMoment && model.hasFleet && model.boats.length) {
      const [kind, id] = this.devMoment.split(":");
      this.devMoment = null;
      const b = model.boats.find((x) => x.id === id) ?? model.boats.find((x) => x.state !== "wrecked") ?? model.boats[0];
      this.events.inject({ id: `dev:${kind}:${nowMs}`, kind: kind as EventKind, atMs: nowMs, firstSeenMs: nowMs, endpoint: "stablecoins",
        coinId: b.id, symbol: b.symbol, field: "dev", from: null, to: null, text: `(dev) ${kind} · ${b.symbol}` }, nowMs, reduced);
    }
  }

  /** Island + lighthouse nodes load after this system's init: bind them on the first frames. */
  private bindLandmarks(ctx: EngineContext): void {
    if (this.landmarksBound) return;
    // v3 has no legacy island.glb landmark nodes: the Pharos lens is driven through the lighthouse service,
    // and the old scene-wide polling must not run at all (D4-01).
    if (ctx.services.get("layout")?.version === 3) { this.landmarksBound = true; return; }
    if (this.bindTries++ > 600) return;
    const scene = ctx.scene;
    // the island's named nodes mark "the island is in" (the tide board is gone, P6 D19; the old storm mast may go too)
    const oldMast = scene.getObjectByName("storm_mast");
    if (!oldMast && !scene.getObjectByName("tide_gauge")) return;
    // the storm signal has ONE home, the Storm-signal Station's own mast (bindSignal): the island's old mast goes
    oldMast?.removeFromParent();
    this.landmarksBound = true;
    this.bindLens(ctx);
  }

  /** The station's signal rig (civic plot 'stormstation', manifest anchor 'signal'): hoist the DEWS shapes there. */
  private bindSignal(ctx: EngineContext): void {
    if (this.cones || this.signalMissing) return;
    const civic = ctx.services.get("civic");
    if (!civic?.plots) return;
    let plot: { root: THREE.Object3D; anchors?: Record<string, unknown> } | undefined;
    for (const p of civic.plots.values()) if (p.kind === "stormstation") plot = p;
    if (!plot) return;
    const rig = plot.anchors?.signal as SignalRig | undefined;
    if (!rig?.slots?.length) { this.signalMissing = true; return; }
    const mats = getHarbourMaterials(ctx);
    // moored bows point into the wind (layout.wind): the pennant streams the other way
    const bow = ctx.services.get("layout")?.wind?.bowHeadingRad ?? -1.0;
    this.cones = new StormCones(plot.root, rig, mats.kit(), mats.emissive("#FF3A26", "#3A1712"),
      ctx.services.get("lights"), bow + Math.PI);
    this.cones.setCount(this.targets?.cones ?? null, this.targets?.pennant ?? false);
  }

  private bindLens(ctx: EngineContext): void {
    const root = ctx.scene.getObjectByName("harbour-lighthouse");
    if (!root) return;
    const m = new THREE.MeshStandardMaterial({ color: new THREE.Color("#3B3A33"), roughness: 0.15, metalness: 0, emissive: new THREE.Color(LENS_HEX[0]) });
    m.name = "hb_pharos_lamp";
    const lamp = ctx.uniforms.uLamp, level = this.lensLevel;
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uLamp = lamp;
      shader.uniforms.uLensLevel = level;
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uLamp;\nuniform float uLensLevel;")
        .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= uLamp * uLensLevel;");
    };
    let bound = false;
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && !Array.isArray(mesh.material) && mesh.material.name === "hb_emissive") { mesh.material = m; bound = true; }
    });
    if (bound) this.lensMat = m; else m.dispose();
  }

  private retarget(ctx: EngineContext, model: HarbourModel): void {
    const payloads = this.modelPayloads(ctx);
    let t = deriveTargets({
      model,
      chainsChange7d: model.readings.tide.change7d,
      stablecoinsAttempted: payloads?.stablecoins !== undefined,
      chainRows: payloads?.chains?.data?.chains,
      prevOffices: this.targets?.offices,
    });
    if (this.dev) t = applyDevCueOverrides(applyDevOverrides(t, this.q), this.q, model);
    this.targets = t;
    this.version++;
    this.cones?.setCount(t.cones, t.pennant);
    for (const fn of this.listeners) fn();
  }

  update(frame: FrameState, ctx: EngineContext): void {
    const dt = frame.delta;
    this.clock ??= new MotionClock(ensureMotionService(ctx));
    this.decorativeTime.value = this.clock.step(dt);
    const model = ctx.services.get("model");
    const motion = ctx.services.get("motion");
    const reduced = motion?.reduced ?? (import.meta.env.DEV && this.q.get("motion") === "reduce");
    if (model && model !== this.model) { this.model = model; this.retarget(ctx, model); this.observeEvents(ctx, model, frame.nowMs, reduced); }
    this.events.tick(frame.nowMs, reduced);
    this.bindLandmarks(ctx);
    this.bindSignal(ctx);
    // the first installed reading (a fresh load, a tab return) flies at once: a haul would state a lower band for
    // seconds (a lone cone reads Alert while the reading is Danger); once a known reading is up, band changes haul
    if (!this.signalSeen && this.cones && this.targets) {
      this.cones.setCount(this.targets.cones, this.targets.pennant, true);
      this.signalSeen = this.targets.cones !== null;
    }
    const t = this.targets;
    if (!t) return;
    const U = ctx.uniforms;

    // ---- 1. PSI → the Pharos (rhythm, lamp colour, lit) and the beam (reach, colour)
    // until the model on show was built with /api/stability-index tried (not merely answered: the feed runs ahead of
    // the model) the Pharos keeps its boot state (SYNCING is not "unlit")
    const psiTried = this.dev || this.modelPayloads(ctx)?.stability !== undefined;
    const lh = psiTried ? ctx.services.get("lighthouse") : undefined;
    const beam = psiTried ? ctx.services.get("beam") : undefined;
    if (lh) {
      this.periodS += (t.psi.sweepSec - this.periodS) * (1 - Math.exp(-dt / SWEEP_TAU));
      if (Math.abs(lh.period - this.periodS) > 1e-3) lh.setSweep(this.periodS);
      const litT = t.psi.lit ? 1 : 0;
      this.litS = litT > this.litS ? Math.min(litT, this.litS + dt / LIT_SEC) : Math.max(litT, this.litS - dt / LIT_SEC);
      const litE = this.litS * this.litS * (3 - 2 * this.litS);
      if (lh.setLitLevel) lh.setLitLevel(litE);
      else lh.setLit(this.litS > 0.5);
      // caution by day: the lantern is lit amber in daylight (a steady lamp behind the glass) and
      // flares as each beam panel swings past the viewer, so TREMOR+ reads on the Pharos at noon
      const alertT = t.psi.lit && t.psi.lamp > 0 ? 1 : 0;
      this.alertS += (alertT - this.alertS) * (1 - Math.exp(-dt / 2));
      const day = Math.max(0, Math.min(1, 1 - U.uNight.value));
      let flash = 0;
      if (this.alertS > 1e-3 && day > 1e-3) {
        const h = lh.sweepAngle(), cam = ctx.camera.position, lp = lh.lanternPosition;
        const tx = cam.x - lp.x, tz = cam.z - lp.z, l = Math.hypot(tx, tz) || 1;
        flash = Math.pow(Math.abs((Math.sin(h) * tx + Math.cos(h) * tz) / l), 12);
      }
      this.lensLevel.value = litE * (1 + this.alertS * day * (DAY_LAMP + DAY_FLASH * flash));
      // v3 woodblock beacon glass: the live PSI band colour, eased lit level (dark when unknown/stale) and day flash
      lh.setLens?.(LENS_HEX[t.psi.lit ? t.psi.lamp : 0], litE, this.alertS * day, flash);
      beam?.setDayPresence?.(this.alertS);
    }
    const lhAny = ctx.services.get("lighthouse");
    if (lhAny && this.heldFor !== reduced) {
      this.heldFor = reduced;
      lhAny.hold?.(reduced ? cameraLeftHeading(ctx.camera) : null);
    }
    if (beam) {
      // unlit: ease the beam to black (the beam lerps its colour), so the lantern goes out, not off
      const step: LampStep = t.psi.lamp;
      const lamp = t.psi.lit ? step : -1;
      if (lamp !== this.lastLamp && !this.q.has("lamp")) {
        this.lastLamp = lamp;
        beam.setColor(t.psi.lit ? BEAM_HEX[step] : "#000000");
        if (t.psi.lit) {
          lh?.setLampColor?.(new THREE.Color(...LANTERN[step]));
          this.lensMat?.emissive.set(LENS_HEX[step]);
        }
      }
      if (t.psi.reach !== this.lastReach && !this.q.has("reach")) { this.lastReach = t.psi.reach; beam.setReach(t.psi.reach); }
      beam.setQualified?.(t.psi.qualified === true);
    }

    // ---- 2. sea state (the ocean eases its own swell)
    const ocean = ctx.services.get("ocean");
    if (ocean && t.sea !== this.lastSea && !this.q.has("sea")) {
      this.lastSea = t.sea;
      ocean.setSeaState(t.sea ?? 1);
    }

    // ---- 3. weather: DEWS → the weather director (src/harbour/weather) eases the sky, wind, rain/snow,
    //      lightning and the overcast light from `weather` (no random weather); the mast's flag flaps here
    const w = t.weather;
    this.windS += ((w?.wind ?? 0.3) - this.windS) * (1 - Math.exp(-dt * 0.5));

    // ---- 4. fog, only for retained, dated stale fleet data; rolls in over 10 s
    const fogT = t.fog ? 1 : 0;
    this.fogS = fogT > this.fogS ? Math.min(1, this.fogS + dt / FOG_IN_SEC) : Math.max(0, this.fogS - dt / FOG_OUT_SEC);
    const fogE = this.fogS * this.fogS * (3 - 2 * this.fogS);
    this.fog?.update(fogE, U.uHaze.value, U.uHorizon.value, U.uNight.value);

    // ---- 5. landmarks: the storm signal (the station's mast)
    this.cones?.update(dt, this.decorativeTime.value, this.windS, reduced, ctx.camera.position);
  }

  dispose(ctx: EngineContext): void {
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.fog?.dispose();
    this.fx?.release();
    this.cones?.dispose();
    this.lensMat?.dispose();
    ctx.services.delete("readings");
    ctx.services.delete("events");
  }
}

const EMPTY_LANDMARKS = {} as Record<LandmarkId, LandmarkReading>;

/** Heading (layout convention: beam along (sin h, 0, cos h)) pointing to the screen-left, a little toward the viewer. */
function cameraLeftHeading(camera: THREE.PerspectiveCamera): number {
  camera.updateMatrixWorld();
  const e = camera.matrixWorld.elements;
  const rx = e[0], rz = e[2];          // camera right (world)
  const bx = e[8], bz = e[10];         // camera back (toward the viewer)
  const x = -rx + 0.35 * bx, z = -rz + 0.35 * bz;
  return Math.atan2(x, z);
}
