import * as THREE from "three";
import prelaunchBook from "virtual:pharosville-prelaunch";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import { isAbort } from "../engine/failure";
import { removeStaticDepth } from "../world/depth-prepass";
import type { HarbourLayout } from "../layout/types";
import { getLightsStore } from "../lights/lights-service";
import type { HarbourModel } from "../model/types";
import { acquireFxTextures, type FxTextures } from "../ocean/textures";
import { ensureMotionService, type MotionService } from "../ui/services";
import { getHarbourMaterials, type HarbourMaterials } from "../world/materials";
import type { WoodblockMaterials } from "../world/woodblock-materials";
import { archipelagoHandoff, shoalsDisc } from "../world/archipelago-system";
import { CIVIC_BASE, isStatic, loadPlot, mergeStatic, pieceCentres, toWorld, type CivicManifest, type CivicPlot, type LoadedPlot } from "./assemble";
import { CivicBoards, flagPlace, wallPlace, type BoardSlot } from "./boards";
import { BurnFurnace, BURN_GLOW_WB, plumeLee } from "./burn";
import { applyFlowOverrides, civicFlows, flowLedger, flowValued, workLevels, type CivicFlows, type FlowSide } from "./flows";
import type { AcropolisInstruments, InstrumentInputs, ScopeTargets } from "./instruments";
import { woodblockCivicFireActive } from "./fx";
import { MINT_GLOW_WB, MINT_WORKERS, MintWorks } from "./mint";
import type { Shipyard } from "./shipyard";
import type { QuayPort, Workers, WorkerSlot } from "./workers";
import { gradeTally, launchedIds, officeGrades, supplyWeightedGrade, topMovers, type ChainMove, type HullStage, type PrelaunchCoin, type PrelaunchMilestone } from "./yard";
import type { StelePrint } from "./paint";

/**
 * CIVIC: the P6 utility quarter (D19–D21). Loads public/harbour/civic/<kind>.glb at every layout.civic plot
 * (harbour material port, still parts merged to one draw per material, lamps/windows/furnaces into the
 * 'lights' service) and runs the three working landmarks:
 *   the Mint   chimneys, furnaces, presses, waterwheel, workers ∝ mint volume (24 h + the latest closed hour)
 *   the Burn   fire, embers, coins down the chute, plume ∝ burn volume; the darker plume when the net is negative
 *   the Yard   the registry's pre-launch coins as hulls by construction stage (build-time projection of prelaunch.json)
 * and tells the data stories of the other utility buildings without a hover (boards.ts / paint.ts, one draw):
 *   the Storm-signal Station   the one home of the DEWS signal: its own mast (manifest anchor 'signal', exposed on the
 *                              plot entry) where readings/storm-cones.ts hoists the cones and drums; the band chalked
 *                              on its weather board
 *   the Harbourmaster          the movers hoist: the day's top gaining harbour's crest (green hoist stripe) and the top
 *   the Registry               "REGISTER OF SHIPPING" on its frieze, its house flag, the grade board (shields A–F, counts)
 *                              losing harbour's (red stripe), no cones (24 h chain supply change, /api/chains)
 * Stale / no flow reading: the fires bank to embers and the chimneys go quiet (the readings fog carries the rest).
 * Scope of the flows: Ethereum · Base · Arbitrum.
 *
 * Service 'civic' (read structurally by the UI, the audio and picking): see CivicService.
 * Dev only: ?mint=…&burn=… (≤ 1 an activity, else a 24 h USD volume); ?stale=mintBurn banks the fires.
 * `?civic=0` skips the quarter (A/B captures).
 */

export interface CivicPickable { kind: "landmark"; id: string; position: [number, number, number]; radius: number; coinId?: string }

export interface CivicService {
  /** Bumped when anything below changes shape (plots loaded, yard rebuilt, flows re-read). */
  readonly version: number;
  readonly mint: FlowSide;
  readonly burn: FlowSide;
  readonly net24hUsd: number | null;
  readonly scope: readonly string[];
  /** -1 the Burn dominates … +1 the Mint dominates. */
  readonly dominance: number;
  /** Stale / no reading: fires banked. */
  readonly banked: boolean;
  /** The Mint's activity 0..1 (the audio layer's mint rate). */
  readonly mintRate: number;
  /** The Burn's activity 0..1 (the audio layer's furnace; 0 while banked / stale). */
  readonly burnRate: number;
  /** The displayed work levels (workLevels(flows)): the audio layer reads the same numbers the scene draws. */
  readonly levels?: { readonly mint: number; readonly burn: number };
  readonly shipyard: ReadonlyArray<{ id: string; symbol: string; name: string; phase: string | null; expectedLaunchDate: string | null; milestones: PrelaunchMilestone[]; slot: string | null; stage: HullStage; launched: boolean }>;
  /** The UI's yard book (ui/yard.ts reads coins + hullPosition); absent until the deferred shipyard finishes building. */
  readonly yard: { coins: unknown[]; hullPosition(id: string): readonly [number, number, number] | null } | undefined;
  readonly pickables: readonly CivicPickable[];
  /** Loaded plot roots by plot id (e.g. the identity layer dresses crest_panel / flag_pole_top; readings hoists the storm signal on anchors.signal). */
  readonly plots: ReadonlyMap<string, { kind: string; root: THREE.Object3D; nodes: ReadonlyMap<string, THREE.Object3D>; anchors?: Record<string, unknown> }>;
}

/** Civic kind → the id the UI already uses for that place (ui/places.ts CIVIC_PANEL_ID). */
const PANEL_ID: Record<string, string> = { customs: "customs-house", stormstation: "storm-mast", shipyard: "slipway" };
const TOP: Record<string, number> = { mint: 33, burn: 22, shipyard: 22, customs: 30, registry: 22, chartroom: 12, stormstation: 10, harbourmaster: 30, keeperslog: 10 };
const YARD_WORKERS = 30;
/** P2-B the inhabited outer quays: up to QUAY_PER_PORT figures on each of the seven outer-port plazas (same draw). */
const OUTER_PORTS = 7;
/** The Customs dial's size (m: inside the ~1.9 m drum face), the frieze pages' size and their centres (plot frame). */
const CUSTOMS_DIAL_M = 1.7;
const CUSTOMS_PAGE_M: readonly [number, number] = [8.4, 1.0];
const CUSTOMS_PAGE_X = 15.8;
const CUSTOMS_PODIUM_FACE_Z = 13;
/** A stele's two-to-four-letter cut: "hyperliquid-l1" → "HYPE", "bsc" → "BSC". */
export const steleLabel = (slug: string): string => (slug.split("-")[0] ?? slug).slice(0, 4).toUpperCase();
const MOVING_NO_SHADOW = /^(press_\d+|wheel|crane_\d+_wheel)$/;
/** Compact build-time projection; the full narrative book still installs lazily with DetailPanels. */
const PRELAUNCH_COINS = prelaunchBook.coins as unknown as PrelaunchCoin[];

/** Presses, the waterwheel and crane treadwheels (and anything under them) cast no shadow; crane gantries still do. */
export function clearMovingCivicShadows(plots: ReadonlyArray<{ nodes: ReadonlyMap<string, THREE.Object3D> }>): void {
  for (const p of plots) {
    p.nodes.forEach((o, name) => {
      if (MOVING_NO_SHADOW.test(name)) o.traverse((child) => { child.castShadow = false; });
    });
  }
}

/**
 * Decision #5 / D4-02: whether a mesh really reaches the shadow map. The v3 press (split Pass A / Pass B) hides every
 * non-wbMrt overlay while three renders the shadow map in Pass A, so only castShadow MRT writers cast there; v1/v2 and
 * Low draw the whole scene in one pass. SunRig caster registrations are kept for actual casters only: a registered
 * overlay would keep the still map re-rendering for a shadow that is never drawn.
 */
export function castsInPassA(mesh: THREE.Mesh, mats: Pick<HarbourMaterials, "woodblockMrt">): boolean {
  if (!mesh.castShadow) return false;
  if (!mats.woodblockMrt) return true;
  const m = mesh.material;
  return Array.isArray(m) ? m.length > 0 && m.every((x) => x.userData?.wbMrt === true) : m?.userData?.wbMrt === true;
}

export class CivicSystem implements WorldSystem {
  readonly name = "civic";
  readonly group = new THREE.Group();
  private readonly q = new URLSearchParams(location.search);
  private readonly dev = import.meta.env.DEV;
  private fx: FxTextures | null = null;
  private plots: LoadedPlot[] = [];
  private mint: MintWorks | null = null;
  private burn: BurnFurnace | null = null;
  private yard: Shipyard | null = null;
  /** Yard build waits for the decorations frontier so hulls/logos never compete with the first-frame fleet. */
  private yardPending: { yp: LoadedPlot; stageSpec: CivicManifest["kinds"][string]; layout: HarbourLayout; mats: HarbourMaterials } | null = null;
  private workers: Workers | null = null;
  /** E05: the workers cast near the camera and wear foot blobs beyond (world/shadow-casters.ts); only while they cast in Pass A */
  private unregisterWorkers: (() => void) | null = null;
  private mintSlots: WorkerSlot[] = [];
  private yardSlots: WorkerSlot[] = [];
  /** The Acropolis staffage (never the Stroll Garden): its slots and stations, checked against the ground once. */
  private staffSlots: WorkerSlot[] = [];
  private staffStations: Array<[number, number, number, number]> = [];
  private staffGrounded = false;
  /** P2-B the outer quays: their slots, the ports' stations, pier → chain, the berthed count per chain (null: no fleet) */
  private quaySlots: WorkerSlot[] = [];
  private quayPorts: QuayPort[] = [];
  private pierChain = new Map<string, string>();
  private readonly berthed = new Map<string, number>();
  private quayCounts: Map<string, number> | null = null;
  private quayWait = 0;
  private readonly slotOf = (i: number) => this.ctxSim?.slotOf(i) ?? null;
  private ctxSim: { slotOf(i: number): { where: string } | null } | null = null;
  /** P2-B the Acropolis instruments (bell, vane, glass) and the glass's subjects */
  private instruments: AcropolisInstruments | null = null;
  private scopeSubjectFn: (typeof import("./instruments"))["scopeSubject"] | null = null;
  private paintMod: typeof import("./paint") | null = null;
  private workersMod: typeof import("./workers") | null = null;
  private scopeAt: ScopeTargets = { shoals: null, pharos: null, slipway: null, cove: null, customs: null };
  private readonly instrIn: InstrumentInputs = { book: null, bookVersion: -1, wind: null, target: null };
  private readonly instrWind = { dx: 0, dz: 0, amp: 0 };
  private depeg = false;
  private depegModel: HarbourModel | null = null;
  /** P2-B the Customs House: the 24 h dial and the double-entry frieze's two pages */
  private dial: BoardSlot | null = null;
  private ledger: { mint: BoardSlot; burn: BoardSlot } | null = null;
  private flowKey = "";
  /** P2-B the Registry's office steles: the harbour offices' slugs, in plot order */
  private officeSlugs: string[] = [];
  private motion: MotionService | null = null;
  private flows: CivicFlows = civicFlows(null);
  private flowLevels: { mint: number; burn: number } = workLevels(this.flows);
  private model: HarbourModel | null = null;
  private readingsVersion = -1;
  private version = 0;
  private book: PrelaunchCoin[] = [];
  private pickables: CivicPickable[] = [];
  private signalKey = "";
  private boards: CivicBoards | null = null;
  private weather: BoardSlot | null = null;
  private grades: BoardSlot | null = null;
  private gradeKey = "";
  private gradeModel: HarbourModel | null = null;
  private movers: { up: BoardSlot; down: BoardSlot; hoist: { up: THREE.Vector3; down: THREE.Vector3 }; size: [number, number] } | null = null;
  private moversData: unknown = null;
  private moversKey = "";
  private crests: { img: HTMLImageElement; chains: Record<string, { flag: [number, number, number, number] }> } | null = null;
  private flagWind: [number, number] = [0, 0];
  private registryFlag: { hoist: THREE.Vector3; size: [number, number] } | null = null;
  private burnLee: [number, number] | null = null;
  private wbMats: WoodblockMaterials | null = null;
  private lightIds: number[] = [];
  private readonly plotMap = new Map<string, { kind: string; root: THREE.Object3D; nodes: ReadonlyMap<string, THREE.Object3D>; anchors?: Record<string, unknown> }>();
  private disposed = false;
  private readonly lifetime = new AbortController();

  async init(ctx: EngineContext): Promise<void> {
    this.group.name = "civic";
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the service getters read live state
    const sys = this;
    const svc: CivicService = {
      get version() { return sys.version; },
      get mint() { return sys.flows.mint; },
      get burn() { return sys.flows.burn; },
      get net24hUsd() { return sys.flows.net24hUsd; },
      get scope() { return sys.flows.scope; },
      get dominance() { return sys.flows.dominance; },
      get banked() { return sys.flows.banked; },
      get mintRate() { return sys.flows.mint.activity; },
      get burnRate() { return sys.flows.burn.activity; },
      get levels() { return sys.flowLevels; },
      get shipyard() { return sys.shipyardRows(); },
      get yard() { return sys.yardBook(); },
      get pickables() { return sys.pickables; },
      get plots() { return sys.plotMap; },
    };
    ctx.services.set("civic", svc);
    const layout = ctx.services.get("layout");
    const plots = ((layout as { civic?: CivicPlot[] } | undefined)?.civic ?? []).filter((p) => p && typeof p.kind === "string" && Array.isArray(p.position));
    // `?civic=0` leaves the quarter empty (A/B captures)
    if (!layout || !plots.length || this.q.get("civic") === "0") return;
    this.motion = ensureMotionService(ctx);
    const fx = await acquireFxTextures(ctx);
    if (this.disposed || ctx.signal?.aborted) { fx.release(); return; }
    this.fx = fx;
    const mats = getHarbourMaterials(ctx);

    let manifest: CivicManifest;
    try {
      manifest = await ctx.assets.json<CivicManifest>(CIVIC_BASE + "manifest.json");
    } catch (e) {
      if (!this.disposed && !ctx.signal?.aborted && !isAbort(e)) console.warn("[harbour] civic manifest unavailable", e);
      return;
    }
    if (this.disposed || ctx.signal?.aborted || !manifest?.kinds) return;

    const signal = ctx.signal ? AbortSignal.any([ctx.signal, this.lifetime.signal]) : this.lifetime.signal;
    const load = (url: string) => ctx.assets.gltf(url);
    const loaded = await Promise.all(plots.map(async (plot) => {
      const spec = manifest.kinds[plot.kind];
      if (!spec?.file || !Array.isArray(spec.nodes)) return null;
      try { return await loadPlot(load, mats, plot, spec, signal); } catch (e) {
        if (!this.disposed && !ctx.signal?.aborted && !isAbort(e)) console.warn(`[harbour] civic ${plot.kind} failed`, e);
        return null;
      }
    }));
    if (signal.aborted) return;
    this.plots = loaded.filter((p): p is LoadedPlot => p != null);
    for (const p of this.plots) {
      // Register only after the whole batch joins, so cancellation leaves no detached depth proxies.
      p.root.traverse((o) => { if (isStatic(o)) mats.staticDepth.add(o as THREE.Mesh); });
      this.group.add(p.root);
      this.plotMap.set(p.plot.id, { kind: p.plot.kind, root: p.root, nodes: p.nodes, anchors: p.spec.anchors ?? {} });
    }
    const noise = this.fx.noise;
    const lights = getLightsStore(ctx);

    // (the harbour offices' crest_panel / awning / flag_pole_top are left in place for the identity layer to dress)

    // lamps (one light per lamp glass) + a few window pools per building, before the merge takes the meshes
    for (const p of this.plots) {
      p.root.updateMatrixWorld(true);
      let wins = 0;
      p.root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const name = (m.material as THREE.Material).name;
        if (name === "hb_emissive" && /_lamps$/.test(m.name)) for (const c of pieceCentres(m)) this.lightIds.push(lights.add("lamp", c));
        if (name === "hb_window" && wins < 3) {
          const cs = pieceCentres(m);
          for (let i = 0; i < cs.length && wins < 3; i += Math.max(1, Math.floor(cs.length / 3))) { this.lightIds.push(lights.add("window", cs[i])); wins++; }
        }
      });
    }

    const byKind = (k: string) => this.plots.find((p) => p.plot.kind === k) ?? null;
    const wbFire = woodblockCivicFireActive();
    const mp = byKind("mint");
    if (mp) {
      this.mint = new MintWorks(mp, noise);
      this.group.add(this.mint.group);
      for (const f of this.mint.furnaces) this.lightIds.push(lights.add("lamp", f, wbFire ? MINT_GLOW_WB : "#FF7A2E", wbFire ? 5.5 : 7));
      // the press hall's working lamps: the arcade reads lit and busy at night
      for (const g of this.mint.pressLamps) this.lightIds.push(lights.add("lamp", g, "#FFB15A", 6));
    }
    const bp = byKind("burn");
    if (bp) {
      this.burn = new BurnFurnace(bp, noise);
      this.group.add(this.burn.group);
      this.lightIds.push(lights.add("lamp", this.burn.bowl.clone().setY(this.burn.bowl.y + 2), wbFire ? BURN_GLOW_WB : "#FF6A22", wbFire ? 10 : 12));
    }
    // Keep the Burn's plume drifting seaward over open water (off the Customs House stairs, Acropolis terrace & Pharos)
    const pharos = (layout as { pharos?: { position?: number[] } }).pharos?.position;
    if (this.burn && pharos) {
      const yaw = THREE.MathUtils.degToRad((layout.camera.presets as Record<string, { yawDeg?: number }>).heart?.yawDeg ?? 45);
      this.burnLee = plumeLee([this.burn.bowl.x, this.burn.bowl.z], [pharos[0], pharos[2]], yaw);
    }

    // small moving parts cast no shadow (a draw each in the shadow pass for a few pixels); the gantries do. E05: that
    // includes the yard cranes' treadwheels, whose turning kept the still shadow map re-rendering (world/shadow-casters.ts)
    clearMovingCivicShadows(this.plots);

    // one draw per material for every still part of every building
    const wbMats = archipelagoHandoff(ctx)?.materials ?? null;
    this.wbMats = wbMats;
    for (const m of mergeStatic(this.plots.map((p) => p.root))) {
      if (wbMats) wbMats.apply(m, { legacyColors: true });
      this.group.add(m);
    }
    if (wbMats) {
      // Also skin remaining moving architectural parts (presses, waterwheel, cranes) onto woodblock programs
      for (const p of this.plots) {
        p.nodes.forEach((o, name) => {
          if (/^(press_\d+|wheel|crane_\d+|crane_\d+_wheel)$/.test(name)) wbMats.apply(o, { legacyColors: true });
        });
      }
    }
    // wbMats.apply re-enables castShadow on every mesh it skins; re-clear the moving parts (D4-06).
    clearMovingCivicShadows(this.plots);
    ctx.scene.add(this.group);

    // the dormant Acropolis's instruments, board painters & workers: lazy-chunked outside harbour-app
    const [instrMod, paintMod, workersMod] = await Promise.all([import("./instruments"), import("./paint"), import("./workers")]);
    if (this.disposed || ctx.signal?.aborted) return;
    this.scopeSubjectFn = instrMod.scopeSubject;
    this.paintMod = paintMod;
    this.workersMod = workersMod;

    const totalWorkers = MINT_WORKERS + YARD_WORKERS + workersMod.STAFFAGE + OUTER_PORTS * workersMod.QUAY_PER_PORT;
    this.workers = new workersMod.Workers(mats, totalWorkers, 17);
    this.group.add(this.workers.mesh);
    // Decision #5: the workers are kit-chained MRT solids, so on the v3 press they now cast in Pass A; the figure
    // registration is kept only for an actual Pass-A caster (paired with dispose below)
    const sun = ctx.services.get("sun");
    this.unregisterWorkers = sun && castsInPassA(this.workers.mesh, mats) ? sun.casters.figures(this.workers.mesh, 1.75) : null;
    this.mintSlots = this.workers.slots.slice(0, MINT_WORKERS);
    this.yardSlots = this.workers.slots.slice(MINT_WORKERS, MINT_WORKERS + YARD_WORKERS);
    this.staffSlots = this.workers.slots.slice(MINT_WORKERS + YARD_WORKERS, MINT_WORKERS + YARD_WORKERS + workersMod.STAFFAGE);
    this.staffStations = workersMod.staffageStations(plots, manifest.kinds);
    this.quaySlots = this.workers.slots.slice(MINT_WORKERS + YARD_WORKERS + workersMod.STAFFAGE);
    this.quayPorts = workersMod.outerQuayStations((layout.archipelago?.portMonuments ?? []).slice(0, OUTER_PORTS));
    this.pierChain = new Map((layout.piers ?? []).map((p) => [p.id, p.chain]));
    this.officeSlugs = plots.filter((p) => p.kind.startsWith("harbour-office:")).map((p) => p.kind.slice("harbour-office:".length));

    this.instruments = new instrMod.AcropolisInstruments(instrMod.instrumentSites(byKind));
    this.group.add(this.instruments.mesh);
    const customs = byKind("customs");
    this.scopeAt = instrMod.scopeTargets(layout, shoalsDisc(layout), customs ? customs.plot.position : null);

    // the painted boards and flags (one atlas, one draw)
    this.boards = new CivicBoards(2048, ctx.renderer, ctx.services.get("preparation"), ctx.signal);
    this.group.add(this.boards.mesh);
    this.placeBoards(byKind, ctx);
    await this.boards.stage();
    if (this.disposed || ctx.signal?.aborted) return;

    const yp = byKind("shipyard"), stageSpec = manifest.kinds["hull-stages"];
    if (yp && stageSpec) {
      this.yardPending = { yp, stageSpec, layout, mats };
      // A real AssetStore opens the decorations frontier after the first fleet frame. Standalone/unit contexts
      // without that gate (undefined) build immediately, as before.
      if (ctx.assets?.decorationsReady !== false) this.startYard(ctx);
    }
    this.buildPickables();
    this.version++;
  }

  private startYard(ctx: EngineContext): void {
    const pending = this.yardPending;
    if (!pending || this.disposed) return;
    this.yardPending = null;
    void this.buildYard(pending.yp, pending.stageSpec, pending.layout, pending.mats, ctx.assets);
  }

  private async buildYard(yp: LoadedPlot, stageSpec: CivicManifest["kinds"][string], layout: HarbourLayout,
    mats: HarbourMaterials, assets: EngineContext["assets"]): Promise<void> {
    try {
      this.book = PRELAUNCH_COINS;
      const lp = (layout.zones as { slipway?: { launchPath?: number[][] } }).slipway?.launchPath?.[0];
      if (!this.boards) return;
      const { Shipyard } = await import("./shipyard");
      if (this.disposed || assets.signal?.aborted) return;
      const yard = await Shipyard.build(yp, mats, this.boards, this.book, stageSpec, assets, lp ? [lp[0], lp[1]] : null, this.lifetime.signal);
      if (this.disposed || assets.signal?.aborted) { yard.dispose(); return; }
      try { this.wbMats?.apply(yard.group, { legacyColors: true, preserveCastShadow: true }); }
      catch (error) { yard.dispose(); throw error; }
      this.yard = yard;
      this.group.add(yard.group);
      if (this.model) yard.setLaunched(launchedIds(this.book, this.model.boats));
      this.buildPickables();
      this.version++;
    } catch (e) {
      if (!this.disposed && !assets.signal?.aborted && !isAbort(e)) console.warn("[harbour] shipyard failed", e);
    }
  }

  private shipRows: CivicService["shipyard"] = [];
  private shipRowsFor = -1;
  private shipyardRows(): CivicService["shipyard"] {
    if (this.shipRowsFor === this.version) return this.shipRows;
    this.shipRowsFor = this.version;
    return this.shipRows = (this.yard?.hulls ?? []).map((h) => ({
      id: h.coin.id, symbol: h.coin.symbol, name: h.coin.name, phase: h.coin.launchPhase, expectedLaunchDate: h.coin.expectedLaunchDate,
      milestones: [], slot: h.slot ? `${h.slot.kind} ${h.slot.index + 1}` : null, stage: h.stage, launched: h.launched,
    }));
  }

  private yardRows: unknown[] = [];
  private yardRowsFor = -1;
  private yardBook(): CivicService["yard"] {
    if (!this.yard) return undefined;
    if (this.yardRowsFor !== this.version) {
      this.yardRowsFor = this.version;
      this.yardRows = this.yard.hulls.filter((h) => !h.launched).map((h) => ({ ...h.coin, milestones: [], phase: h.coin.launchPhase, stage: h.stage, slot: h.slot ? `${h.slot.kind} ${h.slot.index + 1}` : null }));
    }
    const hulls = this.yard.hulls;
    return { coins: this.yardRows, hullPosition: (id: string) => hulls.find((h) => h.coin.id === id && !h.launched)?.position ?? null };
  }

  private buildPickables(): void {
    const out: CivicPickable[] = [];
    for (const p of this.plots) {
      const kind = p.plot.kind;
      if (kind.startsWith("harbour-office:")) continue; // the harbour picks those (their piers / hamlets)
      const top = TOP[kind] ?? 14;
      const c = toWorld(p.root, [0, top * 0.45, 0]);
      out.push({ kind: "landmark", id: PANEL_ID[kind] ?? kind, position: [c.x, c.y, c.z], radius: Math.max(p.plot.footprint[0], p.plot.footprint[1]) * 0.42 });
    }
    for (const h of this.yard?.hulls ?? []) {
      if (h.position && !h.launched) out.push({ kind: "landmark", id: "slipway", coinId: h.coin.id, position: h.position, radius: h.radius });
    }
    this.pickables = out;
  }

  update(frame: FrameState, ctx: EngineContext): void {
    if (this.yardPending && ctx.assets?.decorationsReady !== false) this.startYard(ctx);
    const dt = frame.delta;
    const moving = !(this.motion?.reduced ?? false);
    const u = ctx.uniforms;

    // flows: the model's 24 closed hours + the readings' stale flag (which carries ?stale=mintBurn)
    const model = ctx.services.get("model");
    const readings = ctx.services.get("readings");
    if ((model && model !== this.model) || (readings && readings.version !== this.readingsVersion)) {
      const fresh = model !== this.model;
      this.model = model ?? this.model;
      this.readingsVersion = readings?.version ?? -1;
      const f = this.model?.readings.flows;
      let c = civicFlows(f ? { ...f, available: f.available && this.model?.truth.mintBurn.state === "current", stale: f.stale || (readings?.flows.stale ?? false) } : null);
      if (this.dev) c = applyFlowOverrides(c, this.q);
      this.flows = c;
      this.flowLevels = workLevels(c);
      if (fresh && this.yard && this.model) {
        this.yard.setLaunched(launchedIds(this.book, this.model.boats));
        this.buildPickables();
      }
      this.version++;
    }
    if (!this.plots.length) return;

    const life = ctx.services.get("life");
    const windTo = life?.windTo ?? [0.84, -0.54], wind = life?.wind ?? 0.35;
    const levels = this.flowLevels;
    const banked = this.flows.banked;
    const resY = u.uResolution?.value?.y ?? 0;
    const vh = resY > 1 && Number.isFinite(resY) ? resY : ctx.renderer.domElement.height;
    this.mint?.update(dt, levels.mint, banked, moving, windTo, wind, u);
    this.burn?.update(dt, levels.burn, this.flows.dominance, banked, moving, windTo, wind, u, ctx.camera, vh, this.burnLee);
    this.yard?.update(dt, moving, u.uNight.value, { to: windTo, k: wind }, ctx.camera, vh);

    // the storm-signal station's weather board: the DEWS band its mast is flying (no reading: none)
    const level = readings?.cones ?? null;
    if (`${level}` !== this.signalKey && this.boards && this.weather) {
      this.signalKey = `${level}`;
      this.boards.paint(this.weather, (c, s) => this.paintMod?.paintWeatherBoard(c, s, level));
    }
    this.paintGrades();
    this.paintMovers(ctx, windTo);
    this.paintFlows();
    this.boards?.update(dt, moving, u.uNight.value, wind);
    this.updateInstruments(dt, moving, ctx, windTo, wind);

    if (this.workers) {
      const tier = ctx.services.get("quality")?.tier ?? "high";
      const mintSlots = this.mintSlots, yardSlots = this.yardSlots;
      if (this.mint) this.mint.workers(mintSlots, dt, moving); else mintSlots.forEach((s) => { s.visible = false; });
      if (this.yard) this.yard.workers(yardSlots); else yardSlots.forEach((s) => { s.visible = false; });
      if (tier === "low") for (const crew of [mintSlots, yardSlots]) crew.forEach((s, i) => { if (i % 2) s.visible = false; });
      // a quiet yard at night: half the gang has gone home
      if (u.uNight.value > 0.5) yardSlots.forEach((s, i) => { if (i % 2) s.visible = false; });
      const ground = this.staffGrounded ? null : ctx.services.get("ground");
      if (ground) {
        this.staffGrounded = true;
        // a station whose ground reads > 1.5 m off its entrance (a terrace edge, a stair) is dropped: never afloat or buried
        this.staffStations = this.staffStations.filter((p) => Math.abs(ground.heightAt(p[0], p[2]) - p[1]) <= 1.5);
      }
      const wm = this.workersMod;
      if (wm) {
        wm.fillStaffage(this.staffSlots, this.staffStations, wm.STAFFAGE_CAP[tier]);
        // the outer quays: their berthed boats' crews, re-counted each second (none without a current fleet)
        if ((this.quayWait -= dt) <= 0) {
          this.quayWait = 1;
          const sim = ctx.services.get("sim");
          this.ctxSim = sim ?? null;
          const fleet = !!this.model?.hasFleet && this.model.truth.stablecoins.state === "current";
          this.quayCounts = fleet && sim ? wm.berthedByChain(sim.pose, this.slotOf, this.pierChain, this.berthed) : null;
        }
        wm.fillQuays(this.quaySlots, this.quayPorts, this.quayCounts, wm.QUAY_CAP[tier]);
      }
      const wg = u.uWindowGlow?.value ?? 0;
      this.workers.update(dt, moving, THREE.MathUtils.smoothstep(wg, 0.18, 0.5));
    }
  }

  /** Board / flag anchors of a civic kind (manifest anchors, plot frame) → world placements; first paint. */
  private placeBoards(byKind: (k: string) => LoadedPlot | null, ctx: EngineContext): void {
    const boards = this.boards;
    if (!boards) return;
    type Wall = { centre: [number, number, number]; normal: [number, number, number]; size: [number, number] };
    type Hoist = { hoist: [number, number, number]; size: [number, number] };
    const vector = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
    const anchor = <T>(p: LoadedPlot, name: string): T | null => {
      const value = p.spec.anchors?.[name];
      if (value == null) return null;
      let valid: boolean;
      if (name === "clock") valid = vector(value, 3);
      else if (name === "podium_y") valid = typeof value === "number" && Number.isFinite(value) && value > 0;
      else {
        const a = value as Wall | Hoist;
        const flag = name === "register_flag" || name.startsWith("mover_");
        valid = vector(a.size, 2) && a.size.every((v) => v > 0) && (flag
          ? vector((a as Hoist).hoist, 3)
          : vector((a as Wall).centre, 3) && vector((a as Wall).normal, 3));
      }
      if (valid) return value as T;
      console.warn(`[harbour] invalid ${p.plot.kind} board anchor: ${name}`);
      return null;
    };
    const wall = (p: LoadedPlot, a: Wall, key: string, px: number, fn: (c: CanvasRenderingContext2D, s: BoardSlot) => void) => {
      const slot = boards.alloc(px, Math.round(px * a.size[1] / a.size[0]));
      if (!slot) return null;
      const n = new THREE.Vector3(...a.normal).transformDirection(p.root.matrixWorld);
      // a hair proud of the wall, so the paint never fights the stone
      boards.place(key, slot, wallPlace(toWorld(p.root, a.centre).addScaledVector(n, 0.06), n, a.size[0], a.size[1]));
      boards.paint(slot, fn);
      return slot;
    };
    const pm = this.paintMod!;
    const reg = byKind("registry");
    if (reg) {
      const fr = anchor<Wall>(reg, "frieze"), gb = anchor<Wall>(reg, "grade_board"), fl = anchor<Hoist>(reg, "register_flag");
      if (fr) wall(reg, fr, "registry:frieze", 1024, pm.paintFrieze);
      if (gb) this.grades = wall(reg, gb, "registry:grades", 1024, (c, s) => pm.paintGradeBoard(c, s, null));
      const slot = fl ? boards.alloc(256, Math.round(256 * fl.size[1] / fl.size[0])) : null;
      if (fl && slot) {
        boards.paint(slot, pm.paintRegisterFlag);
        this.registryFlag = { hoist: toWorld(reg.root, fl.hoist), size: fl.size };
        boards.place("registry:flag", slot, flagPlace(this.registryFlag.hoist, [1, 0], ...fl.size));
      }
    }
    // the Customs House: the 24 h Mint / Burn dial on the Tower of Winds' drum (the clock anchor) and the double-entry
    // frieze on the podium faces either side of the stair (Mint's page left, Burn's right); both unprinted until read
    const cu = byKind("customs");
    const clock = cu ? anchor<number[]>(cu, "clock") : null;
    if (cu && Array.isArray(clock) && clock.length >= 3) {
      this.dial = wall(cu, { centre: [clock[0], clock[1], clock[2]], normal: [0, 0, 1], size: [CUSTOMS_DIAL_M, CUSTOMS_DIAL_M] }, "customs:dial", 256, (c, s) => pm.paintFlowDial(c, s, null));
    }
    const podium = cu ? anchor<number>(cu, "podium_y") : null;
    if (cu && typeof podium === "number") {
      const page = (x: number, key: string, side: "mint" | "burn") =>
        wall(cu, { centre: [x, podium * 0.5, CUSTOMS_PODIUM_FACE_Z], normal: [0, 0, 1], size: [CUSTOMS_PAGE_M[0], Math.min(CUSTOMS_PAGE_M[1], podium * 0.7)] }, key, 1024, (c, s) => pm.paintLedgerPage(c, s, side, null));
      const mint = page(-CUSTOMS_PAGE_X, "customs:ledger-mint", "mint"), burn = page(CUSTOMS_PAGE_X, "customs:ledger-burn", "burn");
      if (mint && burn) this.ledger = { mint, burn };
    }
    const st = byKind("stormstation");
    const wb = st ? anchor<Wall>(st, "weather_board") : null;
    if (st && wb) this.weather = wall(st, wb, "storm:weather", 512, (c, s) => pm.paintWeatherBoard(c, s, null));
    const hm = byKind("harbourmaster");
    const mu = hm ? anchor<Hoist>(hm, "mover_up") : null, md = hm ? anchor<Hoist>(hm, "mover_down") : null;
    if (hm && mu && md) {
      const h = Math.round(256 * mu.size[1] / mu.size[0]);
      const up = boards.alloc(256, h), down = boards.alloc(256, h);
      if (up && down) this.movers = { up, down, hoist: { up: toWorld(hm.root, mu.hoist), down: toWorld(hm.root, md.hoist) }, size: mu.size };
      // the crest atlas (the identity layer's heraldry): the flags are copied out of it
      void Promise.all([
        ctx.assets.json<{ chains: Record<string, { flag: [number, number, number, number] }> }>("/harbour/crests.json").catch(() => null),
        // the identity layer's texture of the same atlas: one request, one decode
        ctx.assets.texture("/harbour/crests.webp", true).then((t) => t.image as HTMLImageElement, () => null),
      ]).then(([atlas, img]) => {
        if (this.disposed || !img || !atlas?.chains) return;
        this.crests = { img, chains: atlas.chains };
        this.moversKey = "";
      });
    }
  }

  /** The grade board's counts follow the model (the same tally as the Registry panel). */
  private paintGrades(): void {
    if (!this.boards || !this.grades || !this.model || this.model === this.gradeModel) return;
    this.gradeModel = this.model;
    const tally = this.model.hasFleet && this.model.truth.stablecoins.state === "current" && this.model.truth.safetyGrades.state === "current" ? gradeTally(this.model.boats) : null;
    const seal = tally ? supplyWeightedGrade(this.model.boats) : null;
    const og = tally ? officeGrades(this.model.boats, this.officeSlugs) : null;
    const steles: StelePrint[] = this.officeSlugs.map((slug) => ({ slug, label: steleLabel(slug), grade: og?.get(slug)?.grade ?? null }));
    const key = `${this.model.truth.stablecoins.state}:${this.model.truth.safetyGrades.state}:${tally ? [...tally].join(",") : "none"}:${seal?.grade ?? "-"}:${steles.map((x) => x.grade ?? "-").join("")}`;
    if (key === this.gradeKey) return;
    this.gradeKey = key;
    this.boards.paint(this.grades, (c, s) => this.paintMod?.paintGradeBoard(c, s, tally, seal, steles));
  }

  /** The movers hoist (and the register flag) fly downwind; the flags follow /api/chains' 24 h change. */
  private paintMovers(ctx: EngineContext, windTo: readonly [number, number]): void {
    const boards = this.boards;
    if (!boards) return;
    const turned = Math.abs(windTo[0] - this.flagWind[0]) + Math.abs(windTo[1] - this.flagWind[1]) > 0.15;
    if (turned) this.flagWind = [windTo[0], windTo[1]];
    const rf = this.registryFlag;
    if (rf && turned) boards.move("registry:flag", flagPlace(rf.hoist, this.flagWind, rf.size[0], rf.size[1]));
    const mv = this.movers;
    if (!mv || !this.crests) return;
    const payloads = ctx.services.get("model-payloads") ?? ctx.services.get("feed")?.payloads;
    const current = this.model?.truth.chains.state === "current";
    const rows = current ? payloads?.chains?.data?.chains : undefined;
    if (rows !== this.moversData || !this.moversKey.startsWith(`${this.model?.truth.chains.state}:`)) {
      this.moversData = rows;
      const m = topMovers(Array.isArray(rows) ? rows as ChainMove[] : [], Object.keys(this.crests.chains));
      const key = `${this.model?.truth.chains.state}:${m.up?.slug ?? "-"}:${m.down?.slug ?? "-"}`;
      if (key !== this.moversKey) {
        this.moversKey = key;
        const { img, chains } = this.crests;
        if (m.up) boards.paint(mv.up, (c, s) => this.paintMod?.paintCrestFlag(c, s, img, chains[m.up!.slug].flag, "#2F8A45"));
        if (m.down) boards.paint(mv.down, (c, s) => this.paintMod?.paintCrestFlag(c, s, img, chains[m.down!.slug].flag, "#7E5A4C"));
        boards.place("harbourmaster:up", mv.up, flagPlace(mv.hoist.up, this.flagWind, mv.size[0], mv.size[1]), !!m.up);
        boards.place("harbourmaster:down", mv.down, flagPlace(mv.hoist.down, this.flagWind, mv.size[0], mv.size[1]), !!m.down);
        return;
      }
    }
    if (turned) {
      boards.move("harbourmaster:up", flagPlace(mv.hoist.up, this.flagWind, mv.size[0], mv.size[1]));
      boards.move("harbourmaster:down", flagPlace(mv.hoist.down, this.flagWind, mv.size[0], mv.size[1]));
    }
  }

  /** The Customs dial and frieze follow the flows (banked / not fully valued: neutral and unentered). */
  private paintFlows(): void {
    if (!this.boards || (!this.dial && !this.ledger)) return;
    const hourly = this.model?.readings.flows.hourly ?? [];
    const override = this.dev && (this.q.has("mint") || this.q.has("burn"));
    const led = flowLedger(this.flows, override || flowValued(hourly));
    const key = led ? `${led.mint.gross.toPrecision(3)}:${led.burn.gross.toPrecision(3)}:${led.mint.net?.toPrecision(3) ?? "-"}` : "banked";
    if (key === this.flowKey) return;
    this.flowKey = key;
    if (this.dial) this.boards.paint(this.dial, (c, s) => this.paintMod?.paintFlowDial(c, s, led?.mintShare ?? null));
    if (this.ledger) {
      this.boards.paint(this.ledger.mint, (c, s) => this.paintMod?.paintLedgerPage(c, s, "mint", led?.mint ?? null));
      this.boards.paint(this.ledger.burn, (c, s) => this.paintMod?.paintLedgerPage(c, s, "burn", led?.burn ?? null));
    }
  }

  /** The bell, the vane and the glass: the Day Book, the live wind and the highest-attention subject. */
  private updateInstruments(dt: number, moving: boolean, ctx: EngineContext, windTo: readonly [number, number], wind: number): void {
    const inst = this.instruments;
    if (!inst) return;
    const model = this.model;
    if (model !== this.depegModel) {
      this.depegModel = model;
      this.depeg = !!model && model.truth.stablecoins.state === "current" && model.truth.pegSummary.state === "current" && model.boats.some((b) => b.activeDepeg);
    }
    const ev = ctx.services.get("events"), gust = ctx.services.get("gust");
    const subject = this.scopeSubjectFn ? this.scopeSubjectFn({ current: ev?.current?.event.kind ?? null, depeg: this.depeg, psiLit: ctx.services.get("readings")?.psi?.lit === true }) : "pharos";
    const w = this.instrWind;
    if (gust) { w.dx = gust.dirX; w.dz = gust.dirZ; w.amp = gust.amp; } else { w.dx = windTo[0]; w.dz = windTo[1]; w.amp = wind; }
    const input = this.instrIn;
    input.book = ev?.book ?? null;
    input.bookVersion = ev?.version ?? -1;
    input.wind = gust || ctx.services.get("life") ? w : null;
    input.target = subject ? this.scopeAt[subject] : null;
    inst.update(dt, moving, input);
  }

  dispose(ctx: EngineContext): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lifetime.abort();
    this.yardPending = null;
    this.wbMats = null;
    this.boards?.dispose();
    ctx.scene.remove(this.group);
    ctx.services.delete("civic");
    const lights = ctx.services.get("lights");
    for (const id of this.lightIds) lights?.remove(id);
    this.mint?.dispose(); this.burn?.dispose(); this.yard?.dispose(); this.workers?.dispose(); this.instruments?.dispose();
    this.unregisterWorkers?.(); this.unregisterWorkers = null;
    this.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      removeStaticDepth(o);
      if (o.name.startsWith("civic-merged")) o.geometry.dispose();
    });
    this.fx?.release();
  }
}
