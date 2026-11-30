/**
 * What the plugin remembers between reads (and restarts), in
 * `dataDir/state.json`: the last day of each disk's temperature, the counters
 * it first saw (so only errors that are new raise an alert, not a drive's
 * old history), when a temperature episode began, and the journal scan.
 * Pure functions; source.ts keeps it in memory and on disk.
 */
import { emptyJournal, type JournalCache } from './journal.ts';
import type { History } from './types.ts';

/** One bucket of the temperature history. */
export const HISTORY_STEP_MS = 5 * 60_000;
/** How much is kept: a day. */
export const HISTORY_MS = 24 * 3600_000;
/** Disks not seen for this long are forgotten. */
export const FORGET_MS = 90 * 24 * 3600_000;

export interface DiskMemory {
  /** Last time it was read. */
  seen: number;
  /** Media errors and bad sectors when the plugin first read them: what is older than the plugin doesn't alert. */
  mediaFirst?: number;
  sectorsFirst?: number;
  /** Since when it has been over its warning temperature (the episode of the alert). */
  hotSince?: number;
}

export interface Store {
  v: 1;
  history: Record<string, History>;
  disks: Record<string, DiskMemory>;
  journal: JournalCache;
}

export const emptyStore = (): Store => ({ v: 1, history: {}, disks: {}, journal: emptyJournal() });

/** A store read from disk, whatever it holds: anything unexpected is dropped. */
export function reviveStore(raw: unknown): Store {
  const s = raw as Partial<Store> | null;
  if (!s || s.v !== 1) return emptyStore();
  const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, never>) : {});
  const j = obj(s.journal) as Partial<JournalCache>;
  return {
    v: 1,
    history: obj(s.history),
    disks: obj(s.disks),
    journal: { ...emptyJournal(), ...j, ends: obj(j.ends), events: Array.isArray(j.events) ? j.events : [] },
  };
}

const bucketStart = (t: number) => Math.floor(t / HISTORY_STEP_MS) * HISTORY_STEP_MS;
const SLOTS = HISTORY_MS / HISTORY_STEP_MS;

/** Adds a reading: the latest one in each 5-minute bucket, a day of them. */
export function addSample(h: History | undefined, at: number, temp: number | undefined): History {
  const start = bucketStart(at);
  let out: History = h && h.stepMs === HISTORY_STEP_MS ? { ...h, temp: [...h.temp] } : { t0: start, stepMs: HISTORY_STEP_MS, temp: [] };
  const i = Math.round((start - out.t0) / HISTORY_STEP_MS);
  if (i < 0) return out; // older than what we have: a clock that went back
  while (out.temp.length < i) out.temp.push(null);
  out.temp[i] = temp ?? out.temp[i] ?? null;
  const extra = out.temp.length - SLOTS;
  if (extra > 0) out = { t0: out.t0 + extra * HISTORY_STEP_MS, stepMs: HISTORY_STEP_MS, temp: out.temp.slice(extra) };
  return out;
}

/** The last `ms` of a history, ending at `now` (empty buckets at the end when it wasn't read lately). */
export function historyWindow(h: History | undefined, now: number, ms: number): History | undefined {
  if (!h) return undefined;
  const n = Math.max(1, Math.round(ms / h.stepMs));
  const end = Math.floor((bucketStart(now) - h.t0) / h.stepMs);
  const from = end - n + 1;
  return { t0: h.t0 + from * h.stepMs, stepMs: h.stepMs, temp: Array.from({ length: n }, (_, k) => h.temp[from + k] ?? null) };
}

/** Forgets disks not seen for a long time. */
export function forget(s: Store, now: number): Store {
  for (const [id, m] of Object.entries(s.disks)) {
    if (now - m.seen > FORGET_MS) {
      delete s.disks[id];
      delete s.history[id];
    }
  }
  return s;
}
