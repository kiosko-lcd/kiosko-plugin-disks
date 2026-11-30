/**
 * The machine's history from the systemd journal, read with `journalctl`
 * (members of the `adm`, `systemd-journal` or `wheel` groups can read the
 * system journal; Debian and Ubuntu put the first user in `adm`):
 *
 * - **Boots** (`--list-boots`) and how each ended: a boot whose last entries
 *   have no shutdown (systemd-shutdown, "Journal stopped") just stopped: a
 *   hang, a power cut, the reset button. That is a *drop*. When the drive
 *   that went away holds the journal, its own last words never reach it, so
 *   this is often the only trace. Past boots don't change: each is asked
 *   once and remembered.
 * - **Kernel lines** about NVMe drives and PCIe links (timeouts, resets,
 *   "controller is down", removals, I/O errors, AER): once over the whole
 *   journal with `--grep`, then only what came after the last cursor.
 */
import type { Ran, Run } from './run.ts';
import { firstLine } from './run.ts';
import type { Boot, Drop, Drops, KernelEvent, KernelKind } from './types.ts';

/** Boots older than this are not looked at. */
export const BOOTS_WINDOW_MS = 365 * 24 * 3600_000;
/** At most this many past boots are classified (a server with years of journal). */
export const MAX_BOOTS = 200;
/** Kernel events kept. */
export const MAX_EVENTS = 50;
/** `--list-boots` is asked again this often (and whenever the boot changes). */
export const BOOTS_EVERY_MS = 10 * 60_000;

/**
 * What `--grep` looks for (PCRE, all lowercase so journalctl matches without
 * case). Wider than what counts: classify() decides.
 */
export const KERNEL_GREP = 'nvme.*(timeout|reset|controller is down|removing|disabling device|not ready|inaccessible|i/o error|abort|power saving)|i/o error, dev nvme|pcie bus error|aer: .*(error|received)';

/** What a kernel line says, or undefined when it is nothing to count (a boot message). */
export function classify(msg: string): KernelKind | undefined {
  if (/faulty power saving|default_ps_max_latency_us/i.test(msg)) return 'power';
  if (/removing after probe failure|disabling device after reset failure|removed from the system/i.test(msg)) return 'removed';
  if (/controller is down|disable controller|not ready; aborting|controller fatal status|device inaccessible/i.test(msg)) return 'down';
  if (/\btimeout\b/i.test(msg) && /nvme/i.test(msg)) return 'timeout';
  if (/PCIe Bus Error|AER: .*(error|Error).*(received|detected)|AER: (Corrected|Uncorrected|Multiple)/.test(msg)) return 'aer';
  if (/I\/O (error|Error)|critical medium error|Abort status/i.test(msg) && /nvme/i.test(msg)) return 'ioerror';
  if (/nvme/i.test(msg) && /\breset(ting)? controller|resetting\b|reset failure/i.test(msg)) return 'reset';
  return undefined;
}

/** The controller a line is about (`nvme0` out of `nvme0n1p3` or `nvme nvme0:`), or the PCI address it names last (AER: the device that sent it). */
export function devOf(msg: string): string | undefined {
  const n = /\b(nvme\d+)(?:c\d+)?(?:n\d+)?(?:p\d+)?\b/.exec(msg);
  if (n) return n[1];
  const pci = [...msg.matchAll(/\b([0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7])\b/g)];
  return pci.length ? pci[pci.length - 1]![1] : undefined;
}

type JournalLine = Record<string, unknown>;

/** journalctl's `-o json`: one object per line. MESSAGE may come as bytes when it isn't text. */
export function jsonLines(out: string): JournalLine[] {
  const lines: JournalLine[] = [];
  for (const l of out.split('\n')) {
    if (!l.trim()) continue;
    try {
      lines.push(JSON.parse(l) as JournalLine);
    } catch {
      /* a cut line */
    }
  }
  return lines;
}

const message = (e: JournalLine): string => {
  const m = e.MESSAGE;
  if (typeof m === 'string') return m;
  return Array.isArray(m) ? Buffer.from(m as number[]).toString('utf8') : '';
};
const realtime = (e: JournalLine): number => Math.round(Number(e.__REALTIME_TIMESTAMP) / 1000) || 0;

/** Kernel lines → the events that count, oldest first. */
export function kernelEvents(out: string): { events: KernelEvent[]; last?: string } {
  const events: KernelEvent[] = [];
  let last: string | undefined;
  for (const e of jsonLines(out)) {
    if (typeof e.__CURSOR === 'string') last = e.__CURSOR;
    const msg = message(e);
    const kind = classify(msg);
    if (!kind) continue;
    const ev: KernelEvent = { at: realtime(e), boot: String(e._BOOT_ID ?? ''), kind, text: msg.replace(/^nvme nvme\d+:\s*/, '').trim().slice(0, 160) };
    const dev = devOf(msg);
    if (dev) ev.dev = dev;
    events.push(ev);
  }
  return { events, ...(last ? { last } : {}) };
}

/** `--list-boots -o json` (systemd 251 and later), or its table on older ones; oldest first. */
export function parseBoots(out: string): Boot[] {
  const t = out.trim();
  if (t.startsWith('[')) {
    try {
      const j = JSON.parse(t) as { boot_id?: string; first_entry?: number; last_entry?: number }[];
      return j
        .filter((b) => typeof b.boot_id === 'string')
        .map((b) => ({ id: b.boot_id!, first: Math.round((b.first_entry ?? 0) / 1000), last: Math.round((b.last_entry ?? 0) / 1000), end: 'unknown' as const }))
        .sort((a, b) => a.first - b.first);
    } catch {
      /* fall through to the table */
    }
  }
  // " -6 6651a46bcb5f4205bc2ef1162d88153b Wed 2026-11-04 11:12:21 CET Sun 2026-11-08 20:09:58 CET" (older systemd: without the IDX header, and with "—" between).
  const out2: Boot[] = [];
  for (const l of t.split('\n')) {
    const m = /^\s*-?\d+\s+([0-9a-f]{32})\s+\w{3}\s+(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\s+\S+\s*(?:—\s*)?\w{3}\s+(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/.exec(l);
    if (!m) continue;
    // In the machine's own time zone, like journalctl printed it.
    out2.push({ id: m[1]!, first: new Date(m[2]!.replace(' ', 'T')).getTime(), last: new Date(m[3]!.replace(' ', 'T')).getTime(), end: 'unknown' });
  }
  return out2.sort((a, b) => a.first - b.first);
}

/** How a boot ended, from its last entries. */
export function bootEnd(out: string): 'clean' | 'unclean' | 'unknown' {
  const lines = jsonLines(out);
  if (!lines.length) return 'unknown';
  for (const e of lines) {
    const id = String(e.SYSLOG_IDENTIFIER ?? '');
    const msg = message(e);
    if (id === 'systemd-shutdown') return 'clean';
    if (id === 'systemd-journald' && /Journal stopped|Received SIGTERM from PID 1/.test(msg)) return 'clean';
    if (id === 'systemd' && /^(Shutting down\.|Reached target .*(Power-Off|Reboot|Halt|Kexec|Shutdown)|System is (rebooting|powering down|halting))/.test(msg)) return 'clean';
  }
  return 'unclean';
}

/** journalctl says the system journal is out of reach for this user. */
export const deniedHint = (stderr: string) => /not seeing messages from other users and the system|insufficient permissions|No journal files were (opened|found)/i.test(stderr);

/** What is remembered between reads (and restarts) about the journal. */
export interface JournalCache {
  /** How each past boot ended. */
  ends: Record<string, 'clean' | 'unclean' | 'unknown'>;
  boots?: Boot[];
  bootsAt?: number;
  bootsFor?: string;
  /** The kernel scan: the cursor after the last line read, and the events found. */
  cursor?: string;
  scannedAt?: number;
  events: KernelEvent[];
  /** journalctl has no `--grep` here (built without PCRE): filter in JavaScript. */
  noGrep?: boolean;
  /** The last `--list-boots` said the system journal is out of reach for this user. */
  denied?: boolean;
}

export const emptyJournal = (): JournalCache => ({ ends: {}, events: [] });

export interface JournalEnv {
  run: Run;
  signal: AbortSignal;
  now: number;
  /** This boot's id (no dashes). */
  boot?: string;
}

/** `-q` only where no warning is needed: on `--list-boots` it would hide the one that says the system journal is out of reach. */
const J = (args: string[]) => (args[0] === '--list-boots' ? ['--no-pager', ...args] : ['--no-pager', '-q', ...args]);

/** Reads what is new in the journal and gives the drops; `cache` is updated in place. */
export async function scanJournal(env: JournalEnv, cache: JournalCache): Promise<Drops> {
  const run = (args: string[], timeoutMs = 20_000): Promise<Ran> => env.run('journalctl', J(args), { signal: env.signal, timeoutMs });
  // Boots: again every few minutes, and at once when this is a new boot.
  if (!cache.boots || cache.bootsFor !== env.boot || env.now - (cache.bootsAt ?? 0) > BOOTS_EVERY_MS) {
    let r: Ran;
    try {
      r = await run(['--list-boots', '-o', 'json']);
    } catch (err) {
      if ((err as { code?: unknown }).code === 'ENOENT') return { state: 'off', message: 'journalctl not found', boots: [], drops: [], events: [] };
      throw err;
    }
    // Older journalctl: no JSON for --list-boots.
    if (r.code !== 0 && /json/i.test(r.stderr)) r = await run(['--list-boots']);
    if (r.code !== 0 && !r.stdout.trim()) return { state: 'error', message: firstLine(r.stderr) || `journalctl exit ${r.code}`, boots: [], drops: [], events: [] };
    cache.denied = deniedHint(r.stderr);
    cache.boots = cache.denied ? [] : parseBoots(r.stdout);
    cache.bootsAt = env.now;
    if (env.boot) cache.bootsFor = env.boot;
  }
  const denied = !!cache.denied;
  const boots = (cache.boots ?? []).filter((b) => b.last >= env.now - BOOTS_WINDOW_MS).slice(-MAX_BOOTS);
  const current = boots.find((b) => b.id === env.boot) ?? boots[boots.length - 1];
  for (const b of boots) {
    if (b === current || cache.ends[b.id]) continue;
    const r = await run(['-b', b.id, '-n', '40', '-o', 'json', '--output-fields=MESSAGE,SYSLOG_IDENTIFIER']);
    cache.ends[b.id] = r.code === 0 ? bootEnd(r.stdout) : 'unknown';
  }
  // Forget boots the journal no longer has.
  for (const id of Object.keys(cache.ends)) if (!boots.some((b) => b.id === id)) delete cache.ends[id];

  if (!denied) await scanKernel(run, env.now, cache);

  const known: Boot[] = boots.map((b) => ({ ...b, end: b === current ? 'running' : (cache.ends[b.id] ?? 'unknown') }));
  const drops = dropsOf(known, cache.events);
  if (denied) return { state: 'denied', message: 'the system journal is not readable by this user', boots: [], drops: [], events: [] };
  const d: Drops = { state: known.length <= 1 ? 'volatile' : 'ok', boots: known, drops, events: cache.events.slice(-MAX_EVENTS) };
  if (known.length <= 1) d.message = 'the journal keeps no earlier boots';
  if (current) d.bootAt = current.first;
  const lastDrop = drops[drops.length - 1];
  if (lastDrop?.back) d.since = lastDrop.back;
  else if (known.length) {
    d.since = known[0]!.first;
    d.sinceIsOldest = true;
  }
  return d;
}

/** The kernel's NVMe and PCIe lines since the last read (the whole journal the first time). */
async function scanKernel(run: (args: string[], timeoutMs?: number) => Promise<Ran>, now: number, cache: JournalCache): Promise<void> {
  const fields = ['-o', 'json', '--output-fields=MESSAGE,_BOOT_ID'];
  // Where the journal ends now: the next read starts there, whatever this one finds.
  const tail = await run(['_TRANSPORT=kernel', '-n', '1', '-o', 'json', '--output-fields=__CURSOR']);
  const end = jsonLines(tail.stdout).map((e) => e.__CURSOR).find((c): c is string => typeof c === 'string');
  const from = cache.cursor ? ['--after-cursor', cache.cursor] : ['--since', `@${Math.floor((now - BOOTS_WINDOW_MS) / 1000)}`];
  const grep = cache.noGrep ? [] : ['-g', KERNEL_GREP];
  let r = await run(['_TRANSPORT=kernel', ...from, ...fields, ...grep], 60_000);
  if (r.code !== 0 && /cursor/i.test(r.stderr)) {
    // The cursor is gone (the journal was rotated or vacuumed): from the last read's time.
    delete cache.cursor;
    r = await run(['_TRANSPORT=kernel', '--since', `@${Math.floor(((cache.scannedAt ?? now - BOOTS_WINDOW_MS) - 60_000) / 1000)}`, ...fields, ...grep], 60_000);
  }
  if (r.code !== 0 && !cache.noGrep && /pattern matching|grep|pcre/i.test(r.stderr)) {
    cache.noGrep = true;
    r = await run(['_TRANSPORT=kernel', ...from, ...fields], 60_000);
  }
  const found = kernelEvents(r.stdout).events;
  const seen = new Set(cache.events.map((e) => `${e.at}|${e.text}`));
  for (const e of found) if (!seen.has(`${e.at}|${e.text}`)) cache.events.push(e);
  cache.events.sort((a, b) => a.at - b.at);
  if (cache.events.length > MAX_EVENTS * 4) cache.events = cache.events.slice(-MAX_EVENTS * 4);
  if (end) cache.cursor = end;
  cache.scannedAt = now;
}

/** The kinds that say the drive itself was in trouble (power hints and AER are counted apart). */
export const SERIOUS: KernelKind[] = ['timeout', 'reset', 'down', 'removed', 'ioerror'];

/** The boots that ended without shutting down, oldest first, with when the next one started. */
export function dropsOf(boots: Boot[], events: KernelEvent[]): Drop[] {
  const out: Drop[] = [];
  boots.forEach((b, i) => {
    if (b.end !== 'unclean') return;
    const d: Drop = { boot: b.id, at: b.last, nvme: events.some((e) => e.boot === b.id && SERIOUS.includes(e.kind)) };
    const next = boots[i + 1];
    if (next) d.back = next.first;
    out.push(d);
  });
  return out;
}
