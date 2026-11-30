/**
 * Sample data for the gallery, the editor and the tests: a believable
 * machine with two NVMe drives and a SATA hard disk; the second NVMe drive
 * is the one in trouble (correctable PCIe errors this boot, warm, two drops
 * in the last weeks), the others are fine.
 */
import { HISTORY_STEP_MS } from './state.ts';
import type { Boot, Disk, DisksData, History } from './types.ts';

const H = 3600_000;
const D = 24 * H;

/** A day of readings ending at `now`: a daily wave around `mid`, ending at `last`. */
function day(now: number, last: number, swing: number, seed: number): History {
  const n = (24 * H) / HISTORY_STEP_MS;
  const t0 = Math.floor(now / HISTORY_STEP_MS) * HISTORY_STEP_MS - (n - 1) * HISTORY_STEP_MS;
  const wave = (i: number) => Math.sin(((i + seed) / n) * Math.PI * 4) + 0.6 * Math.sin((i + seed * 3) / 5) * Math.sin(i / 37);
  const end = wave(n - 1);
  return { t0, stepMs: HISTORY_STEP_MS, temp: Array.from({ length: n }, (_, i) => Math.round(last + swing * (wave(i) - end))) };
}

const NAMES: Record<string, { system: string; games: string; backup: string }> = {
  en: { system: 'System', games: 'Games', backup: 'Backups' },
  es: { system: 'Sistema', games: 'Juegos', backup: 'Copias' },
  de: { system: 'System', games: 'Spiele', backup: 'Backups' },
  'zh-Hans': { system: '系统盘', games: '游戏盘', backup: '备份盘' },
  'zh-Hant': { system: '系統碟', games: '遊戲碟', backup: '備份碟' },
};

export function namesFor(locale: string) {
  const l = locale.toLowerCase();
  if (l.startsWith('zh')) return /hant|tw|hk|mo/.test(l) ? NAMES['zh-Hant']! : NAMES['zh-Hans']!;
  return NAMES[l.split('-')[0]!] ?? NAMES.en!;
}

export function demoData(now: number, locale = 'en'): DisksData {
  const n = namesFor(locale);
  const boot = 'b0'.padEnd(32, '0');
  const system: Disk = {
    id: 'Samsung SSD 990 PRO 2TB#7K3D',
    name: n.system,
    model: 'Samsung SSD 990 PRO 2TB',
    firmware: '4B2QJXD7',
    serialTail: '7K3D',
    kind: 'nvme',
    dev: 'nvme0n1',
    ctrl: 'nvme0',
    mounts: ['/'],
    sizeBytes: 2_000_398_934_016,
    temp: 41,
    tempWarn: 82,
    tempCrit: 85,
    used: 3,
    spare: 100,
    spareThreshold: 10,
    writtenBytes: 38.4e12,
    readBytes: 51.2e12,
    powerOnHours: 6120,
    powerCycles: 812,
    unsafeShutdowns: 31,
    mediaErrors: 0,
    errorLogEntries: 0,
    criticalWarning: [],
    warnTempMinutes: 0,
    critTempMinutes: 0,
    smart: { via: 'udisks', at: now - 4 * 60_000 },
    pcie: { address: '0000:01:00.0', port: '0000:00:01.0', gts: 16, maxGts: 16, width: 4, maxWidth: 4, aer: { cor: 0, nonfatal: 0, fatal: 0 }, aerByOs: true, aspm: { l1: true, l1_1: true, l1_2: true, clkpm: true } },
    apstUs: 100000,
    state: 'live',
    history: day(now, 41, 3, 4),
    level: 'ok',
    problems: [],
  };
  const games: Disk = {
    id: 'WD_BLACK SN850X 1000GB#2210',
    name: n.games,
    model: 'WD_BLACK SN850X 1000GB',
    firmware: '620361WD',
    serialTail: '2210',
    kind: 'nvme',
    dev: 'nvme1n1',
    ctrl: 'nvme1',
    mounts: ['/home'],
    sizeBytes: 1_000_204_886_016,
    temp: 71,
    tempWarn: 70,
    tempCrit: 88,
    used: 14,
    spare: 100,
    spareThreshold: 10,
    writtenBytes: 151.7e12,
    readBytes: 96.0e12,
    powerOnHours: 9874,
    powerCycles: 1460,
    unsafeShutdowns: 212,
    mediaErrors: 0,
    errorLogEntries: 3,
    criticalWarning: [],
    warnTempMinutes: 37,
    critTempMinutes: 0,
    smart: { via: 'udisks', at: now - 4 * 60_000 },
    pcie: { address: '0000:04:00.0', port: '0000:00:06.0', gts: 16, maxGts: 16, width: 4, maxWidth: 4, aer: { cor: 7, nonfatal: 0, fatal: 0 }, aerByOs: true, aspm: { l1: false, l1_1: false, l1_2: false, clkpm: false } },
    apstUs: 0,
    state: 'live',
    history: day(now, 71, 6, 40),
    kernelErrors: 2,
    level: 'warn',
    problems: [
      { code: 'temp', level: 'warn', value: 71, limit: 70 },
      { code: 'aer', level: 'warn', value: 7 },
      { code: 'kernel', level: 'warn', value: 2 },
    ],
  };
  const backup: Disk = {
    id: 'ST4000VN008-2DR166#8XQK',
    name: n.backup,
    model: 'ST4000VN008-2DR166',
    firmware: 'SC60',
    serialTail: '8XQK',
    kind: 'ata',
    dev: 'sda',
    mounts: ['/srv/backup'],
    sizeBytes: 4_000_787_030_016,
    temp: 36,
    tempWarn: 60,
    tempCrit: 70,
    powerOnHours: 31_204,
    powerCycles: 288,
    unsafeShutdowns: 41,
    reallocated: 0,
    pending: 0,
    crcErrors: 0,
    smart: { via: 'udisks', at: now - 4 * 60_000 },
    history: day(now, 36, 1.5, 90),
    level: 'ok',
    problems: [],
  };
  // Boots of the last two months: weekly restarts, and two that just stopped.
  const boots: Boot[] = [];
  const unclean = new Set([3, 7]);
  let t = now - 58 * D;
  for (let i = 0; i < 9; i++) {
    const len = i === 8 ? now - t : (i === 7 ? 9.3 : 6.1) * D;
    boots.push({ id: `b${i + 1}`.padEnd(32, String(i)), first: t, last: t + len, end: i === 8 ? 'running' : unclean.has(i) ? 'unclean' : 'clean' });
    t += len + (unclean.has(i) ? 5.2 * H : 90_000);
  }
  boots[boots.length - 1]!.id = boot;
  const drops = boots.flatMap((b, i) => (b.end === 'unclean' ? [{ boot: b.id, at: b.last, back: boots[i + 1]!.first, nvme: i === 7 }] : []));
  const last = drops[drops.length - 1]!;
  return {
    at: now,
    platform: 'linux',
    disks: [system, games, backup],
    drops: {
      state: 'ok',
      boots,
      drops,
      since: last.back,
      bootAt: boots[boots.length - 1]!.first,
      events: [
        { at: last.at - 4 * 60_000, boot: boots[7]!.id, kind: 'timeout', dev: 'nvme1', text: 'I/O tag 512 (5200) opcode 0x1 (Write) QID 3 timeout, aborting' },
        { at: last.at - 3 * 60_000, boot: boots[7]!.id, kind: 'down', dev: 'nvme1', text: 'controller is down; will reset: CSTS=0xffffffff, PCI_STATUS=0xffff' },
        { at: last.at - 3 * 60_000, boot: boots[7]!.id, kind: 'power', dev: 'nvme1', text: 'Does your device have a faulty power saving mode enabled?' },
        { at: now - 3 * H, boot, kind: 'timeout', dev: 'nvme1', text: 'I/O tag 87 (1057) opcode 0x2 (Read) QID 7 timeout, aborting' },
        { at: now - 3 * H + 30_000, boot, kind: 'reset', dev: 'nvme1', text: 'I/O tag 87 (1057) opcode 0x2 (Read) QID 7 timeout, reset controller' },
      ],
    },
    kernel: { apstDefaultUs: 100000, aspmPolicy: 'default', params: [] },
    readers: [
      { reader: 'sysfs', state: 'ok' },
      { reader: 'udisks', state: 'ok' },
      { reader: 'journal', state: 'ok' },
    ],
    findings: [],
    tempWarn: 0,
    tempAlert: 0,
    wearWarn: 80,
    wearAlert: 95,
    fullScreen: true,
  };
}
