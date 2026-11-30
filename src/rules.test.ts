import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diskFindings, dropFinding, kernelOf, problemsOf, tempLimits, worst, type Thresholds } from './rules.ts';
import type { DiskMemory } from './state.ts';
import type { Disk, Drops, KernelEvent } from './types.ts';

const T: Thresholds = { tempWarn: 0, tempAlert: 0, wearWarn: 80, wearAlert: 95 };
const NOW = Date.parse('2026-11-30T10:00:00Z');
const disk = (o: Partial<Disk> = {}): Disk => ({ id: 'SN850#00A1', name: '', model: 'WDS500G1X0E-00AFY0', kind: 'nvme', ctrl: 'nvme0', mounts: ['/'], smart: { via: 'udisks' }, level: 'ok', problems: [], tempWarn: 84, tempCrit: 88, ...o });
const codes = (d: Disk, k: KernelEvent[] = []) => problemsOf(d, T, k).map((p) => `${p.code}:${p.level}`);

test("temperature limits: the drive's own, the user's when set, a fallback when the drive says none", () => {
  assert.deepEqual(tempLimits(disk(), T), { warn: 84, alert: 88 });
  assert.deepEqual(tempLimits(disk(), { ...T, tempWarn: 60, tempAlert: 70 }), { warn: 60, alert: 70 });
  assert.deepEqual(tempLimits(disk({ tempWarn: undefined, tempCrit: undefined }), T), { warn: 70, alert: 80 });
  // A warning above the alert is brought down to it.
  assert.deepEqual(tempLimits(disk(), { ...T, tempAlert: 75 }), { warn: 75, alert: 75 });
});

test('problems and the colour of a card', () => {
  assert.deepEqual(codes(disk({ temp: 55, used: 1, spare: 100, spareThreshold: 10, mediaErrors: 0 })), []);
  assert.deepEqual(codes(disk({ temp: 85 })), ['temp:warn']);
  assert.deepEqual(codes(disk({ temp: 90 })), ['temp:alert']);
  assert.deepEqual(codes(disk({ used: 82 })), ['wear:warn']);
  assert.deepEqual(codes(disk({ spare: 9, spareThreshold: 10 })), ['spare:alert']);
  assert.deepEqual(codes(disk({ mediaErrors: 3 })), ['media:warn']);
  assert.deepEqual(codes(disk({ criticalWarning: ['temperature'] })), []);
  assert.deepEqual(codes(disk({ criticalWarning: ['degraded'] })), ['critical:alert']);
  assert.deepEqual(codes(disk({ state: 'resetting' })), ['state:alert']);
  assert.deepEqual(codes(disk({ kind: 'ata', reallocated: 8, pending: 0 })), ['sectors:warn']);
  assert.deepEqual(codes(disk({ kind: 'ata', smartFailing: true, reallocated: 8, pending: 2 })), ['failing:alert', 'sectors:alert']);
  assert.deepEqual(codes(disk({ pcie: { address: '0000:01:00.0', aer: { cor: 3, nonfatal: 0, fatal: 0 }, width: 2, maxWidth: 4 } })), ['aer:warn', 'link:warn']);
  assert.deepEqual(codes(disk({ pcie: { address: '0000:01:00.0', aer: { cor: 0, nonfatal: 0, fatal: 1 } } })), ['aer:alert']);
  const k: KernelEvent[] = [{ at: NOW, boot: 'b', kind: 'timeout', dev: 'nvme0', text: '' }];
  assert.deepEqual(codes(disk(), k), ['kernel:warn']);
  assert.deepEqual(codes(disk(), [...k, { at: NOW, boot: 'b', kind: 'down', dev: 'nvme0', text: '' }]), ['kernel:alert']);
  assert.equal(worst(['ok', 'warn', 'ok']), 'warn');
  assert.equal(worst(['warn', 'alert']), 'alert');
});

test("the kernel's errors of this boot, by controller name or PCI address; power hints don't count", () => {
  const ev: KernelEvent[] = [
    { at: 1, boot: 'old', kind: 'timeout', dev: 'nvme0', text: '' },
    { at: 2, boot: 'now', kind: 'aer', dev: '0000:01:00.0', text: '' },
    { at: 3, boot: 'now', kind: 'timeout', dev: 'nvme1', text: '' },
    { at: 4, boot: 'now', kind: 'power', dev: 'nvme0', text: '' },
  ];
  assert.deepEqual(kernelOf(disk({ pcie: { address: '0000:01:00.0' } }), ev, 'now').map((e) => e.at), [2]);
});

test('alerts only for what gets worse: old media errors no, new ones yes', () => {
  const mem: DiskMemory = { seen: NOW };
  assert.deepEqual(diskFindings(disk({ mediaErrors: 5 }), mem, T, [], 'b', NOW), []);
  assert.equal(mem.mediaFirst, 5);
  const [f] = diskFindings(disk({ mediaErrors: 7 }), mem, T, [], 'b', NOW);
  assert.deepEqual([f!.id, f!.level, f!.value], ['media-SN850#00A1-7', 'critical', 2]);
});

test('a hot episode is one alert, worse when it crosses the critical limit, over once it cools 3° under', () => {
  const mem: DiskMemory = { seen: NOW };
  const a = diskFindings(disk({ temp: 85 }), mem, T, [], 'b', NOW);
  const b = diskFindings(disk({ temp: 84 }), mem, T, [], 'b', NOW + 60_000);
  assert.equal(a[0]!.id, b[0]!.id);
  assert.equal(a[0]!.level, 'warn');
  const c = diskFindings(disk({ temp: 89 }), mem, T, [], 'b', NOW + 120_000);
  assert.equal(c[0]!.level, 'critical');
  assert.notEqual(c[0]!.id, a[0]!.id);
  // 82 is under the limit but within the margin: still the same episode, no alert.
  assert.deepEqual(diskFindings(disk({ temp: 82 }), mem, T, [], 'b', NOW + 180_000), []);
  assert.equal(mem.hotSince, NOW);
  diskFindings(disk({ temp: 80 }), mem, T, [], 'b', NOW + 240_000);
  assert.equal(mem.hotSince, undefined);
});

test('AER: fatal each time, correctable and uncorrectable at 1, 2, 4, 8…; spare and drive warnings', () => {
  const ids = (cor: number) => diskFindings(disk({ pcie: { address: 'a', aer: { cor, nonfatal: 0, fatal: 0 } } }), { seen: NOW }, T, [], 'b', NOW).map((f) => f.id);
  assert.deepEqual(ids(1), ['aer-cor-SN850#00A1-b-1']);
  assert.deepEqual(ids(3), ['aer-cor-SN850#00A1-b-2']);
  assert.deepEqual(ids(5), ['aer-cor-SN850#00A1-b-4']);
  assert.deepEqual(ids(0), []);
  const f = diskFindings(disk({ spare: 5, spareThreshold: 10, criticalWarning: ['spare', 'readonly'] }), { seen: NOW }, T, [], 'b', NOW);
  assert.deepEqual(f.map((x) => [x.code, x.level]), [['spare', 'critical'], ['critical', 'critical']]);
  assert.equal(f[1]!.what, 'readonly');
});

test('a kernel timeout this boot: one alert, the latest one, new when there is another', () => {
  const k: KernelEvent[] = [{ at: NOW - 5000, boot: 'b', kind: 'timeout', dev: 'nvme0', text: '' }];
  const [a] = diskFindings(disk(), { seen: NOW }, T, k, 'b', NOW);
  assert.deepEqual([a!.code, a!.what, a!.level, a!.id], ['kernel', 'timeout', 'warn', `kernel-SN850#00A1-b-${NOW - 5000}`]);
  const [b] = diskFindings(disk(), { seen: NOW }, T, [...k, { at: NOW, boot: 'b', kind: 'removed', dev: 'nvme0', text: '' }], 'b', NOW);
  assert.equal(b!.level, 'critical');
});

test('a drop just before this boot is news for twelve hours; an older one is history', () => {
  const drops: Drops = { state: 'ok', boots: [], events: [], bootAt: NOW - 3600_000, drops: [{ boot: 'x', at: NOW - 6 * 3600_000, back: NOW - 3600_000, nvme: true }] };
  assert.deepEqual(dropFinding(drops, NOW), { id: 'drop-x', level: 'warn', code: 'drop', at: NOW - 6 * 3600_000, back: NOW - 3600_000, what: 'nvme' });
  assert.equal(dropFinding(drops, NOW + 12 * 3600_000), undefined);
  assert.equal(dropFinding({ ...drops, bootAt: NOW - 600_000 }, NOW), undefined);
  assert.equal(dropFinding({ ...drops, drops: [] }, NOW), undefined);
});
