/**
 * UDisks2 over D-Bus, with `busctl --json=short` (systemd 240 or newer): the
 * way an ordinary user reads SMART on most Linux desktops. udisksd runs as
 * root, reads every drive's SMART data itself every ten minutes and gives it
 * to anyone on the system bus: no sudo, no group, no udev rule.
 *
 * - `GetManagedObjects` on /org/freedesktop/UDisks2: every drive (model,
 *   serial, size, NVMe or ATA), its block devices and where they are mounted,
 *   through LUKS too.
 * - `NVMe.Controller.SmartGetAttributes` / `Drive.Ata.SmartGetAttributes`:
 *   the SMART log udisksd last read. Only these read methods are called:
 *   never `SmartUpdate` (it makes udisksd wake the drive and asks polkit),
 *   never a self-test.
 */
import type { Disk } from './types.ts';

type Variant = { type: string; data: unknown };
type Props = Record<string, Variant>;
type Ifaces = Record<string, Props>;
export type ManagedObjects = Record<string, Ifaces>;

const DRIVE = 'org.freedesktop.UDisks2.Drive';
const NVME = 'org.freedesktop.UDisks2.NVMe.Controller';
const ATA = 'org.freedesktop.UDisks2.Drive.Ata';
const BLOCK = 'org.freedesktop.UDisks2.Block';
const PARTITION = 'org.freedesktop.UDisks2.Partition';
const FS = 'org.freedesktop.UDisks2.Filesystem';

/** `busctl --json=short call … GetManagedObjects` → the objects. */
export function parseManagedObjects(json: string): ManagedObjects {
  const j = JSON.parse(json) as { data?: unknown[] };
  const o = j.data?.[0];
  return o && typeof o === 'object' ? (o as ManagedObjects) : {};
}

const val = (p: Props | undefined, k: string): unknown => p?.[k]?.data;
const str = (p: Props | undefined, k: string): string => {
  const v = val(p, k);
  return typeof v === 'string' ? v.trim() : '';
};
const num = (p: Props | undefined, k: string): number | undefined => {
  const v = val(p, k);
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
};
/** A D-Bus `ay` string (NUL-terminated bytes). */
export const bytesText = (v: unknown): string => (Array.isArray(v) ? Buffer.from((v as number[]).filter((b, i, a) => !(b === 0 && i === a.length - 1))).toString('utf8') : '');
/** Kelvin → °C, rounded; UDisks says 0 when it doesn't know. */
export const kelvin = (k: number | undefined): number | undefined => (k && k > 0 ? Math.round(k - 273.15) : undefined);

/** What UDisks says about one drive, before its SMART attributes. */
export interface UDrive {
  path: string;
  model: string;
  vendor: string;
  firmware: string;
  serial: string;
  size: number;
  kind: Disk['kind'];
  bus: string;
  removable: boolean;
  /** The whole-disk block device's kernel name (`nvme0n1`, `sda`). */
  dev?: string;
  mounts: string[];
  // NVMe controller properties.
  state?: string;
  temp?: number;
  powerOnHours?: number;
  criticalWarning?: string[];
  smartUpdated?: number;
  // ATA properties.
  smartSupported?: boolean;
  smartEnabled?: boolean;
  smartFailing?: boolean;
  badSectors?: number;
  attrsFailing?: number;
}

/** Mount points that say nothing about what a disk holds. */
const QUIET_MOUNT = /^\/(?:boot(?:\/|$)|snap\/|efi(?:\/|$))|^\[SWAP\]$/;

/** The drives worth showing (with a size: an empty card reader is left out), each with its disk device and mounts. */
export function drivesOf(objs: ManagedObjects): UDrive[] {
  const blocks = Object.entries(objs).filter(([, i]) => i[BLOCK]);
  /** The drive a block belongs to, through LUKS (CryptoBackingDevice) when it is a mapping. */
  const driveOf = (path: string, depth = 0): string | undefined => {
    const b = objs[path]?.[BLOCK];
    if (!b || depth > 4) return undefined;
    const d = val(b, 'Drive');
    if (typeof d === 'string' && d !== '/') return d;
    const back = val(b, 'CryptoBackingDevice');
    return typeof back === 'string' && back !== '/' ? driveOf(back, depth + 1) : undefined;
  };
  const out: UDrive[] = [];
  for (const [path, ifaces] of Object.entries(objs)) {
    const d = ifaces[DRIVE];
    if (!d || val(d, 'Optical') === true) continue;
    const size = num(d, 'Size') ?? 0;
    if (size <= 0) continue;
    const nvme = ifaces[NVME];
    const ata = ifaces[ATA];
    const whole = blocks.find(([, i]) => val(i[BLOCK], 'Drive') === path && !i[PARTITION]);
    const mounts = new Set<string>();
    for (const [bp, i] of blocks) {
      if (!i[FS] || driveOf(bp) !== path) continue;
      for (const m of (val(i[FS], 'MountPoints') as unknown[] | undefined) ?? []) {
        const t = bytesText(m);
        if (t && !QUIET_MOUNT.test(t)) mounts.add(t);
      }
    }
    const drive: UDrive = {
      path,
      model: str(d, 'Model') || str(d, 'Vendor') || path.split('/').pop()!,
      vendor: str(d, 'Vendor'),
      firmware: str(d, 'Revision'),
      serial: str(d, 'Serial'),
      size,
      kind: nvme ? 'nvme' : ata ? 'ata' : 'other',
      bus: str(d, 'ConnectionBus'),
      removable: val(d, 'Removable') === true,
      mounts: [...mounts].sort((a, b) => a.length - b.length || a.localeCompare(b)),
    };
    if (whole) drive.dev = bytesText(val(whole[1][BLOCK], 'Device')).replace(/^\/dev\//, '') || undefined;
    if (!drive.dev) delete drive.dev;
    if (nvme) {
      drive.state = str(nvme, 'State') || undefined;
      drive.temp = kelvin(num(nvme, 'SmartTemperature'));
      drive.powerOnHours = num(nvme, 'SmartPowerOnHours');
      const cw = val(nvme, 'SmartCriticalWarning');
      drive.criticalWarning = Array.isArray(cw) ? (cw as unknown[]).filter((x): x is string => typeof x === 'string') : [];
      const up = num(nvme, 'SmartUpdated');
      if (up) drive.smartUpdated = up * 1000;
    }
    if (ata) {
      drive.smartSupported = val(ata, 'SmartSupported') === true;
      drive.smartEnabled = val(ata, 'SmartEnabled') === true;
      drive.smartFailing = val(ata, 'SmartFailing') === true;
      drive.temp = kelvin(num(ata, 'SmartTemperature'));
      const s = num(ata, 'SmartPowerOnSeconds');
      if (s) drive.powerOnHours = Math.round(s / 3600);
      const bad = num(ata, 'SmartNumBadSectors');
      if (bad !== undefined && bad >= 0) drive.badSectors = bad;
      const f = num(ata, 'SmartNumAttributesFailing');
      if (f !== undefined && f >= 0) drive.attrsFailing = f;
      const up = num(ata, 'SmartUpdated');
      if (up) drive.smartUpdated = up * 1000;
    }
    for (const k of Object.keys(drive) as (keyof UDrive)[]) if (drive[k] === undefined) delete drive[k];
    out.push(drive);
  }
  return out.sort((a, b) => (a.dev ?? a.path).localeCompare(b.dev ?? b.path));
}

/** The SMART fields the plugin keeps (a subset of `Disk`). */
export type SmartFields = Pick<
  Disk,
  'temp' | 'tempWarn' | 'tempCrit' | 'warnTempMinutes' | 'critTempMinutes' | 'used' | 'spare' | 'spareThreshold' | 'writtenBytes' | 'readBytes' | 'powerOnHours' | 'powerCycles' | 'unsafeShutdowns' | 'mediaErrors' | 'errorLogEntries' | 'reallocated' | 'pending' | 'crcErrors'
>;

const strip = <T extends object>(o: T): T => {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
};

/** `NVMe.Controller.SmartGetAttributes` (`a{sv}`) → the fields. */
export function parseNvmeSmart(json: string): SmartFields {
  const j = JSON.parse(json) as { data?: unknown[] };
  const a = (j.data?.[0] ?? {}) as Props;
  const n = (k: string) => num(a, k);
  return strip({
    spare: n('avail_spare'),
    spareThreshold: n('spare_thresh'),
    used: n('percent_used'),
    readBytes: n('total_data_read'),
    writtenBytes: n('total_data_written'),
    powerCycles: n('power_cycles'),
    unsafeShutdowns: n('unsafe_shutdowns'),
    mediaErrors: n('media_errors'),
    errorLogEntries: n('num_err_log_entries'),
    tempWarn: kelvin(n('wctemp')),
    tempCrit: kelvin(n('cctemp')),
    warnTempMinutes: n('warning_temp_time'),
    critTempMinutes: n('critical_temp_time'),
  });
}

/** One ATA attribute as UDisks gives it: `(ysqiiixia{sv})`. */
type AtaAttr = [number, string, number, number, number, number, number, number, Record<string, unknown>];

/**
 * `Drive.Ata.SmartGetAttributes` → the fields: reallocated (5), pending
 * (197) and offline-uncorrectable (198) sectors, interface CRC errors (199),
 * power cycles (12), unexpected power losses (174 or 192), LBAs written
 * (241, ×512) and the wear indicators vendors use (177, 202, 231, 233: the
 * normalised value is what is left, so `used` is 100 minus it).
 */
export function parseAtaSmart(json: string): SmartFields {
  const j = JSON.parse(json) as { data?: unknown[] };
  const list = (Array.isArray(j.data?.[0]) ? j.data![0] : []) as AtaAttr[];
  const by = new Map(list.map((a) => [a[0], a]));
  const pretty = (id: number) => {
    const a = by.get(id);
    return a && a[6] >= 0 ? a[6] : undefined;
  };
  const value = (id: number) => {
    const a = by.get(id);
    return a && a[3] >= 0 && a[3] <= 253 ? a[3] : undefined;
  };
  const wearLeft = value(233) ?? value(231) ?? value(202) ?? value(177);
  const lbas = pretty(241);
  const pending = (pretty(197) ?? 0) + (pretty(198) ?? 0);
  return strip({
    reallocated: pretty(5),
    pending: by.has(197) || by.has(198) ? pending : undefined,
    crcErrors: pretty(199),
    powerCycles: pretty(12),
    unsafeShutdowns: pretty(174) ?? pretty(192),
    writtenBytes: lbas !== undefined ? lbas * 512 : undefined,
    used: wearLeft !== undefined ? Math.max(0, 100 - wearLeft) : undefined,
  });
}

/** Why busctl failed, in a word: UDisks is not there, the bus refused us, or something else. */
export function busctlFailure(stderr: string): 'absent' | 'denied' | 'error' {
  if (/ServiceUnknown|was not provided by any|not activatable|Unit udisks2\.service not found|Failed to connect to bus|No such file/i.test(stderr)) return 'absent';
  if (/AccessDenied|Access denied|not authorized|Interactive authentication required/i.test(stderr)) return 'denied';
  return 'error';
}
