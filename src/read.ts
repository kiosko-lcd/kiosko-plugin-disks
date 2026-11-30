/**
 * One read of the `disks/drives` source: sysfs (always), UDisks2 for SMART
 * (when udisksd runs), smartctl for the drives UDisks gave nothing for, and
 * the journal for the drops; merged into one card per disk, with its
 * problems and what is worth an alert. Everything it touches is passed in.
 */
import { matchFilter } from '@kiosko/sdk';
import { scanJournal } from './journal.ts';
import { diskFindings, dropFinding, kernelOf, problemsOf, worst, type Thresholds } from './rules.ts';
import { firstLine, type Fs, type Run } from './run.ts';
import { criticalWarningNames, parseSmartctl } from './smartctl.ts';
import { addSample, forget, type Store } from './state.ts';
import { ataDisks, bootId, kernelPower, nvmeControllers, type SysAta, type SysNvme } from './sysfs.ts';
import type { Disk, DisksData, Drops, Finding, ReaderStatus } from './types.ts';
import { busctlFailure, drivesOf, parseAtaSmart, parseManagedObjects, parseNvmeSmart, type SmartFields, type UDrive } from './udisks.ts';

export interface Options extends Thresholds {
  disks: string[];
  names: Record<string, string>;
  showAlerts: boolean;
}

export interface ReadEnv {
  run: Run;
  fs: Fs;
  platform: NodeJS.Platform;
  signal: AbortSignal;
  now: number;
  log?: (m: string) => void;
}

/** What stays in memory between reads only (not worth the disk): SMART attributes by drive and when UDisks read them; smartctl refusals. */
export interface Memo {
  smart: Map<string, { updated: number; fields: SmartFields }>;
  smartctl: Map<string, { until: number; note: string }>;
}
export const emptyMemo = (): Memo => ({ smart: new Map(), smartctl: new Map() });

/** A drive smartctl couldn't open is asked again after this long. */
export const SMARTCTL_RETRY_MS = 3600_000;

const UDISKS = 'org.freedesktop.UDisks2';

async function busctl(env: ReadEnv, args: string[]) {
  return env.run('busctl', ['--system', '--json=short', '--timeout=10', ...args], { signal: env.signal, timeoutMs: 15_000 });
}

/** UDisks' drives and the SMART attributes of each (asked again only when udisksd read them again). */
async function readUdisks(env: ReadEnv, memo: Memo): Promise<{ drives: UDrive[]; smart: Map<string, SmartFields>; status: ReaderStatus }> {
  const smart = new Map<string, SmartFields>();
  let r;
  try {
    r = await busctl(env, ['call', UDISKS, '/org/freedesktop/UDisks2', 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects']);
  } catch (err) {
    if ((err as { code?: unknown }).code === 'ENOENT') return { drives: [], smart, status: { reader: 'udisks', state: 'off', message: 'busctl not found (systemd 240 or newer)' } };
    throw err;
  }
  if (r.code !== 0) {
    const why = busctlFailure(r.stderr);
    return { drives: [], smart, status: { reader: 'udisks', state: why === 'absent' ? 'off' : why === 'denied' ? 'denied' : 'error', message: why === 'absent' ? 'UDisks2 is not running' : firstLine(r.stderr) } };
  }
  const drives = drivesOf(parseManagedObjects(r.stdout));
  let failed: string | undefined;
  for (const d of drives) {
    const iface = d.kind === 'nvme' ? 'org.freedesktop.UDisks2.NVMe.Controller' : d.kind === 'ata' && d.smartSupported && d.smartEnabled ? 'org.freedesktop.UDisks2.Drive.Ata' : undefined;
    if (!iface) continue;
    const memoed = memo.smart.get(d.path);
    if (memoed && d.smartUpdated && memoed.updated === d.smartUpdated) {
      smart.set(d.path, memoed.fields);
      continue;
    }
    const a = await busctl(env, ['call', UDISKS, d.path, iface, 'SmartGetAttributes', 'a{sv}', '0']);
    if (a.code !== 0) {
      failed = firstLine(a.stderr);
      continue;
    }
    try {
      const fields = d.kind === 'nvme' ? parseNvmeSmart(a.stdout) : parseAtaSmart(a.stdout);
      smart.set(d.path, fields);
      memo.smart.set(d.path, { updated: d.smartUpdated ?? 0, fields });
    } catch {
      failed = 'unreadable SMART answer';
    }
  }
  const status: ReaderStatus = { reader: 'udisks', state: 'ok' };
  if (failed) status.message = failed;
  return { drives, smart, status };
}

const tail = (serial: string) => serial.replace(/\s+/g, '').slice(-4);
const idOf = (model: string, serial: string) => (serial ? `${model}#${tail(serial)}` : model);

function base(o: { model: string; serial: string; kind: Disk['kind'] }): Disk {
  const d: Disk = { id: idOf(o.model, o.serial), name: '', model: o.model, kind: o.kind, mounts: [], smart: { via: 'none' }, level: 'ok', problems: [] };
  if (o.serial) d.serialTail = tail(o.serial);
  return d;
}

function applySmart(d: Disk, f: SmartFields): void {
  for (const [k, v] of Object.entries(f)) if (v !== undefined && (k !== 'temp' || d.temp === undefined)) (d as unknown as Record<string, unknown>)[k] = v;
}

function applyNvme(d: Disk, c: SysNvme): void {
  d.ctrl = c.ctrl;
  d.dev ??= c.namespaces[0];
  if (c.firmware) d.firmware ??= c.firmware;
  if (c.state) d.state = c.state;
  // hwmon's reading is live; UDisks' is ten minutes old at worst.
  if (c.temp !== undefined) d.temp = c.temp;
  if (c.tempMax !== undefined) d.tempWarn ??= c.tempMax;
  if (c.tempCrit !== undefined) d.tempCrit ??= c.tempCrit;
  if (c.apstUs !== undefined) d.apstUs = c.apstUs;
  if (c.pcie) d.pcie = c.pcie;
}

function applyAta(d: Disk, a: SysAta): void {
  d.dev ??= a.dev;
  d.sizeBytes ??= a.sizeBytes;
  if (a.temp !== undefined) d.temp = a.temp;
  if (a.tempMax !== undefined) d.tempWarn ??= a.tempMax;
  if (a.tempCrit !== undefined) d.tempCrit ??= a.tempCrit;
}

/** smartctl for a drive nothing else read: once an hour at most when it is refused. */
async function trySmartctl(env: ReadEnv, memo: Memo, d: Disk): Promise<ReaderStatus | undefined> {
  if (!d.dev || (d.kind !== 'nvme' && d.kind !== 'ata')) return undefined;
  const dev = d.kind === 'nvme' && d.ctrl ? `/dev/${d.ctrl}` : `/dev/${d.dev}`;
  const known = memo.smartctl.get(dev);
  if (known && known.until > env.now) {
    d.smart = { via: 'none', note: known.note };
    return { reader: 'smartctl', state: known.note === 'missing' ? 'off' : known.note === 'denied' ? 'denied' : 'error', message: known.note };
  }
  let r;
  try {
    r = await env.run('smartctl', ['-j', '-a', '-n', 'standby', dev], { signal: env.signal, timeoutMs: 20_000 });
  } catch (err) {
    if ((err as { code?: unknown }).code !== 'ENOENT') throw err;
    memo.smartctl.set(dev, { until: env.now + 24 * SMARTCTL_RETRY_MS, note: 'missing' });
    d.smart = { via: 'none', note: 'missing' };
    return { reader: 'smartctl', state: 'off', message: 'missing' };
  }
  const res = parseSmartctl(r.stdout);
  if (!res.ok) {
    const note = res.note ?? 'error';
    if (note !== 'standby') memo.smartctl.set(dev, { until: env.now + SMARTCTL_RETRY_MS, note });
    d.smart = { via: 'none', note };
    return { reader: 'smartctl', state: note === 'denied' ? 'denied' : 'error', message: note };
  }
  applySmart(d, res.fields);
  if (res.failing) d.smartFailing = true;
  if (res.criticalWarning) d.criticalWarning = criticalWarningNames(res.criticalWarning);
  d.smart = { via: 'smartctl', at: env.now };
  return { reader: 'smartctl', state: 'ok' };
}

/** Every disk, merged from what each reader said. */
export async function readDisks(env: ReadEnv, memo: Memo): Promise<{ disks: Disk[]; readers: ReaderStatus[] }> {
  const readers: ReaderStatus[] = [];
  const [nvmes, atas] = await Promise.all([nvmeControllers(env.fs), ataDisks(env.fs)]);
  const u = await readUdisks(env, memo);
  // UDisks sees NVMe drives sysfs doesn't: /sys is out of reach (a sandbox, a container), not empty.
  const blind = !nvmes.length && u.drives.some((d) => d.kind === 'nvme');
  readers.push(nvmes.length || atas.length ? { reader: 'sysfs', state: 'ok' } : { reader: 'sysfs', state: blind ? 'denied' : 'off', message: blind ? '/sys/class/nvme is not readable here' : 'no NVMe or SATA disk in /sys' });
  readers.push(u.status);
  const disks: Disk[] = [];
  const usedNvme = new Set<string>();
  const usedAta = new Set<string>();
  for (const ud of u.drives) {
    // Removable media (card readers, USB sticks) only when UDisks has SMART for them.
    if (ud.kind === 'other' && (ud.removable || ud.bus === 'sdio')) continue;
    const d = base({ model: ud.model, serial: ud.serial, kind: ud.kind });
    d.sizeBytes = ud.size;
    if (ud.firmware) d.firmware = ud.firmware;
    if (ud.dev) d.dev = ud.dev;
    d.mounts = ud.mounts;
    if (ud.temp !== undefined) d.temp = ud.temp;
    if (ud.powerOnHours !== undefined) d.powerOnHours = ud.powerOnHours;
    if (ud.criticalWarning?.length) d.criticalWarning = ud.criticalWarning;
    if (ud.state) d.state = ud.state;
    if (ud.smartFailing) d.smartFailing = true;
    const f = u.smart.get(ud.path);
    if (f) {
      applySmart(d, f);
      d.smart = { via: 'udisks', ...(ud.smartUpdated ? { at: ud.smartUpdated } : {}) };
    } else if (ud.kind === 'ata' && ud.smartSupported === false) d.smart = { via: 'none', note: 'unsupported' };
    const c = nvmes.find((n) => (ud.dev && n.namespaces.includes(ud.dev)) || (ud.serial && n.serial === ud.serial));
    if (c) {
      usedNvme.add(c.ctrl);
      applyNvme(d, c);
    }
    const a = atas.find((x) => x.dev === ud.dev);
    if (a) {
      usedAta.add(a.dev);
      applyAta(d, a);
    }
    disks.push(d);
  }
  for (const c of nvmes) {
    if (usedNvme.has(c.ctrl)) continue;
    const d = base({ model: c.model || c.ctrl, serial: c.serial, kind: 'nvme' });
    applyNvme(d, c);
    disks.push(d);
  }
  for (const a of atas) {
    if (usedAta.has(a.dev) || a.removable) continue;
    const d = base({ model: a.model || a.dev, serial: '', kind: 'ata' });
    d.id = `${d.model}#${a.dev}`;
    applyAta(d, a);
    disks.push(d);
  }
  let sc: ReaderStatus | undefined;
  for (const d of disks) if (d.smart.via === 'none' && d.smart.note !== 'unsupported') sc = (await trySmartctl(env, memo, d)) ?? sc;
  if (sc) readers.push(sc);
  return { disks, readers };
}

const NOT_SUPPORTED = (platform: string): DisksData['readers'] => [{ reader: 'sysfs', state: 'off', message: `not supported yet on ${platform}` }];

/** One read: disks, drops, rules, history; `store` is updated in place. */
export async function readAll(env: ReadEnv, o: Options, store: Store, memo: Memo): Promise<DisksData> {
  const th: Thresholds = { tempWarn: o.tempWarn, tempAlert: o.tempAlert, wearWarn: o.wearWarn, wearAlert: o.wearAlert };
  const common = { at: env.now, platform: env.platform, ...th, fullScreen: o.showAlerts };
  if (env.platform !== 'linux') return { ...common, disks: [], drops: { state: 'off', message: 'Linux only for now', boots: [], drops: [], events: [] }, kernel: { params: [] }, readers: NOT_SUPPORTED(env.platform), findings: [] };
  const [{ disks: all, readers }, kernel, boot] = await Promise.all([readDisks(env, memo), kernelPower(env.fs), bootId(env.fs)]);
  let drops: Drops;
  try {
    drops = await scanJournal({ run: env.run, signal: env.signal, now: env.now, ...(boot ? { boot } : {}) }, store.journal);
  } catch (err) {
    if (env.signal.aborted) throw err;
    drops = { state: 'error', message: firstLine(String((err as Error)?.message ?? err)), boots: [], drops: [], events: [] };
  }
  readers.push({ reader: 'journal', state: drops.state === 'ok' || drops.state === 'volatile' ? 'ok' : drops.state === 'denied' ? 'denied' : drops.state === 'off' ? 'off' : 'error', ...(drops.message ? { message: drops.message } : {}) });

  const curBoot = boot ?? drops.boots.find((b) => b.end === 'running')?.id;
  const findings: Finding[] = [];
  const disks: Disk[] = [];
  for (const d of all) {
    d.name = o.names[d.id] ?? (d.ctrl ? o.names[d.ctrl] : undefined) ?? (d.dev ? o.names[d.dev] : undefined) ?? '';
    if (!matchFilter([d.name, d.model, d.id, d.dev ?? '', d.ctrl ?? '', ...d.mounts].filter(Boolean), o.disks)) continue;
    const k = kernelOf(d, drops.events, curBoot);
    if (k.length) d.kernelErrors = k.length;
    d.problems = problemsOf(d, th, k);
    d.level = worst(d.problems.map((p) => p.level));
    const mem = (store.disks[d.id] ??= { seen: env.now });
    mem.seen = env.now;
    findings.push(...diskFindings(d, mem, th, k, curBoot, env.now));
    store.history[d.id] = addSample(store.history[d.id], env.now, d.temp);
    d.history = store.history[d.id];
    disks.push(d);
  }
  const drop = dropFinding(drops, env.now);
  if (drop) findings.push(drop);
  forget(store, env.now);
  return { ...common, disks, drops, kernel, readers, findings };
}
