/**
 * Records every file and program one real read of this machine touches, as
 * the fixtures the tests replay (src/fixtures/sysfs-host.json and
 * runs-host.json). Serial numbers, NVMe NQNs, the host name and the user name
 * are replaced, in plain strings and in D-Bus byte arrays alike. Read-only,
 * like the plugin: run it as yourself, never as root.
 *
 *   node scripts/capture-fixtures.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { emptyMemo, readAll } from '../src/read.ts';
import { execRun, realFs, type Fs, type Run } from '../src/run.ts';
import { emptyStore } from '../src/state.ts';

const secrets = new Map<string, string>();
const tags = ['A1', 'B2', 'C3', 'D4', 'E5', 'F6', 'G7', 'H8'];
const hide = (s: string | undefined) => {
  const v = s?.trim();
  if (v && v.length >= 6 && !secrets.has(v)) secrets.set(v, `${'0'.repeat(Math.max(0, v.length - 2))}${tags[secrets.size % tags.length]}`);
};
for (const c of await realFs.list('/sys/class/nvme')) hide(await realFs.read(`/sys/class/nvme/${c}/serial`));
const words: [RegExp, string][] = [
  [new RegExp(userInfo().username, 'g'), 'user'],
  [new RegExp(hostname().split('.')[0]!, 'gi'), 'host'],
  // Its parts too ("bidea" of "bidea-nuc" in a volume label).
  ...hostname()
    .split(/[.-]/)
    .filter((p) => p.length >= 4)
    .map((p): [RegExp, string] => [new RegExp(p, 'gi'), 'host']),
];
const scrub = (s: string) => {
  for (const [a, b] of secrets) s = s.split(a).join(b);
  for (const [re, b] of words) s = s.replace(re, b);
  return s;
};
/** D-Bus strings as bytes (`ay`, `aay`): mount points, device paths. */
function scrubBytes(o: unknown): void {
  if (Array.isArray(o)) return o.forEach(scrubBytes);
  if (!o || typeof o !== 'object') return;
  const v = o as { type?: string; data?: unknown };
  const fix = (a: number[]) => [...Buffer.from(scrub(Buffer.from(a).toString('utf8')), 'utf8')];
  if (v.type === 'ay' && Array.isArray(v.data)) v.data = fix(v.data as number[]);
  else if (v.type === 'aay' && Array.isArray(v.data)) v.data = (v.data as number[][]).map(fix);
  else Object.values(o).forEach(scrubBytes);
}

const files: Record<string, string | { '->': string }> = {};
const fs: Fs = {
  async read(p) {
    const v = await realFs.read(p);
    if (v !== undefined) files[p] = scrub(v);
    return v;
  },
  async list(d) {
    const v = await realFs.list(d);
    // Entries with nothing read under them still have to be listed: an empty marker.
    for (const e of v) files[`${d}/${e}`] ??= '';
    return v;
  },
  async link(p) {
    const v = await realFs.link(p);
    if (v !== undefined) files[p] = { '->': v };
    return v;
  },
};
const runs: { cmd: string; args: string[]; code: number; stdout: string; stderr: string }[] = [];
const run: Run = async (cmd, args, o) => {
  const r = await execRun(cmd, args, o);
  let stdout = r.stdout;
  if (cmd === 'busctl' && args.includes('GetManagedObjects')) {
    const j = JSON.parse(stdout) as { data: Record<string, Record<string, Record<string, unknown>>>[] };
    const objs = j.data[0]!;
    for (const i of Object.values(objs)) hide((i['org.freedesktop.UDisks2.Drive']?.Serial as { data?: string } | undefined)?.data);
    let loops = 0;
    for (const k of Object.keys(objs)) {
      // Two loop devices are enough to show they are left out.
      if (/block_devices\/loop/.test(k) && ++loops > 2) delete objs[k];
      for (const i of Object.values(objs[k] ?? {})) for (const p of ['SubsystemNQN', 'FGUID', 'NGUID', 'EUI64', 'WWN', 'Symlinks']) delete i[p];
    }
    scrubBytes(j);
    stdout = JSON.stringify(j);
  }
  runs.push({ cmd, args: args.map(scrub), code: r.code, stdout: scrub(stdout), stderr: scrub(r.stderr) });
  return r;
};

const now = Date.now();
const data = await readAll({ run, fs, platform: 'linux', signal: new AbortController().signal, now }, { disks: [], names: {}, tempWarn: 0, tempAlert: 0, wearWarn: 80, wearAlert: 95, showAlerts: true }, emptyStore(), emptyMemo());
const dir = new URL('../src/fixtures/', import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL('sysfs-host.json', dir), `${JSON.stringify(Object.fromEntries(Object.entries(files).sort()), null, 1)}\n`);
writeFileSync(new URL('runs-host.json', dir), `${JSON.stringify({ now, runs }, null, 1)}\n`);
console.log(`${Object.keys(files).length} files, ${runs.length} runs, ${data.disks.length} disks, ${secrets.size} serials replaced`);
