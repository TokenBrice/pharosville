/**
 * The offline mix gate's meters (scripts/audio/mix-report.mjs): ITU-R BS.1770-4 loudness (K-weighting, 400 ms
 * blocks at 75 % overlap, the −70 LUFS absolute and −10 LU relative gates), momentary and short-term maxima,
 * the EBU Tech 3342 loudness range, a 4× oversampled true peak, a "laptop speaker" variant (a 4th-order 200 Hz
 * highpass before the K-weighting) and the share of energy above a frequency. Pure functions over PCM channels,
 * no Node or DOM APIs: the CLI and the vitest self-tests (src/harbour/audio/mix-report.test.ts) share them.
 */

export interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }

/** K-weighting at any rate: the pre-filter's high shelf, then the RLB highpass (BS.1770-4 at 48 kHz). */
export function kWeighting(sr: number): Biquad[] {
  // the analog prototypes behind the Recommendation's 48 kHz coefficients (as libebur128 derives them)
  let K = Math.tan((Math.PI * 1681.974450955533) / sr);
  const Q = 0.7071752369554196, Vh = 10 ** (3.999843853973347 / 20), Vb = Vh ** 0.4996667741545416;
  const a0 = 1 + K / Q + K * K;
  const shelf = {
    b0: (Vh + (Vb * K) / Q + K * K) / a0, b1: (2 * (K * K - Vh)) / a0, b2: (Vh - (Vb * K) / Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0,
  };
  K = Math.tan((Math.PI * 38.13547087602444) / sr);
  const q = 0.5003270373238773, d = 1 + K / q + K * K;
  return [shelf, { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / d, a2: (1 - K / q + K * K) / d }];
}

/** A 2nd-order Butterworth-family highpass (RBJ) at `f0`, quality `q`. */
export function highpass(f0: number, q: number, sr: number): Biquad {
  const w = (2 * Math.PI * f0) / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al;
  return { b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0, a1: (-2 * c) / a0, a2: (1 - al) / a0 };
}

/** The small-speaker view: a 4th-order Butterworth highpass at 200 Hz (two sections). */
export function laptop(sr: number): Biquad[] {
  return [highpass(200, 0.5411961, sr), highpass(200, 1.3065630, sr)];
}

/** Filter a channel through biquad sections (transposed direct form II, in double precision). */
export function filter(x: ArrayLike<number>, stages: readonly Biquad[]): Float64Array {
  const y = Float64Array.from(x);
  for (const s of stages) {
    let z1 = 0, z2 = 0;
    for (let i = 0; i < y.length; i++) {
      const v = y[i], o = s.b0 * v + z1;
      z1 = s.b1 * v - s.a1 * o + z2;
      z2 = s.b2 * v - s.a2 * o;
      y[i] = o;
    }
  }
  return y;
}

/** Loudness of a channel-summed mean square (all channel weights 1: stereo). */
export const lufs = (ms: number): number => -0.691 + 10 * Math.log10(ms);

const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/**
 * The K-weighted mean square of every 100 ms segment, summed over the channels: the gating's quarter blocks.
 * `pre` runs before the K-weighting (the laptop view).
 */
export function segments(channels: readonly ArrayLike<number>[], sr: number, pre: readonly Biquad[] = []): Float64Array {
  const hop = Math.round(sr * 0.1), n = Math.floor(channels[0].length / hop), seg = new Float64Array(n);
  for (const ch of channels) {
    const y = filter(ch, [...pre, ...kWeighting(sr)]);
    for (let k = 0; k < n; k++) {
      let s = 0;
      for (let i = k * hop; i < (k + 1) * hop; i++) s += y[i] * y[i];
      seg[k] += s / hop;
    }
  }
  return seg;
}

/** Mean squares of every window of `w` consecutive segments (400 ms = 4, 3 s = 30), one per 100 ms. */
export function windows(seg: Float64Array, w: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + w <= seg.length; i++) {
    let s = 0;
    for (let k = i; k < i + w; k++) s += seg[k];
    out.push(s / w);
  }
  return out;
}

/** BS.1770-4 absolute and relative gates, evaluated only on the original programme. */
function gatedIndices(blocks: readonly number[]): number[] {
  const abs = blocks.filter((z) => lufs(z) > -70);
  if (!abs.length) return [];
  const gate = Math.max(-70, lufs(mean(abs)) - 10);
  const indices: number[] = [];
  for (let i = 0; i < blocks.length; i++) if (lufs(blocks[i]) > gate) indices.push(i);
  return indices;
}

function gatedLoudness(blocks: readonly number[], indices: readonly number[]): number {
  return indices.length ? lufs(mean(indices.map((i) => blocks[i]))) : -Infinity;
}

export function integrated(blocks: readonly number[]): number {
  return gatedLoudness(blocks, gatedIndices(blocks));
}

/** EBU Tech 3342 loudness range of 3 s short-term mean squares: gates −70 LUFS and −20 LU, 10th–95th percentile. */
export function loudnessRange(short: readonly number[]): number {
  const abs = short.filter((z) => lufs(z) > -70);
  if (abs.length < 2) return 0;
  const rel = lufs(mean(abs)) - 20;
  const v = abs.map(lufs).filter((l) => l > rel).sort((a, b) => a - b);
  const at = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.round((v.length - 1) * p)))];
  return at(0.95) - at(0.1);
}

/** Zeroth-order modified Bessel function (the Kaiser window). */
function bessel0(x: number): number {
  let s = 1, t = 1;
  for (let k = 1; k < 40; k++) { t *= (x / (2 * k)) ** 2; s += t; if (t < 1e-12 * s) break; }
  return s;
}

/**
 * The 4× interpolator: a Kaiser-windowed sinc, 32 taps per phase, each phase normalised to unit DC gain.
 * Phase 0 is the identity (the input samples themselves), so the true peak is never below the sample peak.
 */
function interpolator(factor: number, taps: number, beta = 8.6): Float64Array[] {
  const n = factor * taps + 1, c = (n - 1) / 2, h = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i - c) / factor, r = (i - c) / c;
    h[i] = (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * (bessel0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / bessel0(beta));
  }
  return Array.from({ length: factor }, (_, p) => {
    const ph: number[] = [];
    for (let i = p; i < n; i += factor) ph.push(h[i]);
    const g = ph.reduce((a, b) => a + b, 0);
    return Float64Array.from(ph, (v) => v / g);
  });
}

/**
 * Sample and true peak (BS.1770-4 Annex 2: 4× oversampled) of the channels, in dBFS / dBTP. Scan even
 * blocks 6 dB below the sample peak. The 32-tap interpolator can more than double alternating samples.
 */
export function peaks(channels: readonly ArrayLike<number>[], factor = 4): { sample: number; truePeak: number } {
  let sp = 0;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) sp = Math.max(sp, Math.abs(ch[i]));
  if (sp === 0) return { sample: -Infinity, truePeak: -Infinity };
  const phases = interpolator(factor, 32), T = phases[0].length, B = 1024, floor = sp * 0.2;
  let tp = sp;
  for (const ch of channels) {
    for (let b0 = 0; b0 < ch.length; b0 += B) {
      let bp = 0;
      for (let i = b0; i < Math.min(ch.length, b0 + B); i++) bp = Math.max(bp, Math.abs(ch[i]));
      if (bp < floor) continue;
      // every output sample of this stretch (and the filter's reach on either side)
      for (let m = Math.max(0, b0 - T); m < Math.min(ch.length + T, b0 + B + T); m++) {
        for (let phase = 1; phase < phases.length; phase++) {
          const ph = phases[phase]; // phase zero is already covered by the sample peak
          let y = 0;
          for (let k = 0; k < ph.length; k++) { const j = m - k; if (j >= 0 && j < ch.length) y += ph[k] * ch[j]; }
          tp = Math.max(tp, Math.abs(y));
        }
      }
    }
  }
  return { sample: 20 * Math.log10(sp), truePeak: 20 * Math.log10(tp) };
}

/** In-place iterative radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const p = i + k, q = p + len / 2;
        const tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

const hann = (n: number) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));

/** Welch power spectrum (Hann, 50 % overlap) summed over the channels: power per bin of width sr / n. */
export function spectrum(channels: readonly ArrayLike<number>[], n = 8192): Float64Array {
  const p = new Float64Array(n / 2 + 1), w = hann(n);
  for (const ch of channels) {
    for (let s = 0; s + n <= ch.length; s += n / 2) {
      const re = new Float64Array(n), im = new Float64Array(n);
      for (let i = 0; i < n; i++) re[i] = ch[s + i] * w[i];
      fft(re, im);
      for (let k = 0; k <= n / 2; k++) p[k] += re[k] * re[k] + im[k] * im[k];
    }
  }
  return p;
}

/** Share (0..1) of the (unweighted) energy above `hz`, DC excluded. */
export function energyAbove(channels: readonly ArrayLike<number>[], sr: number, hz: number, n = 8192): number {
  const p = spectrum(channels, n);
  let lo = 0, hi = 0;
  for (let k = 1; k < p.length; k++) { if ((k * sr) / n > hz) hi += p[k]; else lo += p[k]; }
  return hi + lo > 0 ? hi / (hi + lo) : 0;
}

// ------------------------------------------------------------------------------------------------
// Pure extended meters (v3): calibrated power spectrum helpers, octave bands, centroid, flatness,
// chroma, crest, stereo image, stem SNR, onsets and the narrowband siren scan. No Node/DOM APIs:
// the in-page meterScene() and the Node self-tests share them.

/**
 * Calibrated Welch power spectrum (Hann, 50 % overlap, mean over channels and frames): sum of the
 * returned bins is the channel-averaged mean square (a full-scale sine reads 10·log10(0.5) = −3.01 dB).
 */
function powerSpectrum(
  channels: readonly ArrayLike<number>[], n = 8192,
  observeStereo?: (lr: Float64Array, li: Float64Array, rr: Float64Array, ri: Float64Array) => void,
): Float64Array {
  const out = new Float64Array(n / 2 + 1);
  const fullWindow = hann(n);
  const inputs = channels.map((ch) => {
    const len = Math.min(n, ch.length);
    const w = len === n ? fullWindow : len === 1 ? Float64Array.of(1) : hann(len);
    const norm = len ? 1 / (n * w.reduce((sum, v) => sum + v * v, 0)) : 0;
    return { ch, len, w, norm, re: new Float64Array(n), im: new Float64Array(n) };
  });
  let frames = 0;
  for (let start = 0; ; start += n / 2) {
    let count = 0;
    for (const { ch, len, w, norm, re, im } of inputs) {
      if (!len || start + len > ch.length) continue;
      im.fill(0);
      // Short excerpts get one zero-padded frame with a Hann of their own length.
      for (let i = 0; i < len; i++) re[i] = ch[start + i] * w[i];
      fft(re, im);
      for (let k = 0; k <= n / 2; k++) {
        const scale = k === 0 || k === n / 2 ? 1 : 2;
        out[k] += norm * scale * (re[k] * re[k] + im[k] * im[k]);
      }
      count++;
    }
    if (!count) break;
    frames += count;
    if (observeStereo && count === 2) observeStereo(inputs[0].re, inputs[0].im, inputs[1].re, inputs[1].im);
  }
  if (frames) for (let k = 0; k < out.length; k++) out[k] /= frames;
  return out;
}

const db10 = (x: number): number => (x > 0 ? 10 * Math.log10(x) : -Infinity);
const r2 = (x: number) => Math.round(x * 100) / 100;

export const OCTAVE_CENTERS = [63, 125, 250, 500, 1000, 2000, 4000, 8000] as const;
export interface OctaveBand { hz: number; power: number; db: number }

function bandsFromSpectrum(p: Float64Array, sr: number, n: number): OctaveBand[] {
  return OCTAVE_CENTERS.map((hz) => {
    const lo = hz / Math.SQRT2, hi = hz * Math.SQRT2;
    let power = 0;
    for (let k = 1; k < p.length; k++) {
      const f = (k * sr) / n;
      if (f >= lo && f < hi) power += p[k];
    }
    return { hz, power, db: db10(power) };
  });
}

/** Octave-band RMS power/dB at 63, 125, 250, 500, 1k, 2k, 4k and 8k Hz (half-octave edges). */
export function octaveBands(channels: readonly ArrayLike<number>[], sr: number, n = 8192): OctaveBand[] {
  return bandsFromSpectrum(powerSpectrum(channels, n), sr, n);
}

function centroidFromSpectrum(p: Float64Array, sr: number, n: number): number {
  let num = 0, den = 0;
  for (let k = 1; k < p.length; k++) {
    const f = (k * sr) / n, pw = p[k];
    num += f * pw;
    den += pw;
  }
  return den > 0 ? num / den : 0;
}

/** Spectral centroid (weighted mean frequency, Hz); 0 on silence. */
export function centroid(channels: readonly ArrayLike<number>[], sr: number, n = 8192): number {
  return centroidFromSpectrum(powerSpectrum(channels, n), sr, n);
}

function flatnessFromSpectrum(p: Float64Array, sr: number, n: number, loHz: number, hiHz: number): number | null {
  let logSum = 0, sum = 0, count = 0, zeroBins = 0;
  for (let k = 1; k < p.length; k++) {
    const f = (k * sr) / n;
    if (f < loHz || f > hiHz) continue;
    const pw = p[k];
    if (!(pw > 0)) { zeroBins++; continue; }
    logSum += Math.log(pw);
    sum += pw;
    count++;
  }
  // a band with no power at all (silence or a broken/NaN render) has no flatness:
  // null so callers cannot mistake it for a perfectly flat 0 signal
  if (!count || !(sum > 0)) return null;
  if (zeroBins > 0) return 0;
  const ratio = Math.exp(logSum / count) / (sum / count);
  return Math.max(0, Math.min(1, ratio));
}

/** Spectral flatness (geometric / arithmetic mean of the power spectrum in [loHz, hiHz]), 0..1; null on silence. */
export function flatness(channels: readonly ArrayLike<number>[], sr: number, loHz = 100, hiHz = 4000, n = 8192): number | null {
  return flatnessFromSpectrum(powerSpectrum(channels, n), sr, n, loHz, hiHz);
}

const PITCH_CLASS_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
export { PITCH_CLASS_NAMES };

function chromaFromSpectrum(p: Float64Array, sr: number, n: number, loHz: number, hiHz: number): number[] {
  const chroma = new Array<number>(12).fill(0);
  let total = 0;
  for (let k = 1; k < p.length; k++) {
    const f = (k * sr) / n;
    if (f < loHz || f > hiHz || !(p[k] > 0)) continue;
    const midi = 69 + 12 * Math.log2(f / 440);
    const pc = ((Math.round(midi) % 12) + 12) % 12;
    chroma[pc] += p[k];
    total += p[k];
  }
  if (!(total > 0)) return chroma;
  for (let i = 0; i < 12; i++) chroma[i] /= total;
  return chroma;
}

/** 12-bin pitch-class energy shares (C..B, A4 = 440 Hz), normalized to sum 1 (all zeros on silence). */
export function chroma12(channels: readonly ArrayLike<number>[], sr: number, loHz = 200, hiHz = 2000, n = 8192): number[] {
  return chromaFromSpectrum(powerSpectrum(channels, n), sr, n, loHz, hiHz);
}

/** Sum of the chroma bins allowed by `allowedPitchClasses` (0 = C, …, 9 = A); 0..1 share. */
export function inScaleShare(chroma: readonly number[], allowedPitchClasses: Iterable<number>): number {
  const allowed = new Set<number>();
  for (const pc of allowedPitchClasses) allowed.add(((Math.round(pc) % 12) + 12) % 12);
  let total = 0, inScale = 0;
  for (let i = 0; i < 12; i++) {
    const v = chroma[i] ?? 0;
    if (!(v > 0)) continue;
    total += v;
    if (allowed.has(i)) inScale += v;
  }
  return total > 0 ? inScale / total : 0;
}

/** Peak-to-RMS crest factor in dB; null on silence. */
export function crest(channels: readonly ArrayLike<number>[]): number | null {
  let peak = 0, sumSq = 0, count = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i], a = Math.abs(v);
      if (a > peak) peak = a;
      sumSq += v * v;
    }
    count += ch.length;
  }
  if (!(peak > 0) || !(sumSq > 0) || count === 0) return null;
  const rms = Math.sqrt(sumSq / count);
  return 20 * Math.log10(peak / rms);
}

export interface StereoImage { sm: number; corr: number }

/** Side/mid energy ratio in dB (-Infinity for pure mono) and the Pearson L/R correlation in [-1, 1]. */
export function stereo(channels: readonly ArrayLike<number>[]): StereoImage {
  const L = channels[0], R = channels[1] ?? channels[0];
  if (!L || !R) return { sm: -Infinity, corr: 0 };
  const n = Math.min(L.length, R.length);
  if (n <= 0) return { sm: -Infinity, corr: 0 };
  let eMid = 0, eSide = 0, sumL = 0, sumR = 0;
  for (let i = 0; i < n; i++) {
    const l = L[i], r = R[i];
    const m = (l + r) * 0.5, s = (l - r) * 0.5;
    eMid += m * m;
    eSide += s * s;
    sumL += l;
    sumR += r;
  }
  const sm = eMid > 0 ? (eSide > 0 ? 10 * Math.log10(eSide / eMid) : -Infinity) : (eSide > 0 ? Infinity : -Infinity);
  const meanL = sumL / n, meanR = sumR / n;
  let cov = 0, varL = 0, varR = 0;
  for (let i = 0; i < n; i++) {
    const dl = L[i] - meanL, dr = R[i] - meanR;
    cov += dl * dr;
    varL += dl * dl;
    varR += dr * dr;
  }
  let corr = 0;
  if (varL > 0 && varR > 0) corr = cov / Math.sqrt(varL * varR);
  corr = Math.max(-1, Math.min(1, corr));
  return { sm, corr };
}

/**
 * Loudness lost when folding a stereo render to dual mono: integrated(stereo) − integrated([m, m])
 * where m = 0.5·(L+R). Never compare against single-channel [m]: BS.1770 sums channel powers, so
 * dropping a channel adds a phantom 3.01 LU loss.
 */
export function monoFoldLoss(channels: readonly ArrayLike<number>[], sr: number): number {
  const L = channels[0], R = channels[1] ?? channels[0];
  if (!L || !R) return 0;
  const n = Math.min(L.length, R.length);
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) mono[i] = 0.5 * (L[i] + R[i]);
  const before = integrated(windows(segments([L, R], sr), 4));
  const after = integrated(windows(segments([mono, mono], sr), 4));
  return before - after;
}

export interface StemSnr {
  integratedDiff: number;
  activeShare: number;
  /** mean 3 s music − ambience over the active windows that have a finite ambience (null: none) */
  activeDiff: number | null;
}
/** A [start, end] span in seconds (e.g. a Layer B foreground phrase). */
export type Span = readonly [number, number];

/**
 * Layer B phrase spans from foreground notes: each note covers [t, t + max(dur, minDur)], and notes whose spans
 * are at most `gap` s apart merge into one phrase (the breath between two notes of a phrase is not *ma*).
 */
export function phraseSpans(notes: ReadonlyArray<{ readonly t: number; readonly dur: number }>, gap = 1, minDur = 0.8): Array<[number, number]> {
  const raw = notes
    .filter((n) => Number.isFinite(n.t) && Number.isFinite(n.dur))
    .map((n): [number, number] => [n.t, n.t + Math.max(n.dur, minDur)])
    .sort((x, y) => x[0] - y[0]);
  const out: Array<[number, number]> = [];
  for (const s of raw) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1] + gap) last[1] = Math.max(last[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out;
}

/**
 * Music stem against its ambience: integrated loudness difference (music − ambience, LU) and, over the active
 * 3 s windows (music > −70 LUFS), the share where music is ≥ ambience + 3 LU and the mean difference.
 * With `activeSpans` (Layer B phrase spans, s), a window is active only when its centre falls inside a span too:
 * the gate then judges the melody while it sings, never the quiet air or decay tails of *ma*.
 */
export function stemSnr(
  musicChannels: readonly ArrayLike<number>[], ambienceChannels: readonly ArrayLike<number>[], sr: number,
  activeSpans?: readonly Span[],
): StemSnr {
  const musicSeg = segments(musicChannels, sr), ambSeg = segments(ambienceChannels, sr);
  const mInt = integrated(windows(musicSeg, 4)), aInt = integrated(windows(ambSeg, 4));
  const integratedDiff = Number.isFinite(mInt) ? (Number.isFinite(aInt) ? mInt - aInt : Infinity) : (Number.isFinite(aInt) ? -Infinity : 0);
  const shortM = windows(musicSeg, 30).map(lufs), shortA = windows(ambSeg, 30).map(lufs);
  const count = Math.min(shortM.length, shortA.length);
  // window k spans segments k … k + 29 (100 ms each): [0.1k, 0.1k + 3] s, centred at 0.1k + 1.5 s
  const inSpan = (k: number): boolean => {
    if (!activeSpans) return true;
    const c = 0.1 * k + 1.5;
    return activeSpans.some(([a, b]) => c >= a && c <= b);
  };
  let active = 0, over = 0, diffSum = 0, diffN = 0;
  for (let k = 0; k < count; k++) {
    const m = shortM[k];
    if (!(m > -70) || !inSpan(k)) continue;
    active++;
    const a = shortA[k];
    if (!Number.isFinite(a) || m >= a + 3) over++;
    if (Number.isFinite(a)) { diffSum += m - a; diffN++; }
  }
  return { integratedDiff, activeShare: active > 0 ? over / active : 0, activeDiff: diffN > 0 ? diffSum / diffN : null };
}

export interface OnsetInfo { firstOnsetSec: number | null; arrivalCentroidHz: number | null }

/** First 100 ms window whose RMS reaches `thresholdDb` dBFS, and the centroid over [onset, onset + 1.5 s]. */
export function onsets(channels: readonly ArrayLike<number>[], sr: number, thresholdDb = -45): OnsetInfo {
  const window = Math.max(1, Math.round(sr * 0.1));
  let len = 0;
  for (const ch of channels) len = Math.max(len, ch.length);
  if (!channels.length || len <= 0) return { firstOnsetSec: null, arrivalCentroidHz: null };
  const thresholdMs = 10 ** (thresholdDb / 10);
  let onsetSample = -1;
  for (let start = 0; start < len; start += window) {
    let sum = 0, count = 0;
    const end = Math.min(len, start + window);
    for (const ch of channels) {
      for (let i = start; i < end && i < ch.length; i++) {
        const v = ch[i];
        sum += v * v;
        count++;
      }
    }
    const ms = count > 0 ? sum / count : 0;
    if (ms >= thresholdMs && ms > 0) { onsetSample = start; break; }
  }
  if (onsetSample < 0) return { firstOnsetSec: null, arrivalCentroidHz: null };
  const end = Math.min(len, onsetSample + Math.round(sr * 1.5));
  const slice: ArrayLike<number>[] = [];
  for (const ch of channels) {
    const stop = Math.min(end, ch.length);
    const part = new Float32Array(Math.max(0, stop - onsetSample));
    for (let i = onsetSample; i < stop; i++) part[i - onsetSample] = ch[i];
    slice.push(part);
  }
  const arrivalCentroidHz = centroid(slice, sr);
  return { firstOnsetSec: onsetSample / sr, arrivalCentroidHz };
}

export interface SirenHit { hz: number; startSec: number; durSec: number; prominenceDb: number }
export interface SirenScan { count: number; hits: SirenHit[] }

/**
 * Narrowband siren scan: 500–4000 Hz over sliding 4096-pt Hann frames (50 % overlap) looking for
 * local peaks ≥ 12 dB over their local neighbourhood, ranked per frame by prominence (up to 12),
 * tracked against each track's last-frame frequency and local slope (allowing two missed frames) and
 * kept when they persist for at least 2.0 s measured between frame centres.
 */
export function sirenScan(channels: readonly ArrayLike<number>[], sr: number): SirenScan {
  const n = 4096, hop = n / 2;
  let len = 0;
  for (const ch of channels) len = Math.max(len, ch.length);
  if (!channels.length || len < n) return { count: 0, hits: [] };
  const w = hann(n);
  // One-sided power per bin, averaged across channels. The periodic Hann has mean square 3/8.
  const minPower = 10 ** (-60 / 10) * channels.length * n * n * (3 / 8) / 2;
  const binHz = sr / n;
  const loBin = Math.max(1, Math.ceil(500 / binHz));
  const hiBin = Math.min(n / 2 - 1, Math.floor(4000 / binHz));
  const radius = Math.max(8, Math.round(180 / binHz));
  const guard = 3;
  const maxCandidates = 12;
  const maxMissed = 2;
  interface Track {
    firstFrame: number;
    lastFrame: number;
    lastHz: number;
    slope: number;
    hzSum: number;
    pwSum: number;
    maxProm: number;
    missed: number;
  }
  let tracks: Track[] = [];
  const hits: SirenHit[] = [];
  const finalize = (tr: Track): void => {
    const dur = ((tr.lastFrame - tr.firstFrame) * hop) / sr;
    if (dur >= 2.0 - 1e-6) {
      hits.push({
        hz: r2(tr.hzSum / tr.pwSum),
        startSec: Math.round(((tr.firstFrame * hop + n / 2) / sr) * 1000) / 1000,
        durSec: Math.round(dur * 1000) / 1000,
        prominenceDb: Number.isFinite(tr.maxProm) ? Math.round(tr.maxProm * 10) / 10 : 120,
      });
    }
  };
  let frameIndex = 0;
  for (let s = 0; s < len; s += hop, frameIndex++) {
    const avail = Math.min(n, len - s);
    if (avail < n / 4) break;
    const p = new Float64Array(n / 2 + 1);
    for (const ch of channels) {
      const re = new Float64Array(n), im = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const j = s + i;
        re[i] = (j < ch.length && i < avail ? ch[j] : 0) * w[i];
      }
      fft(re, im);
      for (let k = 0; k <= n / 2; k++) p[k] += re[k] * re[k] + im[k] * im[k];
    }
    const peaks: Array<{ hz: number; prom: number; power: number }> = [];
    for (let k = loBin; k <= hiBin; k++) {
      if (!(p[k] >= minPower) || p[k] < p[k - 1] || p[k] < p[k + 1]) continue;
      const neigh: number[] = [];
      const a = Math.max(loBin, k - radius), b = Math.min(hiBin, k + radius);
      for (let j = a; j <= b; j++) if (Math.abs(j - k) > guard && p[j] > 0) neigh.push(p[j]);
      if (!neigh.length) continue;
      neigh.sort((x, y) => x - y);
      const med = neigh[neigh.length >> 1];
      const prom = med > 0 ? 10 * Math.log10(p[k] / med) : Infinity;
      if (prom >= 12) peaks.push({ hz: k * binHz, prom, power: p[k] });
    }
    peaks.sort((x, y) => y.prom - x.prom || y.power - x.power);
    const kept: typeof peaks = [];
    for (const pk of peaks) {
      if (kept.every((q) => Math.abs(q.hz - pk.hz) > guard * 1.5 * binHz)) kept.push(pk);
      if (kept.length >= maxCandidates) break;
    }
    const next: Track[] = [];
    const used = new Uint8Array(tracks.length);
    for (const pk of kept) {
      let best = -1, bestDist = Infinity;
      for (let t = 0; t < tracks.length; t++) {
        if (used[t]) continue;
        const tr = tracks[t];
        const gap = frameIndex - tr.lastFrame;
        if (gap > maxMissed + 1) continue;
        const predictedHz = tr.lastHz + tr.slope * gap;
        // prefer the last-frame frequency, using the local slope as a forward guess for glides
        const dist = Math.min(Math.abs(tr.lastHz - pk.hz), Math.abs(predictedHz - pk.hz));
        const tol = Math.max(4 * binHz, 0.04 * pk.hz);
        if (dist <= tol && dist < bestDist) { best = t; bestDist = dist; }
      }
      if (best >= 0) {
        used[best] = 1;
        const tr = tracks[best];
        const gap = frameIndex - tr.lastFrame;
        const instantSlope = gap > 0 ? (pk.hz - tr.lastHz) / gap : 0;
        tr.slope = tr.slope === 0 ? instantSlope : 0.6 * instantSlope + 0.4 * tr.slope;
        tr.lastFrame = frameIndex;
        tr.lastHz = pk.hz;
        tr.hzSum += pk.hz * pk.power;
        tr.pwSum += pk.power;
        tr.maxProm = Math.max(tr.maxProm, pk.prom);
        tr.missed = 0;
        next.push(tr);
      } else {
        next.push({
          firstFrame: frameIndex, lastFrame: frameIndex, lastHz: pk.hz, slope: 0,
          hzSum: pk.hz * pk.power, pwSum: pk.power, maxProm: pk.prom, missed: 0,
        });
      }
    }
    for (let t = 0; t < tracks.length; t++) {
      if (used[t]) continue;
      const tr = tracks[t];
      tr.missed += 1;
      if (tr.missed <= maxMissed) next.push(tr);
      else finalize(tr);
    }
    tracks = next;
  }
  for (const tr of tracks) finalize(tr);
  hits.sort((a, b) => a.startSec - b.startSec || a.hz - b.hz);
  return { count: hits.length, hits };
}

export interface Meter {
  /** integrated loudness (LUFS) and its laptop-speaker variant */
  integrated: number;
  laptop: number;
  momentaryMax: number;
  shortTermMax: number;
  shortTermMin: number;
  /** loudness range (LU) */
  lra: number;
  samplePeak: number;
  truePeak: number;
  /** momentary loudness every 100 ms (the 400 ms window ending there), for on-ramps and timelines */
  momentary: number[];
  /** short-term loudness every 100 ms (entry k: the 3 s from k × 100 ms) */
  shortTerm: number[];
}

/** Every meter at once for a stereo (or mono) render. */
export function meter(channels: readonly ArrayLike<number>[], sr: number): Meter {
  const seg = segments(channels, sr), blocks = windows(seg, 4), short = windows(seg, 30);
  const lap = windows(segments(channels, sr, laptop(sr)), 4);
  const mask = gatedIndices(blocks);
  const st = short.map(lufs).filter((l) => l > -70);
  const pk = peaks(channels);
  return {
    integrated: gatedLoudness(blocks, mask), laptop: gatedLoudness(lap, mask),
    momentaryMax: Math.max(...blocks.map(lufs)), shortTermMax: st.length ? Math.max(...st) : -Infinity,
    shortTermMin: st.length ? Math.min(...st) : -Infinity, lra: loudnessRange(short),
    samplePeak: pk.sample, truePeak: pk.truePeak, momentary: blocks.map(lufs), shortTerm: short.map(lufs),
  };
}

const OCTAVES = {
  "250-500": [250, 500], "500-1k": [500, 1000], "1k-2k": [1000, 2000],
  "2k-4k": [2000, 4000], "4k-8k": [4000, 8000],
};
const ENERGY_BANDS = {
  "20-60": [20, 60], "60-120": [60, 120], "120-250": [120, 250], ...OCTAVES,
  "8k-16k": [8000, 16000], "16k-20k": [16000, 20000],
};
const STEREO_BANDS = { "20-120": [20, 120], ...OCTAVES };

export interface PerceptualMetrics {
  /** dB relative to 20 Hz–20 kHz power. Unmeasurable values and infinite side/mid ratios serialize as null. */
  bandsDb: Record<string, number | null>;
  stereoBands: Record<string, { corr: number | null; sm: number | null }>;
  p10: number | null;
  p50: number | null;
  p90: number | null;
  p90MinusP10: number | null;
  fracBelowP90_15: number | null;
  fracBelowP90_20: number | null;
  attackRiseP99Db: number | null;
  activeFlatness: number | null;
}

const percentile = (sorted: number[], p: number): number | null =>
  sorted.length ? sorted[Math.round((sorted.length - 1) * p)] : null;

/** Both RMS envelopes use the same 25 ms power sums. Count silence in the tails, even below the LUFS gate. */
function dynamics(left: ArrayLike<number>, right: ArrayLike<number>, sr: number) {
  if (!(sr >= 40) || !Number.isFinite(sr)) throw new RangeError("Invalid sample rate for 25 ms frames");
  const len = Math.min(left.length, right.length), power: number[] = [];
  const sample = (i: number) => Math.round(i * sr / 40);
  for (let k = 0; sample(k + 1) <= len; k++) {
    let sum = 0;
    const end = sample(k + 1);
    for (let i = sample(k); i < end; i++) sum += left[i] * left[i] + right[i] * right[i];
    power.push(sum / (2 * (end - sample(k))));
  }
  // A finite numerical floor keeps rises from digital silence measurable.
  const rmsDb = (p: number) => db10(Math.max(1e-15, p));
  const frames = Float64Array.from(power);
  const levels = windows(frames, 16).filter((_, i) => i % 4 === 0).map(rmsDb).sort((a, b) => a - b);
  const p10 = percentile(levels, 0.1), p50 = percentile(levels, 0.5), p90 = percentile(levels, 0.9);
  const below = (db: number) => p90 == null ? null : levels.filter((x) => x < p90 - db).length / levels.length;
  const short = windows(frames, 2).map(rmsDb);
  const rises = short.slice(1).map((v, i) => v - short[i]).filter((d) => d > 0).sort((a, b) => a - b);
  return {
    p10, p50, p90, p90MinusP10: p90 == null || p10 == null ? null : p90 - p10,
    fracBelowP90_15: below(15), fracBelowP90_20: below(20),
    attackRiseP99Db: short.length < 2 ? null : percentile(rises, 0.99) ?? 0,
  };
}

/** Share the calibrated Welch pass with the legacy meters. Cross power keeps the L/R phase information. */
function analyzeStereo(left: ArrayLike<number>, right: ArrayLike<number>, sr: number) {
  const n = 8192, bins = n / 2 + 1;
  const ll = new Float64Array(bins), rr = new Float64Array(bins), lr = new Float64Array(bins);
  const frame = new Float64Array(bins);
  const flat: Array<{ power: number; value: number }> = [];
  let peak = 0;
  const spectrum = powerSpectrum([left, right], n, (a, b, c, d) => {
    let power = 0;
    for (let k = 1; k < bins; k++) {
      const l = a[k] * a[k] + b[k] * b[k], r = c[k] * c[k] + d[k] * d[k];
      ll[k] += l;
      rr[k] += r;
      lr[k] += a[k] * c[k] + b[k] * d[k];
      frame[k] = l + r;
      power += frame[k];
    }
    peak = Math.max(peak, power);
    const value = flatnessFromSpectrum(frame, sr, n, 100, 4000);
    if (value != null) flat.push({ power, value });
  });
  const active = flat.filter((f) => f.power >= peak * 0.001).map((f) => f.value).sort((a, b) => a - b);
  const energy = (p: Float64Array, lo: number, hi: number) =>
    p.subarray(Math.ceil(lo * n / sr), Math.ceil(hi * n / sr)).reduce((sum, v) => sum + v, 0);
  const total = energy(spectrum, 20, 20000);
  const bandsDb: PerceptualMetrics["bandsDb"] = {}, stereoBands: PerceptualMetrics["stereoBands"] = {};
  for (const [name, [lo, hi]] of Object.entries(ENERGY_BANDS)) {
    const band = energy(spectrum, lo, hi);
    bandsDb[name] = band > 0 ? db10(band / total) : null;
  }
  for (const [name, [lo, hi]] of Object.entries(STEREO_BANDS)) {
    const l = energy(ll, lo, hi), r = energy(rr, lo, hi), cross = energy(lr, lo, hi);
    const mid = l + r + 2 * cross, side = l + r - 2 * cross;
    stereoBands[name] = {
      corr: l > 0 && r > 0 ? Math.max(-1, Math.min(1, cross / Math.sqrt(l * r))) : null,
      sm: mid > 0 && side > 0 ? db10(side / mid) : null,
    };
  }
  return { spectrum, perceptual: { bandsDb, stereoBands, activeFlatness: percentile(active, 0.5), ...dynamics(left, right, sr) } };
}

export function perceptualMetrics(left: ArrayLike<number>, right: ArrayLike<number>, sr: number): PerceptualMetrics {
  return analyzeStereo(left, right, sr).perceptual;
}

export interface MeterFull extends Meter {
  perceptual: PerceptualMetrics;
  octaveBands: OctaveBand[];
  centroid: number;
  flatness: number | null;
  crest: number | null;
  stereo: StereoImage;
  chroma12: number[];
  sirenCount: number;
}

/** The v3 extended meter: meter() plus bands, centroid, flatness, crest, stereo, chroma and siren count. */
export function meterFull(channels: readonly ArrayLike<number>[], sr: number): MeterFull {
  const base = meter(channels, sr);
  const { spectrum, perceptual } = analyzeStereo(channels[0], channels[1] ?? channels[0], sr);
  const p = channels.length > 2 ? powerSpectrum(channels) : spectrum;
  const bands = bandsFromSpectrum(p, sr, 8192);
  const chroma = chromaFromSpectrum(p, sr, 8192, 200, 2000);
  return {
    ...base, perceptual,
    octaveBands: bands,
    centroid: centroidFromSpectrum(p, sr, 8192),
    flatness: flatnessFromSpectrum(p, sr, 8192, 100, 4000),
    crest: crest(channels),
    stereo: stereo(channels),
    chroma12: chroma,
    sirenCount: sirenScan(channels, sr).count,
  };
}

/**
 * An event cue against the bed it sounds over (S1, the stale foghorn): the floor is the median short-term
 * loudness of the 3 s windows from `from` s on that touch no cue's [at, at + span); each cue's level is the
 * loudest momentary window inside its own span. `over` is the loudest cue minus the floor (null without a cue or
 * a clear window). `momentary` and `shortTerm` as meter() gives them: entry k starts at k × 100 ms.
 */
export function cueOverFloor(momentary: readonly number[], shortTerm: readonly number[], cues: readonly number[], span: number, from: number): { floor: number | null; levels: number[]; over: number | null } {
  const clear = (t0: number, t1: number) => cues.every((c) => t1 <= c || t0 >= c + span);
  const bed = shortTerm.filter((_, k) => k / 10 >= from - 1e-9 && clear(k / 10, k / 10 + 3)).sort((a, b) => a - b);
  const floor = bed.length ? bed[bed.length >> 1] : null;
  const levels = cues.map((c) => Math.max(...momentary.filter((_, k) => k / 10 >= c - 1e-9 && k / 10 + 0.4 <= c + span + 1e-9)));
  const top = levels.length ? Math.max(...levels) : -Infinity;
  return { floor, levels, over: floor != null && Number.isFinite(top) ? top - floor : null };
}
