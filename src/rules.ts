/**
 * What is wrong with a disk, how badly (the colour of its card), and what is
 * worth a full-screen alert. Pure functions of the readings, the thresholds
 * and what the plugin remembers.
 *
 * Colours: amber for what to keep an eye on, red for what needs the user.
 * Alerts: only for what got worse while the plugin watched. A drive's old
 * history (media errors from years ago, an unsafe shutdown count) colours it
 * but doesn't alert; a new error, a temperature over the drive's own limit,
 * spare running out or a kernel timeout does, once per event.
 */
import { SERIOUS } from './journal.ts';
import type { DiskMemory } from './state.ts';
import type { Disk, Drops, Finding, KernelEvent, Level, Problem } from './types.ts';

export interface Thresholds {
  /** °C; 0 = the drive's own warning temperature. */
  tempWarn: number;
  /** °C; 0 = the drive's own critical temperature. */
  tempAlert: number;
  wearWarn: number;
  wearAlert: number;
}

/** When a drive says no limits of its own. */
export const FALLBACK_WARN = 70;
export const FALLBACK_ALERT = 80;
/** A temperature episode ends this far under the warning: a reading hovering at the limit is one alert, not ten. */
export const HYSTERESIS = 3;

export function tempLimits(d: Pick<Disk, 'tempWarn' | 'tempCrit'>, t: Thresholds): { warn: number; alert: number } {
  const alert = t.tempAlert > 0 ? t.tempAlert : (d.tempCrit ?? FALLBACK_ALERT);
  const warn = t.tempWarn > 0 ? t.tempWarn : (d.tempWarn ?? Math.min(FALLBACK_WARN, alert - 5));
  return { warn: Math.min(warn, alert), alert };
}

const RANK: Record<Level, number> = { ok: 0, warn: 1, alert: 2 };
export const worst = (levels: Level[]): Level => levels.reduce<Level>((a, b) => (RANK[b] > RANK[a] ? b : a), 'ok');

/** The kernel's errors this boot about this disk's controller (by name, or its PCI address). */
export function kernelOf(d: Pick<Disk, 'ctrl' | 'pcie'>, events: KernelEvent[], boot: string | undefined): KernelEvent[] {
  return events.filter((e) => e.boot === boot && e.kind !== 'power' && !!e.dev && (e.dev === d.ctrl || e.dev === d.pcie?.address));
}

export function problemsOf(d: Disk, t: Thresholds, kernel: KernelEvent[]): Problem[] {
  const p: Problem[] = [];
  if (d.state && d.state !== 'live') p.push({ code: 'state', level: 'alert' });
  if (d.temp !== undefined) {
    const l = tempLimits(d, t);
    if (d.temp >= l.alert) p.push({ code: 'temp', level: 'alert', value: d.temp, limit: l.alert });
    else if (d.temp >= l.warn) p.push({ code: 'temp', level: 'warn', value: d.temp, limit: l.warn });
  }
  const cw = (d.criticalWarning ?? []).filter((w) => w !== 'temperature');
  if (cw.length) p.push({ code: 'critical', level: 'alert' });
  if (d.spare !== undefined && d.spareThreshold !== undefined && d.spareThreshold > 0 && d.spare <= d.spareThreshold) p.push({ code: 'spare', level: 'alert', value: d.spare, limit: d.spareThreshold });
  if (d.used !== undefined) {
    if (d.used >= t.wearAlert) p.push({ code: 'wear', level: 'alert', value: d.used, limit: t.wearAlert });
    else if (d.used >= t.wearWarn) p.push({ code: 'wear', level: 'warn', value: d.used, limit: t.wearWarn });
  }
  if (d.mediaErrors) p.push({ code: 'media', level: 'warn', value: d.mediaErrors });
  if (d.smartFailing) p.push({ code: 'failing', level: 'alert' });
  const sectors = (d.reallocated ?? 0) + (d.pending ?? 0);
  if (sectors > 0) p.push({ code: 'sectors', level: (d.pending ?? 0) > 0 ? 'alert' : 'warn', value: sectors });
  const aer = d.pcie?.aer;
  if (aer && (aer.fatal || aer.nonfatal || aer.cor)) p.push({ code: 'aer', level: aer.fatal ? 'alert' : 'warn', value: aer.fatal + aer.nonfatal + aer.cor });
  const serious = kernel.filter((e) => SERIOUS.includes(e.kind));
  if (serious.length) p.push({ code: 'kernel', level: serious.some((e) => e.kind === 'down' || e.kind === 'removed') ? 'alert' : 'warn', value: serious.length });
  const pc = d.pcie;
  if (pc?.width && pc.maxWidth && pc.width < pc.maxWidth) p.push({ code: 'link', level: 'warn', value: pc.width, limit: pc.maxWidth });
  return p;
}

/** Powers of two: 1, 2, 4, 8…: a counter that keeps climbing alerts again at each, not at every read. */
const step = (n: number) => 2 ** Math.floor(Math.log2(Math.max(1, n)));

/**
 * The alert-worthy facts about a disk now, updating its memory (first
 * counters, the temperature episode) in place.
 */
export function diskFindings(d: Disk, mem: DiskMemory, t: Thresholds, kernel: KernelEvent[], boot: string | undefined, now: number): Finding[] {
  const out: Finding[] = [];
  const id = d.id;
  if (d.temp !== undefined) {
    const l = tempLimits(d, t);
    if (d.temp >= l.warn) {
      mem.hotSince ??= now;
      const crit = d.temp >= l.alert;
      out.push({ id: `temp-${id}-${mem.hotSince}${crit ? '-crit' : ''}`, level: crit ? 'critical' : 'warn', code: 'temp', disk: id, value: d.temp, limit: crit ? l.alert : l.warn });
    } else if (d.temp < l.warn - HYSTERESIS) delete mem.hotSince;
  }
  if (d.spare !== undefined && d.spareThreshold && d.spare <= d.spareThreshold) out.push({ id: `spare-${id}`, level: 'critical', code: 'spare', disk: id, value: d.spare, limit: d.spareThreshold });
  const cw = (d.criticalWarning ?? []).filter((w) => w !== 'temperature' && w !== 'spare');
  if (cw.length) out.push({ id: `cw-${id}-${cw.join('+')}`, level: 'critical', code: 'critical', disk: id, what: cw.join(', ') });
  if (d.mediaErrors !== undefined) {
    mem.mediaFirst ??= d.mediaErrors;
    if (d.mediaErrors > mem.mediaFirst) out.push({ id: `media-${id}-${d.mediaErrors}`, level: 'critical', code: 'media', disk: id, value: d.mediaErrors - mem.mediaFirst });
  }
  if (d.reallocated !== undefined || d.pending !== undefined) {
    const s = (d.reallocated ?? 0) + (d.pending ?? 0);
    mem.sectorsFirst ??= s;
    if (s > mem.sectorsFirst) out.push({ id: `sectors-${id}-${s}`, level: 'warn', code: 'sectors', disk: id, value: s - mem.sectorsFirst });
  }
  if (d.smartFailing) out.push({ id: `failing-${id}`, level: 'critical', code: 'failing', disk: id });
  if (d.state && d.state !== 'live') out.push({ id: `state-${id}-${d.state}-${boot ?? ''}`, level: 'critical', code: 'state', disk: id, what: d.state });
  // AER counters start at 0 each boot: anything counted is new in this boot.
  const aer = d.pcie?.aer;
  if (aer?.fatal) out.push({ id: `aer-fatal-${id}-${boot}-${aer.fatal}`, level: 'critical', code: 'aer', disk: id, what: 'fatal', value: aer.fatal });
  else if (aer?.nonfatal) out.push({ id: `aer-nonfatal-${id}-${boot}-${step(aer.nonfatal)}`, level: 'warn', code: 'aer', disk: id, what: 'nonfatal', value: aer.nonfatal });
  else if (aer?.cor) out.push({ id: `aer-cor-${id}-${boot}-${step(aer.cor)}`, level: 'warn', code: 'aer', disk: id, what: 'cor', value: aer.cor });
  const serious = kernel.filter((e) => SERIOUS.includes(e.kind));
  const last = serious[serious.length - 1];
  if (last) out.push({ id: `kernel-${id}-${boot}-${last.at}`, level: last.kind === 'down' || last.kind === 'removed' ? 'critical' : 'warn', code: 'kernel', disk: id, what: last.kind, value: serious.length, at: last.at });
  return out;
}

/** How long after coming back a drop is still worth an alert. */
export const DROP_ALERT_MS = 12 * 3600_000;

/** The last boot ended without shutting down and this one started a short while ago: say so once. */
export function dropFinding(drops: Drops, now: number): Finding | undefined {
  const last = drops.drops[drops.drops.length - 1];
  if (!last?.back || now - last.back > DROP_ALERT_MS) return undefined;
  // Only the drop just before this boot: an old one is history, not news.
  if (drops.bootAt !== undefined && last.back !== drops.bootAt) return undefined;
  const f: Finding = { id: `drop-${last.boot}`, level: 'warn', code: 'drop', at: last.at, back: last.back };
  if (last.nvme) f.what = 'nvme';
  return f;
}
