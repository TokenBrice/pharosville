import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { BalanceMode, OutputMode, SoundController, SoundMode, SoundSnapshot, SoundStatus } from "./controller";
import { DATA_CUE_CLAUSES, SOUND_DECORATIVE, type ActiveCue, type CueId, type CueStatus } from "./legend";
import "./sound-popover.css";

const MODES: ReadonlyArray<[SoundMode, string]> = [
  ["off", "Off"], ["harbour-music", "Harbour & Music"], ["music", "Music only"], ["ambience", "Ambience only"],
];
const BALANCES: ReadonlyArray<[BalanceMode, string]> = [["music", "Music"], ["balanced", "Balanced"], ["sea", "Sea"]];
const OUTPUTS: ReadonlyArray<[OutputMode, string]> = [["speakers", "Speakers"], ["headphones", "Headphones"], ["mono", "Mono"]];
/** The field guide: each By ear clause, then the live data cues it explains (the decorative clause has none). */
const GUIDE: ReadonlyArray<[string, CueId[]]> = [...new Set(Object.values(DATA_CUE_CLAUSES)), SOUND_DECORATIVE]
  .map((c) => [c, (Object.keys(DATA_CUE_CLAUSES) as CueId[]).filter((id) => DATA_CUE_CLAUSES[id] === c)]);
const CUE_NAME: Readonly<Partial<Record<CueId, string>>> = {
  "storm-weight": "Storm weight", "recovery-one-third": "Recovery bloom", "stale-veil": "Sea veil", kento: "Kentō drift",
  "ship-depeg-sawari": "Depeg buzz", "cove-death": "Cove bell", "cove-anniversary": "Anniversary bell",
};
const cueName = (id: CueId) => CUE_NAME[id] ?? (id[0]!.toUpperCase() + id.slice(1)).replace(/-/g, " ");
const CUE_STATUS: Record<CueStatus, string> = {
  sounding: "sounding", "quiet-calm": "quiet, calm", "silent-stale": "silent, stale", "silent-unavailable": "silent, unavailable", muted: "muted",
};
const cueText = (c: ActiveCue | undefined) => !c ? "sound off"
  : CUE_STATUS[c.status] + (c.ageSec === null ? "" : c.ageSec < 120 ? ", fresh" : `, ${Math.round(c.ageSec / 60)} min old`);

const STATUS: Record<SoundStatus, string> = {
  off: "Sound off", starting: "Starting sound", playing: "Sound playing", paused: "Sound paused", unavailable: "Sound unavailable",
};

export interface SoundPopoverProps {
  ctl: SoundController;
  snap: SoundSnapshot;
  reduced: boolean;
}

function step(e: KeyboardEvent, len: number, i: number): number | null {
  if (e.key === "ArrowDown" || e.key === "ArrowRight") return (i + 1) % len;
  if (e.key === "ArrowUp" || e.key === "ArrowLeft") return (i - 1 + len) % len;
  if (e.key === "Home") return 0;
  if (e.key === "End") return len - 1;
  return null;
}

export default function SoundPopover({ ctl, snap, reduced }: SoundPopoverProps) {
  const { mode, status, volume, balance, output, soften, musicCues, musicFailed, nowSounding, activeCues } = snap;
  const rootRef = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState(false);
  const [auditioned, setAuditioned] = useState("");
  const soundRetry = status === "paused" || status === "unavailable";
  const bannerVisible = (soundRetry || Boolean(musicFailed)) && mode !== "off";
  const bannerRef = useRef(bannerVisible);

  useEffect(() => {
    rootRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const hadBanner = bannerRef.current;
    bannerRef.current = bannerVisible;
    if (!hadBanner || bannerVisible || document.activeElement !== document.body) return;
    (rootRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? rootRef.current)?.focus({ preventScroll: true });
  }, [bannerVisible]);

  const move = <T,>(e: KeyboardEvent<HTMLDivElement>, list: ReadonlyArray<[T, string]>, current: T, select: (v: T) => void) => {
    const n = step(e, list.length, list.findIndex(([v]) => v === current));
    if (n === null) return;
    e.preventDefault();
    e.stopPropagation();
    select(list[n]![0]);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[n]?.focus();
  };

  return (
    <div
      ref={rootRef} id="hb-sound-popover" role="dialog" aria-modal="false" aria-label="Sound"
      tabIndex={-1} className="hb-sound-popover hb-paper hb-neat"
    >
      {bannerVisible && (<>
        <p className="hb-mark-state hb-sound-state" aria-hidden="true">{soundRetry ? STATUS[status] : "Music unavailable"}</p>
        <button type="button" className="hb-sound-retry" onClick={(e) => {
          if (document.activeElement === e.currentTarget) {
            rootRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus({ preventScroll: true });
          }
          ctl.retry();
        }}>
          {status === "unavailable" ? "Try sound again" : soundRetry ? "Resume sound" : "Try music again"}
        </button>
      </>)}
      {nowSounding && (mode === "harbour-music" || mode === "music") && status === "playing" && (
        <p className="hb-sound-now" title={nowSounding}>{nowSounding}</p>
      )}
      <div
        role="radiogroup" aria-label="Sound mode" className="hb-sound-radios"
        onKeyDown={(e) => move(e, MODES, mode, (m) => ctl.setMode(m))}
      >
        {MODES.map(([m, label]) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} tabIndex={mode === m ? 0 : -1}
            onClick={() => ctl.setMode(m)}>
            {label}
          </button>
        ))}
      </div>
      <label className="hb-sound-vol">
        <span>Volume</span>
        <input type="range" min={0} max={10} step={1} value={volume} aria-label="Volume"
          onChange={(e) => ctl.setVolume(Number(e.target.value))} />
        <span className="hb-sound-val">{volume}</span>
      </label>
      <div
        role="radiogroup" aria-label="Balance" className="hb-sound-seg"
        onKeyDown={(e) => move(e, BALANCES, balance, (b) => ctl.setBalance(b))}
      >
        {BALANCES.map(([b, label]) => (
          <button key={b} type="button" role="radio" aria-checked={balance === b} tabIndex={balance === b ? 0 : -1}
            onClick={() => ctl.setBalance(b)}>
            {label}
          </button>
        ))}
      </div>
      <details className="hb-sound-fold">
        <summary>More</summary>
        <div
          role="radiogroup" aria-label="Output" className="hb-sound-seg"
          onKeyDown={(e) => move(e, OUTPUTS, output, (o) => ctl.setOutput(o))}
        >
          {OUTPUTS.map(([o, label]) => (
            <button key={o} type="button" role="radio" aria-checked={output === o} tabIndex={output === o ? 0 : -1}
              onClick={() => ctl.setOutput(o)}>
              {label}
            </button>
          ))}
        </div>
        <label className="hb-sound-chk">
          <input type="checkbox" checked={soften} onChange={(e) => ctl.setSoften(e.target.checked)} /> Soften sudden sounds
        </label>
        <label className="hb-sound-chk">
          <input type="checkbox" checked={musicCues} onChange={(e) => ctl.setMusicCues(e.target.checked)} /> Harbour cues in Music only
        </label>
        {reduced && <p className="hb-sound-note-copy">Motion is still. Beam, ship, glide, and drift cues stay quiet while readings update; a lit Pharos holds a steady pure fifth, recovery blooms centred, and stale data keeps a still veil with no drift.</p>}
      </details>
      <button type="button" className="hb-sound-help" aria-expanded={reading} aria-controls={reading ? "hb-sound-reading" : undefined}
        onClick={() => setReading((r) => !r)}>
        How to read the sounds
      </button>
      {reading && (
        <div id="hb-sound-reading" className="hb-sound-reading" onKeyDown={(e) => {
          const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
          const n = step(e, all.length, all.indexOf(e.target as HTMLButtonElement));
          if (n === null || !all.includes(e.target as HTMLButtonElement)) return;
          e.preventDefault();
          e.stopPropagation();
          all[n]?.focus();
        }}>
          <span className="hb-sr" role="status" aria-live="polite">{auditioned}</span>
          {GUIDE.map(([clause, ids]) => (
            <div key={clause}>
              <p>{clause}</p>
              {ids.length > 0 && (
                <ul aria-label="Live cues">
                  {ids.map((id) => (
                    <li key={id} className="hb-sound-cue">
                      <span>{cueName(id)}: {cueText(activeCues?.[id])}</span>
                      <button type="button" disabled={!activeCues || volume <= 0} aria-label={`Audition ${cueName(id)}`}
                        onClick={() => { ctl.previewCue?.(id); setAuditioned(`Auditioning ${cueName(id)}`); }}>Audition</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
