/** A museum woodblock print plate ("Pull a Print") and its immutable reading receipt. */
import { resolveChainId } from "@shared/lib/chains";
import { canonicalSubjectUrl, pickToSubject } from "@shared/lib/selection-link";
import type { EndpointKey, EndpointTruth, HarbourModel, PsiReading } from "../model/types";
import { isCoreBoat } from "../model/types";
import { presentationCopy, type PresentationStatus } from "./presentation";
import { readingSentence, sourceTruth, READING_NAMES } from "./source-state";
import type { PickHit } from "./services";
import { truthCopy } from "./truth-copy";
import { money, titleCase } from "./format";
import { alertCoins } from "./watch";

/** The print's decorative light, named from the scene clock (never a reading). */
export type LightMood = "Dawn" | "Noon" | "Golden Dusk" | "Night";

export interface PostcardReceipt {
  readonly capturedAtMs: number;
  readonly clockHour: number;
  readonly modelBuiltAtMs: number | null;
  readonly fleetRevision: number;
  readonly sources: Readonly<Record<EndpointKey, Readonly<EndpointTruth & { sentence: string }>>>;
  readonly psi: Readonly<Pick<PsiReading, "score" | "band" | "qualified" | "inputDegradation">> | null;
  readonly presentation: Readonly<PresentationStatus>;
  readonly sourceUrl: string;
  /** Coins at DEWS Alert or worse; null unless the stress readings AND the register are current. */
  readonly activeAlerts: number | null;
  /** Coins on the Shoals (active depeg); null unless the peg readings AND the register are current. */
  readonly offPegCount: number | null;
  /** Live core stablecoin supply (USD); null unless the register is current and complete. */
  readonly trackedSupplyUsd: number | null;
  readonly lightMood: LightMood;
  /** What the print shows: the selected place or ship, or the altitude's own name. */
  readonly viewLabel: string;
}
export interface PostcardFrame { frame: HTMLCanvasElement; receipt: PostcardReceipt }

/** Dawn 05–09, Noon 09–16, Golden Dusk 16–19:30, Night otherwise (decorative scene light). */
export function lightMood(clockHour: number): LightMood {
  const h = Number.isFinite(clockHour) ? ((clockHour % 24) + 24) % 24 : 12;
  return h >= 5 && h < 9 ? "Dawn" : h >= 9 && h < 16 ? "Noon" : h >= 16 && h < 19.5 ? "Golden Dusk" : "Night";
}

const isCurrent = (model: HarbourModel, key: EndpointKey) => model.truth[key]?.state === "current";

/** The headline figures, each only while every feed it is joined from is current: never a stale or invented number. */
export function headlineFigures(model: HarbourModel | null): Pick<PostcardReceipt, "activeAlerts" | "offPegCount" | "trackedSupplyUsd"> {
  if (!model || !isCurrent(model, "stablecoins")) return { activeAlerts: null, offPegCount: null, trackedSupplyUsd: null };
  const live = model.boats.filter((b) => isCoreBoat(b) && b.state !== "wrecked");
  const ids = new Set(live.map((b) => b.id));
  const supply = model.supplyTotal;
  return {
    activeAlerts: isCurrent(model, "stress") ? alertCoins(live).length : null,
    offPegCount: isCurrent(model, "pegSummary") ? model.readings.shoals.filter((s) => ids.has(s.id)).length : null,
    trackedSupplyUsd: typeof supply === "number" && Number.isFinite(supply) ? supply : null,
  };
}

/** Called synchronously with the completed render: retain no mutable model or feed references. */
export function postcardReceipt(model: HarbourModel | null, clockHour: number, capturedAtMs: number,
  presentation: PresentationStatus, selected: PickHit | null, chart: boolean, viewLabel?: string | null,
  solarHour?: number): PostcardReceipt {
  const subject = selected ? pickToSubject(selected) : null;
  if (subject?.kind === "chain") subject.id = resolveChainId(subject.id) ?? subject.id;
  const psi = model?.readings.psi;
  const sources = Object.fromEntries((Object.keys(READING_NAMES) as EndpointKey[]).map((key) => [key,
    Object.freeze({ ...sourceTruth(model, key), sentence: readingSentence(model, key) }),
  ])) as PostcardReceipt["sources"];
  const moodHour = typeof solarHour === "number" && Number.isFinite(solarHour) ? solarHour : clockHour;
  return Object.freeze({ capturedAtMs, clockHour, modelBuiltAtMs: model?.builtAtMs ?? null,
    fleetRevision: presentation.revision, sources: Object.freeze(sources),
    psi: psi ? Object.freeze({ score: psi.score, band: psi.band, qualified: psi.qualified,
      ...(psi.inputDegradation ? { inputDegradation: Object.freeze({ ...psi.inputDegradation }) } : {}) }) : null,
    presentation: Object.freeze({ ...presentation }), sourceUrl: canonicalSubjectUrl(subject, !!subject && chart),
    ...headlineFigures(model), lightMood: lightMood(moodHour), viewLabel: viewLabel?.trim() || "The Harbour" });
}

const pad = (n: number) => String(n).padStart(2, "0");
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The live market line: a figure only where its feeds are current; otherwise the gap, in the truth copy's words. */
export function marketLine(receipt: PostcardReceipt): string {
  const gap = (...keys: EndpointKey[]) => keys.some((key) => receipt.sources[key]?.state === "stale") ? "stale" : "unavailable";
  const alerts = receipt.activeAlerts, offPeg = receipt.offPegCount, supply = receipt.trackedSupplyUsd;
  const parts = [
    alerts != null ? `${count(alerts, "active DEWS alert")}` : `DEWS alerts ${gap("stress", "stablecoins")}`,
    offPeg != null ? `${count(offPeg, "coin")} off peg` : `off-peg count ${gap("pegSummary", "stablecoins")}`,
    supply != null ? `${money(supply)} tracked supply` : `tracked supply ${gap("stablecoins")}`,
  ];
  return `Harbour readings: ${parts.join(" · ")}.`;
}

export function postcardCaption(receipt: PostcardReceipt) {
  const d = new Date(receipt.capturedAtMs);
  const mins = Math.floor((((receipt.clockHour % 24) + 24) % 24) * 60 + 1e-6);
  const psi = receipt.psi;
  const mood = receipt.lightMood ?? lightMood(receipt.clockHour);
  const moodLine = `Light: ${mood} (decorative, not a reading).`;
  const lines = [
    `Picture captured ${d.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC")}.`,
    `Decorative scene time: ${pad(Math.floor(mins / 60) % 24)}:${pad(mins % 60)} local.`,
    psi?.score != null && Number.isFinite(psi.score) && psi.band
      ? `Pharos Stability Index: ${Math.round(psi.score)}, ${titleCase(psi.band)}.` : "PSI: unavailable.",
    marketLine(receipt),
    moodLine,
    ...Object.values(receipt.sources).map((source) => source.sentence),
    truthCopy({ kind: "psi-qualification", ...psi?.inputDegradation }),
    presentationCopy(receipt.presentation),
    `Source: ${receipt.sourceUrl} — this link opens current readings.`,
  ].filter(Boolean);
  const title = `PharosVille — ${receipt.viewLabel ?? "The Harbour"}`;
  const file = `pharosville-${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}.png`;
  return { title, lines, text: [title, ...lines].join("\n"), mood, moodLine, night: mood === "Night",
    stale: Object.values(receipt.sources).some((source) => source.state !== "current"), file };
}

/** A soft, irregular paper edge: the deckle of hand-made washi (seeded, so every print is the same sheet). */
function deckle(ctx: CanvasRenderingContext2D, w: number, h: number, amp: number): void {
  let s = 7;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const step = Math.max(3, amp * 1.5);
  ctx.beginPath();
  ctx.moveTo(amp * rnd(), amp * rnd());
  for (let x = 0; x < w; x += step) ctx.lineTo(x, amp * rnd());
  for (let y = 0; y < h; y += step) ctx.lineTo(w - amp * rnd(), y);
  for (let x = w; x > 0; x -= step) ctx.lineTo(x, h - amp * rnd());
  for (let y = h; y > 0; y -= step) ctx.lineTo(amp * rnd(), y);
  ctx.closePath();
}

/**
 * The museum plate's inks: warm washi by day, indigo night paper after dark; Prussian ink hairlines; the Indigo Pharos
 * Press seal. None is alarm scarlet (Rule of One Scarlet). The serif is the overlay's own (EB Garamond).
 */
export const PRINT_INKS = {
  day: { paper: "#f4ecda", chain: "#d9ccb0", ink: "#1d2a36", note: "#4a5560", stale: "#7a5a2e", seal: "#1d3b5c", sealCut: "#f4ecda" },
  night: { paper: "#141c2a", chain: "#26324a", ink: "#e8e0cf", note: "#b9b2a3", stale: "#d8b878", seal: "#c8b88a", sealCut: "#141c2a" },
} as const;

function printSerif(): string {
  const s = getComputedStyle(document.querySelector(".hb-ui") ?? document.documentElement);
  return s.getPropertyValue("--serif").trim() || "Georgia, serif";
}

/** Museum print width: at least 2400 px from a 1× frame (never more than 2× its pixels), at most 3200 px (canvas OOM). */
export const PRINT_MIN_PX = 2400, PRINT_MAX_PX = 3200;
export function printScale(frameWidth: number): number {
  const w = Math.max(1, frameWidth);
  const target = Math.min(PRINT_MAX_PX, Math.max(w, Math.min(PRINT_MIN_PX, w * 2)));
  return target / w;
}

/** Wrap words, splitting a long canonical URL only when it cannot fit a line. */
function wrap(c: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (c.measureText(next).width <= width) { line = next; continue; }
    if (line) lines.push(line);
    line = "";
    for (const char of word) {
      if (line && c.measureText(line + char).width > width) { lines.push(line); line = ""; }
      line += char;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Kentō: the carver's registration marks — the kagi (corner) and the hikitsuke (straight bar) — outside the plate. */
function kento(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, gap: number, len: number): void {
  c.beginPath();
  // kagi kentō: an L at the plate's lower right
  c.moveTo(x + w + gap, y + h - len); c.lineTo(x + w + gap, y + h + gap); c.lineTo(x + w - len, y + h + gap);
  // hikitsuke kentō: a bar along the lower left
  c.moveTo(x + len * 0.2, y + h + gap); c.lineTo(x + len * 1.4, y + h + gap);
  c.stroke();
}

/** The Indigo Pharos Press seal: a square chop with a lighthouse monogram cut in reserve (paths only, no glyphs). */
function seal(c: CanvasRenderingContext2D, x: number, y: number, s: number, ink: string, cut: string): void {
  const r = s * 0.12;
  c.save();
  c.fillStyle = ink;
  c.beginPath();
  c.moveTo(x + r, y); c.lineTo(x + s - r, y); c.quadraticCurveTo(x + s, y, x + s, y + r);
  c.lineTo(x + s, y + s - r); c.quadraticCurveTo(x + s, y + s, x + s - r, y + s);
  c.lineTo(x + r, y + s); c.quadraticCurveTo(x, y + s, x, y + s - r);
  c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y);
  c.closePath();
  c.fill();
  c.strokeStyle = cut; c.lineWidth = Math.max(1, s * 0.035);
  c.strokeRect(x + s * 0.09, y + s * 0.09, s * 0.82, s * 0.82);
  // the tower (a tapering shaft), its gallery and lantern, the beam's two rays and the rock it stands on
  c.fillStyle = cut;
  const cx = x + s / 2;
  c.beginPath();
  c.moveTo(cx - s * 0.11, y + s * 0.78); c.lineTo(cx + s * 0.11, y + s * 0.78);
  c.lineTo(cx + s * 0.065, y + s * 0.40); c.lineTo(cx - s * 0.065, y + s * 0.40);
  c.closePath(); c.fill();
  c.fillRect(cx - s * 0.10, y + s * 0.36, s * 0.20, s * 0.04);
  c.fillRect(cx - s * 0.045, y + s * 0.26, s * 0.09, s * 0.09);
  c.beginPath(); c.moveTo(cx - s * 0.06, y + s * 0.26); c.lineTo(cx, y + s * 0.19); c.lineTo(cx + s * 0.06, y + s * 0.26); c.closePath(); c.fill();
  c.lineWidth = Math.max(1, s * 0.03);
  c.beginPath();
  c.moveTo(cx + s * 0.07, y + s * 0.30); c.lineTo(cx + s * 0.34, y + s * 0.22);
  c.moveTo(cx - s * 0.07, y + s * 0.30); c.lineTo(cx - s * 0.34, y + s * 0.22);
  c.moveTo(x + s * 0.18, y + s * 0.80); c.lineTo(x + s * 0.82, y + s * 0.80);
  c.stroke();
  c.restore();
}

/**
 * Pull the print: the captured frame scaled to museum resolution on a deckle-edged washi sheet with chain lines, a
 * double Prussian hairline and kentō marks, the colophon (every printed word is the selectable caption, nothing
 * more) and the Indigo Pharos Press seal. Fonts never cause a later reading to be sampled.
 */
export async function composePostcard(frame: HTMLCanvasElement, cap: ReturnType<typeof postcardCaption>): Promise<HTMLCanvasElement> {
  const scale = printScale(frame.width);
  const w = Math.round(frame.width * scale), h = Math.round(frame.height * scale);
  const m = Math.round(Math.max(48, w * 0.05));
  const k = Math.max(1, w / 1600);
  const titlePx = Math.round(Math.max(18, 30 * k)), freshPx = Math.round(Math.max(12, 16 * k));
  const ink = cap.night ? PRINT_INKS.night : PRINT_INKS.day;
  const serif = printSerif();
  try { await Promise.all([document.fonts?.load(`${titlePx}px ${serif}`), document.fonts?.load(`italic ${freshPx}px ${serif}`)]); } catch { /* the fallback serif will do */ }
  const out = document.createElement("canvas");
  const c = out.getContext("2d")!;
  const sealPx = Math.round(Math.max(40, 92 * k));
  const textW = Math.max(w * 0.5, w - 2 * (sealPx + m * 0.5));
  c.font = `italic ${freshPx}px ${serif}`;
  const lines = cap.lines.flatMap((line) => wrap(c, line, textW).map((text) => ({ text, mood: line === cap.moodLine })));
  c.font = `${titlePx}px ${serif}`;
  const titles = wrap(c, cap.title, textW);
  const off = Math.round(7 * k), lineHeight = Math.round(freshPx * 1.55), titleHeight = Math.round(titlePx * 1.25);
  const ty = m + h + off * 2 + Math.round(m * 0.6) + titlePx;
  const textTop = ty + (titles.length - 1) * titleHeight;
  out.width = w + m * 2;
  out.height = Math.max(textTop + lines.length * lineHeight, ty + sealPx) + m;
  // washi: a deckle edge on a transparent ground, then fine horizontal chain lines in the sheet
  deckle(c, out.width, out.height, Math.max(2, 3 * k));
  c.fillStyle = ink.paper;
  c.fill();
  c.save();
  c.globalAlpha = 0.35;
  c.strokeStyle = ink.chain; c.lineWidth = Math.max(1, k * 0.5);
  c.beginPath();
  const pitch = Math.max(4, Math.round(5 * k));
  for (let y = pitch; y < out.height; y += pitch) { c.moveTo(m * 0.25, y + 0.5); c.lineTo(out.width - m * 0.25, y + 0.5); }
  c.stroke();
  c.restore();
  // the plate: the frame scaled smoothly to print resolution
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = "high";
  c.drawImage(frame, m, m, w, h);
  // double Prussian hairline and the kentō
  c.strokeStyle = ink.ink;
  c.lineWidth = Math.max(1, k);
  c.strokeRect(m - off + 0.5, m - off + 0.5, w + off * 2 - 1, h + off * 2 - 1);
  c.lineWidth = Math.max(1, k * 0.6);
  c.strokeRect(m - off * 2 + 0.5, m - off * 2 + 0.5, w + off * 4 - 1, h + off * 4 - 1);
  c.lineWidth = Math.max(1, k * 0.8);
  kento(c, m, m, w, h, off * 4, Math.round(m * 0.45));
  // the colophon: the title, then the receipt (the mood framed as a small badge)
  const cx = out.width / 2;
  c.textAlign = "center"; c.textBaseline = "alphabetic";
  c.fillStyle = ink.ink;
  c.font = `${titlePx}px ${serif}`;
  titles.forEach((line, i) => c.fillText(line, cx, ty + i * titleHeight));
  c.font = `italic ${freshPx}px ${serif}`;
  lines.forEach(({ text, mood }, i) => {
    const y = textTop + (i + 1) * lineHeight;
    if (mood) {
      const bw = Math.min(textW, c.measureText(text).width + freshPx * 1.4);
      c.save(); c.strokeStyle = ink.note; c.lineWidth = Math.max(1, k * 0.6);
      c.strokeRect(cx - bw / 2, y - freshPx * 1.05, bw, freshPx * 1.45);
      c.restore();
    }
    c.fillStyle = cap.stale ? ink.stale : ink.note;
    c.fillText(text, cx, y);
  });
  seal(c, out.width - m - sealPx, out.height - m - sealPx, sealPx, ink.seal, ink.sealCut);
  return out;
}
