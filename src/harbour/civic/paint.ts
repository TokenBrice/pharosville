import type { BoardSlot } from "./boards";

/**
 * The civic quarter's sign-writing (2D canvas, into the board atlas): the Registry's frieze, house flag and grade
 * board, the storm station's weather board, and the Harbourmaster's movers flags. Painted sign-board style: serif
 * capitals, gilt on dark grounds, so it belongs to the crafted-miniature world rather than to the UI.
 */

const SERIF = "Georgia, 'Times New Roman', serif";

function fit(ctx: CanvasRenderingContext2D, text: string, weight: string, size: number, maxW: number, min = 10): number {
  let s = size;
  ctx.font = `${weight} ${s}px ${SERIF}`;
  while (s > min && ctx.measureText(text).width > maxW) { s -= 1; ctx.font = `${weight} ${s}px ${SERIF}`; }
  return s;
}

/** Letter-spaced capitals centred on cx. */
export function spaced(ctx: CanvasRenderingContext2D, text: string, cx: number, y: number, track: number): number {
  const chars = [...text];
  const widths = chars.map((c) => ctx.measureText(c).width);
  const total = widths.reduce((sum, width) => sum + width, 0) + track * Math.max(0, chars.length - 1);
  const align = ctx.textAlign;
  ctx.textAlign = "left";
  let x = cx - total / 2;
  for (let i = 0; i < chars.length; i++) { ctx.fillText(chars[i], x, y); x += widths[i] + track; }
  ctx.textAlign = align;
  return total;
}

/** The frieze over the portico: incised capitals on the marble entablature. */
export function paintFrieze(ctx: CanvasRenderingContext2D, s: BoardSlot): void {
  ctx.fillStyle = "#EDE6D8";
  ctx.fillRect(s.x, s.y, s.w, s.h);
  ctx.fillStyle = "#3A3128";
  ctx.textBaseline = "middle";
  fit(ctx, "REGISTER  OF  SHIPPING", "600", Math.round(s.h * 0.72), s.w * 0.8);
  spaced(ctx, "REGISTER OF SHIPPING", s.x + s.w / 2, s.y + s.h * 0.54, s.h * 0.28);
}

/** An anchor glyph (stock, shank, ring, arms and flukes) centred at (cx, cy), height h. */
function anchor(ctx: CanvasRenderingContext2D, cx: number, cy: number, h: number, col: string): void {
  const r = h * 0.42;
  ctx.save();
  ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineCap = "round"; ctx.lineWidth = h * 0.075;
  ctx.beginPath(); ctx.moveTo(cx, cy - h * 0.36); ctx.lineTo(cx, cy + h * 0.44); ctx.stroke();                 // shank
  ctx.beginPath(); ctx.moveTo(cx - h * 0.24, cy - h * 0.26); ctx.lineTo(cx + h * 0.24, cy - h * 0.26); ctx.stroke(); // stock
  ctx.lineWidth = h * 0.05;
  ctx.beginPath(); ctx.arc(cx, cy - h * 0.43, h * 0.07, 0, Math.PI * 2); ctx.stroke();                       // ring
  ctx.lineWidth = h * 0.075;
  ctx.beginPath(); ctx.arc(cx, cy + h * 0.44 - r, r, Math.PI * 0.18, Math.PI * 0.82); ctx.stroke();           // arms
  for (const sgn of [-1, 1]) {                                                                                 // flukes
    const a = Math.PI / 2 - sgn * Math.PI * 0.32, tx = cx + Math.cos(a) * r, ty = cy + h * 0.44 - r + Math.sin(a) * r;
    ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(tx + sgn * h * 0.1, ty - h * 0.16); ctx.lineTo(tx - sgn * h * 0.06, ty - h * 0.02); ctx.closePath(); ctx.fill();
  }
  ctx.restore();
}

/** The Registry's house flag: a deep-blue ensign, a gilt anchor over an open ledger. */
export function paintRegisterFlag(ctx: CanvasRenderingContext2D, s: BoardSlot): void {
  ctx.fillStyle = "#1D3767";
  ctx.fillRect(s.x, s.y, s.w, s.h);
  ctx.fillStyle = "#E1B649";
  ctx.fillRect(s.x, s.y + s.h * 0.08, s.w, s.h * 0.035);
  ctx.fillRect(s.x, s.y + s.h * 0.885, s.w, s.h * 0.035);
  const cx = s.x + s.w * 0.55, cy = s.y + s.h * 0.5, bw = s.h * 0.62;
  // the open ledger behind the anchor
  ctx.fillStyle = "#F2E8CF";
  ctx.beginPath();
  ctx.moveTo(cx, cy + s.h * 0.2); ctx.lineTo(cx - bw / 2, cy + s.h * 0.12); ctx.lineTo(cx - bw / 2, cy - s.h * 0.16); ctx.lineTo(cx, cy - s.h * 0.1);
  ctx.lineTo(cx + bw / 2, cy - s.h * 0.16); ctx.lineTo(cx + bw / 2, cy + s.h * 0.12); ctx.closePath(); ctx.fill();
  anchor(ctx, cx, cy, s.h * 0.62, "#E1B649");
}

export const GRADE_ORDER = ["A", "B", "C", "D", "F"] as const;
/**
 * The grade pigments: a deep-to-dim ramp that never reaches the One Scarlet (hue 350°–30° at saturation ≥ 0.55 is the
 * observed depeg / DEWS Danger's alone): D an umber, F a slate-violet, so a low grade reads grave, not alarmed.
 */
export const GRADE_COL: Readonly<Record<string, string>> = { A: "#2E7D4F", B: "#2F78A6", C: "#B08A2E", D: "#7A5C3A", F: "#4A4566" };
/** Unprinted stone: the seal and the steles with no current reading. */
export const STONE = "#CFC6B4";
const STONE_LINE = "#A79C88";

export interface StelePrint { slug: string; label: string; grade: string | null }

/** A heater shield (the grade board's per-grade shields). */
function shield(ctx: CanvasRenderingContext2D, cx: number, top: number, sw: number, sh: number): void {
  ctx.beginPath();
  ctx.moveTo(cx - sw / 2, top); ctx.lineTo(cx + sw / 2, top); ctx.lineTo(cx + sw / 2, top + sh * 0.5);
  ctx.quadraticCurveTo(cx + sw / 2, top + sh * 0.86, cx, top + sh);
  ctx.quadraticCurveTo(cx - sw / 2, top + sh * 0.86, cx - sw / 2, top + sh * 0.5);
  ctx.closePath();
}

/**
 * The grade board: the SUPPLY-WEIGHTED GRADE SEAL on the left (the live fleet's grade weighted by complete supply;
 * unprinted stone with no current reading), a painted shield per safety grade with its count, the unrated in a
 * footnote, and a row of steles, one per harbour office, each its chain's supply-weighted grade (blank stone when the
 * chain has no graded supply or the reading is not current).
 */
export function paintGradeBoard(ctx: CanvasRenderingContext2D, s: BoardSlot, tally: ReadonlyMap<string, number> | null,
  seal: { grade: string; supplyUsd: number } | null = null, steles: readonly StelePrint[] = []): void {
  ctx.fillStyle = "#1B3A33";
  ctx.fillRect(s.x, s.y, s.w, s.h);
  ctx.strokeStyle = "#C99A3E"; ctx.lineWidth = 6;
  ctx.strokeRect(s.x + 10, s.y + 10, s.w - 20, s.h - 20);
  ctx.textBaseline = "middle"; ctx.textAlign = "center";
  // the seal
  const sealW = s.w * 0.27, scx = s.x + 18 + sealW / 2, scy = s.y + s.h * 0.5, sr = Math.min(sealW * 0.42, s.h * 0.36);
  ctx.beginPath(); ctx.arc(scx, scy, sr, 0, Math.PI * 2);
  ctx.fillStyle = seal ? GRADE_COL[seal.grade] ?? STONE : STONE; ctx.fill();
  ctx.lineWidth = Math.max(3, sr * 0.08); ctx.strokeStyle = seal ? "#E1B649" : STONE_LINE; ctx.stroke();
  ctx.beginPath(); ctx.arc(scx, scy, sr * 0.8, 0, Math.PI * 2);
  ctx.lineWidth = Math.max(1.5, sr * 0.025); ctx.stroke();
  if (seal) {
    ctx.fillStyle = "#FBF6EA";
    ctx.font = `700 ${Math.round(sr * 0.95)}px ${SERIF}`;
    ctx.fillText(seal.grade, scx, scy - sr * 0.06);
    ctx.font = `600 ${Math.round(sr * 0.17)}px ${SERIF}`;
    spaced(ctx, "BY SUPPLY", scx, scy + sr * 0.55, sr * 0.03);
  }
  // the shields
  const x0 = s.x + 18 + sealW, w0 = s.w - (x0 - s.x) - 24;
  ctx.fillStyle = "#E8C46A";
  ctx.font = `600 ${Math.round(s.h * 0.075)}px ${SERIF}`;
  spaced(ctx, "SAFETY GRADES", x0 + w0 / 2, s.y + s.h * 0.1, s.h * 0.022);
  const n = GRADE_ORDER.length, cw = w0 / n;
  GRADE_ORDER.forEach((g, i) => {
    const cx = x0 + cw * (i + 0.5), top = s.y + s.h * 0.18, sw = cw * 0.5, sh = s.h * 0.34;
    shield(ctx, cx, top, sw, sh);
    ctx.fillStyle = GRADE_COL[g]; ctx.fill();
    ctx.lineWidth = 4; ctx.strokeStyle = "#E1B649"; ctx.stroke();
    ctx.fillStyle = "#FBF6EA";
    ctx.font = `700 ${Math.round(sh * 0.5)}px ${SERIF}`;
    ctx.fillText(g, cx, top + sh * 0.42);
    ctx.fillStyle = "#F3EBD6";
    ctx.font = `600 ${Math.round(s.h * 0.1)}px ${SERIF}`;
    ctx.fillText(tally ? String(tally.get(g) ?? 0) : "—", cx, s.y + s.h * 0.6);
  });
  if (tally?.get("—")) {
    ctx.fillStyle = "#B9C2B8"; ctx.textAlign = "right";
    ctx.font = `italic ${Math.round(s.h * 0.05)}px ${SERIF}`;
    ctx.fillText(`unrated ${tally.get("—")}`, s.x + s.w - 26, s.y + s.h * 0.1);
    ctx.textAlign = "center";
  }
  // the office steles
  if (steles.length) {
    const sw = w0 / steles.length, top = s.y + s.h * 0.69, sh = s.h * 0.24;
    steles.forEach((st, i) => {
      const cx = x0 + sw * (i + 0.5), w = sw * 0.72;
      ctx.beginPath();
      ctx.moveTo(cx - w / 2, top + sh); ctx.lineTo(cx - w / 2, top + w * 0.25);
      ctx.quadraticCurveTo(cx - w / 2, top, cx, top); ctx.quadraticCurveTo(cx + w / 2, top, cx + w / 2, top + w * 0.25);
      ctx.lineTo(cx + w / 2, top + sh); ctx.closePath();
      ctx.fillStyle = STONE; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = STONE_LINE; ctx.stroke();
      ctx.fillStyle = "#4A4134";
      ctx.font = `600 ${Math.round(sh * 0.2)}px ${SERIF}`;
      ctx.fillText(st.label, cx, top + sh * 0.3, w * 0.9);
      if (st.grade) {
        ctx.fillStyle = GRADE_COL[st.grade] ?? "#4A4134";
        ctx.font = `700 ${Math.round(sh * 0.44)}px ${SERIF}`;
        ctx.fillText(st.grade, cx, top + sh * 0.7);
      }
    });
  }
}

/** Mint gold and Burn indigo (the Customs House's two pigments: never scarlet). */
export const MINT_GOLD = "#E1B649";
export const BURN_INDIGO = "#34406E";

/**
 * customs.clock, THE 24-HOUR MINT / BURN DIAL: a stone dial on the Tower of Winds' drum, its chapter ring split at the
 * day's proportion, Mint gold clockwise from XII and Burn indigo for the rest, a bronze hand on the boundary.
 * `mintShare` null (mintBurn stale / unavailable / not a whole day): parked at neutral: unprinted stone, the hand at XII.
 */
export function paintFlowDial(ctx: CanvasRenderingContext2D, s: BoardSlot, mintShare: number | null): void {
  const cx = s.x + s.w / 2, cy = s.y + s.h / 2, r = Math.min(s.w, s.h) * 0.48;
  ctx.fillStyle = "#B9AE98";
  ctx.fillRect(s.x, s.y, s.w, s.h);
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = "#DCD2BE"; ctx.fill();
  ctx.lineWidth = r * 0.05; ctx.strokeStyle = "#8E7F66"; ctx.stroke();
  const top = -Math.PI / 2;
  if (mintShare != null) {
    const m = Math.min(1, Math.max(0, mintShare)), cut = top + m * Math.PI * 2;
    const ring = (a0: number, a1: number, col: string) => {
      if (a1 - a0 < 1e-4) return;
      ctx.beginPath(); ctx.arc(cx, cy, r * 0.84, a0, a1); ctx.arc(cx, cy, r * 0.6, a1, a0, true); ctx.closePath();
      ctx.fillStyle = col; ctx.fill();
    };
    ring(top, cut, MINT_GOLD);
    ring(cut, top + Math.PI * 2, BURN_INDIGO);
  }
  // twenty-four hour ticks, the sixes long
  ctx.strokeStyle = "#5C5040";
  for (let h = 0; h < 24; h++) {
    const a = top + (h / 24) * Math.PI * 2, long = h % 6 === 0;
    ctx.lineWidth = long ? r * 0.035 : r * 0.018;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r * (long ? 0.86 : 0.9), cy + Math.sin(a) * r * (long ? 0.86 : 0.9));
    ctx.lineTo(cx + Math.cos(a) * r * 0.97, cy + Math.sin(a) * r * 0.97);
    ctx.stroke();
  }
  // the hand: on the boundary, or parked at XII
  const ha = mintShare == null ? top : top + Math.min(1, Math.max(0, mintShare)) * Math.PI * 2;
  ctx.strokeStyle = "#6A5436"; ctx.lineWidth = r * 0.06; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(ha) * r * 0.8, cy + Math.sin(ha) * r * 0.8); ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, r * 0.08, 0, Math.PI * 2); ctx.fillStyle = "#6A5436"; ctx.fill();
  ctx.lineCap = "butt";
}

/** "$1.23B", "$412M", "$9.8K". */
export function usdShort(v: number): string {
  const a = Math.abs(v), sign = v < 0 ? "−" : "";
  const [d, u] = a >= 1e9 ? [a / 1e9, "B"] : a >= 1e6 ? [a / 1e6, "M"] : a >= 1e3 ? [a / 1e3, "K"] : [a, ""];
  return `${sign}$${d >= 100 ? d.toFixed(0) : d >= 10 ? d.toFixed(1) : d.toFixed(2)}${u}`;
}

export interface LedgerPage { gross: number; share: number; net: number | null }

/**
 * THE DOUBLE-ENTRY FRIEZE on the Customs House podium: the Mint's page (debit, left of the stair) and the Burn's
 * (credit, right), each its 24 h gross and a bar at its share of the day's turnover; the side the net leans to carries
 * the net. `page` null (mintBurn stale / unavailable): the ledger is banked: ruled stone, nothing entered.
 */
export function paintLedgerPage(ctx: CanvasRenderingContext2D, s: BoardSlot, side: "mint" | "burn", page: LedgerPage | null): void {
  ctx.fillStyle = "#E3DAC6";
  ctx.fillRect(s.x, s.y, s.w, s.h);
  ctx.strokeStyle = STONE_LINE; ctx.lineWidth = 2;
  ctx.strokeRect(s.x + 4, s.y + 4, s.w - 8, s.h - 8);
  for (const f of [0.35, 0.68]) { ctx.beginPath(); ctx.moveTo(s.x + 10, s.y + s.h * f); ctx.lineTo(s.x + s.w - 10, s.y + s.h * f); ctx.stroke(); }
  if (!page) return;
  ctx.textBaseline = "middle"; ctx.textAlign = "left";
  ctx.fillStyle = "#3A3128";
  ctx.font = `600 ${Math.round(s.h * 0.3)}px ${SERIF}`;
  spaced(ctx, side === "mint" ? "MINTED · 24 H" : "BURNED · 24 H", s.x + s.w * 0.17, s.y + s.h * 0.5, s.h * 0.04);
  ctx.textAlign = "right";
  ctx.font = `700 ${Math.round(s.h * 0.4)}px ${SERIF}`;
  ctx.fillText(usdShort(page.gross), s.x + s.w * 0.52, s.y + s.h * 0.52);
  // the bar: this page's share of the day's turnover
  const bx = s.x + s.w * 0.55, bw = s.w * 0.24 * Math.min(1, Math.max(0, page.share));
  ctx.fillStyle = side === "mint" ? MINT_GOLD : BURN_INDIGO;
  ctx.fillRect(bx, s.y + s.h * 0.4, bw, s.h * 0.22);
  if (page.net != null && (side === "mint" ? page.net > 0 : page.net < 0)) {
    ctx.fillStyle = "#3A3128";
    ctx.font = `italic 600 ${Math.round(s.h * 0.3)}px ${SERIF}`;
    ctx.fillText(`net ${usdShort(Math.abs(page.net))}`, s.x + s.w - 14, s.y + s.h * 0.52);
  }
  ctx.textAlign = "center";
}

/** DEWS level (0 Calm … 4 Danger) → the band written on the weather board. */
export const DEWS_WORD = ["CALM", "WATCH", "ALERT", "WARNING", "DANGER"] as const;
const DEWS_CHALK = ["#F4F1E8", "#F2D35A", "#F2A23A", "#F27A3A", "#FF5A48"];

/** The storm-signal station's weather board: a slate chalked with the stress band and what its mast is flying. */
export function paintWeatherBoard(ctx: CanvasRenderingContext2D, s: BoardSlot, level: number | null): void {
  ctx.fillStyle = "#23292B";
  ctx.fillRect(s.x, s.y, s.w, s.h);
  ctx.strokeStyle = "rgba(240,236,226,0.35)"; ctx.lineWidth = 3;
  ctx.strokeRect(s.x + 10, s.y + 10, s.w - 20, s.h - 20);
  ctx.fillStyle = "#D9D5CB"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `italic ${Math.round(s.h * 0.15)}px ${SERIF}`;
  ctx.fillText("stress signals", s.x + s.w / 2, s.y + s.h * 0.2);
  const word = level == null ? "NO READING" : DEWS_WORD[Math.max(0, Math.min(4, level))];
  ctx.fillStyle = level == null ? "#A9A59C" : DEWS_CHALK[Math.max(0, Math.min(4, level))];
  fit(ctx, word, "700", Math.round(s.h * 0.4), s.w * 0.86);
  spaced(ctx, word, s.x + s.w / 2, s.y + s.h * 0.55, s.h * 0.03);
  ctx.fillStyle = "#C9C5BB";
  // the shapes from the top (readings/storm-cones.ts SHAPES): cone, cone, drum, drum
  const cones = Math.min(2, level ?? 0), drums = Math.max(0, Math.min(2, (level ?? 0) - 2));
  const shapes = `${cones} ${cones === 1 ? "cone" : "cones"}${drums ? ` · ${drums} ${drums === 1 ? "drum" : "drums"}` : ""}`;
  const sub = level == null ? "no reading · nothing hoisted" : level === 0 ? "no signal on the mast" : `${shapes}${level >= 4 ? " · red pennant" : " on the mast"}`;
  fit(ctx, sub, "italic", Math.round(s.h * 0.12), s.w * 0.9);
  ctx.textAlign = "center";
  ctx.fillText(sub, s.x + s.w / 2, s.y + s.h * 0.84);
}

/**
 * A chain's crest flag copied out of the crest atlas (crests.webp, rect [u0, v0, u1, v1] with v = 0 at the image
 * bottom), with a coloured hoist stripe: green for the day's top gainer, red for the top loser.
 */
export function paintCrestFlag(ctx: CanvasRenderingContext2D, s: BoardSlot, img: HTMLImageElement, rect: readonly number[], hoist: string): void {
  const W = img.naturalWidth, H = img.naturalHeight;
  const sx = rect[0] * W, sy = (1 - rect[3]) * H, sw = (rect[2] - rect[0]) * W, sh = (rect[3] - rect[1]) * H;
  const band = Math.round(s.w * 0.1);
  ctx.drawImage(img, sx, sy, sw, sh, s.x + band, s.y, s.w - band, s.h);
  ctx.fillStyle = hoist;
  ctx.fillRect(s.x, s.y, band, s.h);
}
