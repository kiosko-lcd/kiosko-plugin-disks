/**
 * smartctl (smartmontools), only for drives UDisks didn't give SMART data
 * for (no udisksd, as on many servers). Opening a drive for SMART needs root
 * on most systems, so this usually ends in "needs root": then the widget says
 * so and the plugin stops asking that drive for an hour. It runs with `-n
 * standby` (a sleeping hard disk is not woken) and `-a` only reads: no
 * self-test, no setting changed.
 */
import type { SmartFields } from './udisks.ts';

export interface SmartctlResult {
  ok: boolean;
  /** Why not: `denied` (needs root), `missing` (not installed), `standby`, or the first message. */
  note?: string;
  fields: SmartFields;
  failing?: boolean;
  criticalWarning?: number;
}

type J = Record<string, any>;

const n = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export function parseSmartctl(json: string): SmartctlResult {
  let j: J;
  try {
    j = JSON.parse(json) as J;
  } catch {
    return { ok: false, note: 'unreadable output', fields: {} };
  }
  const msgs = ((j.smartctl?.messages ?? []) as { string?: string }[]).map((m) => m.string ?? '');
  const status = n(j.smartctl?.exit_status) ?? 0;
  // Bit 1: the device could not be opened; bit 0: the command line was wrong.
  if (status & 3) {
    const all = msgs.join(' ');
    return { ok: false, note: /Permission denied|Operation not permitted/i.test(all) ? 'denied' : /STANDBY|SLEEP/i.test(all) ? 'standby' : (msgs[0] ?? `exit ${status}`).slice(0, 120), fields: {} };
  }
  const f: SmartFields = {};
  const set = <K extends keyof SmartFields>(k: K, v: SmartFields[K] | undefined) => {
    if (v !== undefined) f[k] = v;
  };
  const h = j.nvme_smart_health_information_log as J | undefined;
  if (h) {
    set('temp', n(h.temperature));
    set('spare', n(h.available_spare));
    set('spareThreshold', n(h.available_spare_threshold));
    set('used', n(h.percentage_used));
    const w = n(h.data_units_written);
    if (w !== undefined) f.writtenBytes = w * 512_000;
    const r = n(h.data_units_read);
    if (r !== undefined) f.readBytes = r * 512_000;
    set('powerCycles', n(h.power_cycles));
    set('powerOnHours', n(h.power_on_hours));
    set('unsafeShutdowns', n(h.unsafe_shutdowns));
    set('mediaErrors', n(h.media_errors));
    set('errorLogEntries', n(h.num_err_log_entries));
    set('warnTempMinutes', n(h.warning_temp_time));
    set('critTempMinutes', n(h.critical_comp_time));
    const t = j.nvme_composite_temperature_threshold as J | undefined;
    set('tempWarn', n(t?.warning));
    set('tempCrit', n(t?.critical));
  } else {
    set('temp', n(j.temperature?.current));
    set('powerOnHours', n(j.power_on_time?.hours));
    set('powerCycles', n(j.power_cycle_count));
    const table = ((j.ata_smart_attributes?.table ?? []) as J[]).filter((a) => typeof a.id === 'number');
    const raw = (id: number) => n(table.find((a) => a.id === id)?.raw?.value);
    const value = (id: number) => n(table.find((a) => a.id === id)?.value);
    set('reallocated', raw(5));
    if (table.some((a) => a.id === 197 || a.id === 198)) f.pending = (raw(197) ?? 0) + (raw(198) ?? 0);
    set('crcErrors', raw(199));
    set('unsafeShutdowns', raw(174) ?? raw(192));
    const lbas = raw(241);
    if (lbas !== undefined) f.writtenBytes = lbas * 512;
    const left = value(233) ?? value(231) ?? value(202) ?? value(177);
    if (left !== undefined) f.used = Math.max(0, 100 - left);
  }
  const res: SmartctlResult = { ok: true, fields: f };
  if (typeof j.smart_status?.passed === 'boolean') res.failing = !j.smart_status.passed;
  const cw = n(h?.critical_warning);
  if (cw !== undefined) res.criticalWarning = cw;
  return res;
}

/** The NVMe critical warning byte, in UDisks' words. */
export function criticalWarningNames(byte: number): string[] {
  const names = ['spare', 'temperature', 'degraded', 'readonly', 'volatile_mem', 'pmr_readonly'];
  return names.filter((_, i) => byte & (1 << i));
}
