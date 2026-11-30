import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceAlerts } from '@kiosko/sdk/testing';
import { emptyMemo, type Options } from './read.ts';
import { mapFs } from './run.ts';
import { diskAlerts, drivesSource, readSource, type StateFile } from './source.ts';
import { emptyStore, type Store } from './state.ts';
import { HOST, enoent, fixture, hostFs, replay } from './test-helpers.ts';
import type { DisksData } from './types.ts';

const OPTIONS: Options = { disks: [], names: {}, tempWarn: 0, tempAlert: 0, wearWarn: 80, wearAlert: 95, showAlerts: true };
const signal = new AbortController().signal;

const memoryState = (): StateFile & { saves: number; store: () => Store } => {
  let s = emptyStore();
  const f = {
    saves: 0,
    store: () => s,
    load: async () => s,
    save: async (n: Store, _now: number, urgent: boolean) => {
      s = n;
      if (urgent) f.saves++;
    },
  };
  return f;
};

async function readHost(o: Partial<Options> = {}, extra = {}) {
  const { run, calls } = replay(HOST.runs, extra);
  const state = memoryState();
  const data = await readSource({ ...OPTIONS, ...o }, { now: HOST.now, signal }, { run, fs: hostFs(), platform: 'linux', state, memo: emptyMemo() });
  return { data, calls, state };
}

test('this machine: two NVMe drives, merged from UDisks2 and sysfs, healthy', async () => {
  const { data } = await readHost();
  assert.deepEqual(data.disks.map((d) => [d.id, d.dev, d.ctrl, d.mounts.join(' '), d.temp, d.used, d.level]), [
    ['WDS500G1X0E-00AFY0#00A1', 'nvme0n1', 'nvme0', '/ /datos', 55, 1, 'ok'],
    ['WDC WDBA3V5000ANC-WRSN#00B2', 'nvme1n1', 'nvme1', '/run/media/user/fc07c77c-9c94-4e0e-ab46-86b6c62eeb43', 46, 4, 'ok'],
  ]);
  const sn850 = data.disks[0]!;
  assert.equal(sn850.smart.via, 'udisks');
  assert.equal(sn850.apstUs, 0);
  assert.equal(sn850.pcie?.aerByOs, false);
  assert.equal(sn850.unsafeShutdowns, 212);
  assert.equal(sn850.history?.temp.at(-1), 55);
  assert.deepEqual(data.readers.map((r) => `${r.reader}:${r.state}`), ['sysfs:ok', 'udisks:ok', 'journal:ok']);
  assert.equal(data.drops.drops.length, 4);
  assert.deepEqual(data.findings, []);
  assert.deepEqual(diskAlerts(data), []);
});

test('names and the filter: by id, by device, by mount point; !name leaves out', async () => {
  const { data } = await readHost({ names: { 'WDS500G1X0E-00AFY0#00A1': 'System', nvme1: 'Old' } });
  assert.deepEqual(data.disks.map((d) => d.name), ['System', 'Old']);
  assert.deepEqual((await readHost({ disks: ['/datos'] })).data.disks.map((d) => d.dev), ['nvme0n1']);
  assert.deepEqual((await readHost({ disks: ['!nvme0n1'] })).data.disks.map((d) => d.dev), ['nvme1n1']);
});

test('the SMART attributes are asked again only when UDisks read the drive again', async () => {
  const { run, calls } = replay(HOST.runs);
  const memo = emptyMemo();
  const state = memoryState();
  await readSource(OPTIONS, { now: HOST.now, signal }, { run, fs: hostFs(), platform: 'linux', state, memo });
  await readSource(OPTIONS, { now: HOST.now + 60_000, signal }, { run, fs: hostFs(), platform: 'linux', state, memo });
  assert.equal(calls.filter((c) => c.includes('SmartGetAttributes')).length, 2);
  assert.equal(calls.filter((c) => c.includes('GetManagedObjects')).length, 2);
});

test('without UDisks2: sysfs alone, and smartctl says it needs root (once an hour)', async () => {
  const { run, calls } = replay(HOST.runs, {
    GetManagedObjects: { code: 1, stderr: 'Call failed: The name org.freedesktop.UDisks2 was not provided by any .service files' },
    smartctl: { code: 2, stdout: fixture('smartctl-nvme-denied-host.json') },
  });
  const memo = emptyMemo();
  const state = memoryState();
  const data = await readSource(OPTIONS, { now: HOST.now, signal }, { run, fs: hostFs(), platform: 'linux', state, memo });
  assert.deepEqual(data.disks.map((d) => [d.dev, d.temp, d.smart.via, d.smart.note, d.used]), [
    ['nvme0n1', 55, 'none', 'denied', undefined],
    ['nvme1n1', 46, 'none', 'denied', undefined],
  ]);
  assert.deepEqual(data.readers.map((r) => `${r.reader}:${r.state}`), ['sysfs:ok', 'udisks:off', 'smartctl:denied', 'journal:ok']);
  await readSource(OPTIONS, { now: HOST.now + 60_000, signal }, { run, fs: hostFs(), platform: 'linux', state, memo });
  assert.equal(calls.filter((c) => c.startsWith('smartctl')).length, 2);
  // No smartctl at all: said once, not asked again.
  const none = replay(HOST.runs, { GetManagedObjects: { code: 1, stderr: 'was not provided by any .service files' }, smartctl: enoent('smartctl') });
  const d2 = await readSource(OPTIONS, { now: HOST.now, signal }, { run: none.run, fs: hostFs(), platform: 'linux', state: memoryState(), memo: emptyMemo() });
  assert.equal(d2.disks[0]!.smart.note, 'missing');
});

test('macOS and Windows: not supported yet, nothing run', async () => {
  const { run, calls } = replay([]);
  const data = await readSource(OPTIONS, { now: HOST.now, signal }, { run, fs: mapFs({}), platform: 'darwin', state: memoryState(), memo: emptyMemo() });
  assert.deepEqual(calls, []);
  assert.equal(data.platform, 'darwin');
  assert.match(data.readers[0]!.message!, /not supported yet on darwin/);
});

test('alerts: a disk too hot, new AER errors, a kernel timeout; none when full-screen alerts are off', async () => {
  const hot = (await readHost({ tempAlert: 50 })).data;
  const [a] = sourceAlerts(drivesSource, { data: hot, options: { ...OPTIONS, tempAlert: 50 }, now: HOST.now });
  assert.equal(a!.level, 'critical');
  assert.deepEqual(a!.title, { en: '/ · /datos is too hot: 55 °C', es: '/ · /datos, demasiado caliente: 55 °C', de: '/ · /datos ist zu heiß: 55 °C', 'zh-Hans': '/ · /datos 严重过热：55 °C', 'zh-Hant': '/ · /datos 嚴重過熱：55 °C' });
  assert.equal((a!.text as Record<string, string>).en, 'Over its critical limit, 50 °C');
  assert.deepEqual(diskAlerts({ ...hot, fullScreen: false }), []);

  const withAer: DisksData = { ...hot, findings: [{ id: 'aer-cor-x-b-4', level: 'warn', code: 'aer', disk: hot.disks[0]!.id, what: 'cor', value: 5 }, { id: 'k', level: 'warn', code: 'kernel', disk: hot.disks[0]!.id, what: 'timeout', value: 3, at: Date.parse('2026-11-30T10:42:00') }] };
  const [aer, kernel] = diskAlerts(withAer);
  assert.equal((aer!.text as Record<string, string>).en, '5 correctable errors (AER) this boot');
  assert.equal((aer!.text as Record<string, string>).es, '5 errores corregibles (AER) en este arranque');
  assert.equal((kernel!.title as Record<string, string>).en, '/ · /datos: the kernel saw an I/O timeout');
  assert.equal((kernel!.text as Record<string, string>).en, '3 NVMe errors this boot, the last at 10:42');
});

test('alerts: back after a drop, with when it went and when it came back', () => {
  const at = Date.parse('2026-11-16T05:17:51');
  const back = Date.parse('2026-11-16T10:27:01');
  const data = { ...readHostSync(), findings: [{ id: 'drop-x', level: 'warn' as const, code: 'drop' as const, at, back, what: 'nvme' }] };
  const [a] = diskAlerts(data);
  assert.equal((a!.title as Record<string, string>).en, 'It stopped without shutting down');
  assert.equal((a!.text as Record<string, string>).en, 'Last sign of life at 05:17, after NVMe errors; back at 10:27');
  assert.equal(a!.expiresAt, back + 12 * 3600_000);
});

test('the state is written at once when something that alerts changes, not on every read', async () => {
  const { run } = replay(HOST.runs);
  const state = memoryState();
  const memo = emptyMemo();
  await readSource(OPTIONS, { now: HOST.now, signal }, { run, fs: hostFs(), platform: 'linux', state, memo });
  const first = state.saves;
  assert.ok(first >= 1);
  await readSource(OPTIONS, { now: HOST.now + 60_000, signal }, { run, fs: hostFs(), platform: 'linux', state, memo });
  assert.equal(state.saves, first);
});

function readHostSync(): DisksData {
  return { at: HOST.now, platform: 'linux', disks: [], drops: { state: 'ok', boots: [], drops: [], events: [] }, kernel: { params: [] }, readers: [], findings: [], tempWarn: 0, tempAlert: 0, wearWarn: 80, wearAlert: 95, fullScreen: true };
}
