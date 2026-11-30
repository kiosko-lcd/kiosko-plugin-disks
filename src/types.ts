/** What the plugin knows about each disk, and what the source gives the widgets. */

export type Level = 'ok' | 'warn' | 'alert';

/** Something about a disk worth a colour (see rules.ts). */
export type ProblemCode =
  | 'temp' // over its warning or critical temperature
  | 'wear' // percentage used over wearWarn / wearAlert
  | 'spare' // available spare at or below the drive's threshold
  | 'critical' // the NVMe critical warning bits (spare, degraded, read-only, backup memory)
  | 'media' // media and data integrity errors
  | 'aer' // PCIe AER errors counted this boot
  | 'kernel' // the kernel logged nvme timeouts, resets or I/O errors this boot
  | 'failing' // ATA: SMART says it is failing
  | 'sectors' // ATA: reallocated or pending sectors
  | 'state' // the NVMe controller is not `live` (resetting, dead)
  | 'link'; // the PCIe link runs narrower than it can

export interface Problem {
  code: ProblemCode;
  level: Level;
  value?: number;
  limit?: number;
}

/** The PCIe link of an NVMe controller, from sysfs. */
export interface Pcie {
  /** `0000:01:00.0`. */
  address: string;
  /** The port above it (`0000:00:06.0`), when sysfs says. */
  port?: string;
  /** Link speed in GT/s (16 = PCIe 4.0) and width (lanes), now and at most. */
  gts?: number;
  maxGts?: number;
  width?: number;
  maxWidth?: number;
  /** AER counters of the device since boot (TOTAL_ERR_COR, TOTAL_ERR_NONFATAL, TOTAL_ERR_FATAL). */
  aer?: { cor: number; nonfatal: number; fatal: number };
  /**
   * Linux handles AER on the port above (its `pcie002` service exists). False:
   * the firmware kept AER for itself ("_OSC: platform does not support [AER]"),
   * and the counters stay at 0 whatever happens. Undefined: unknown.
   */
  aerByOs?: boolean;
  /** ASPM and clock power management of the link, as `link/*` says (true = on). */
  aspm?: { l0s?: boolean; l1?: boolean; l1_1?: boolean; l1_2?: boolean; clkpm?: boolean };
}

export interface History {
  /** Start of the first bucket (epoch ms). */
  t0: number;
  stepMs: number;
  temp: (number | null)[];
}

/** Where a disk's SMART data came from, or why there is none. */
export interface SmartFrom {
  via: 'udisks' | 'smartctl' | 'none';
  /** When the data was read by whoever read it (UDisks refreshes it every ten minutes). */
  at?: number;
  /** Why not: `denied` (needs root), `no-udisks`, `unsupported`… */
  note?: string;
}

export interface Disk {
  /** Stable between boots: the model and the end of the serial number (`WDS500G1X0E-00AFY0#4910`). */
  id: string;
  /** The user's name for it, or "". */
  name: string;
  model: string;
  firmware?: string;
  /** The last four characters of the serial number, to tell two alike apart. */
  serialTail?: string;
  kind: 'nvme' | 'ata' | 'other';
  /** The kernel's name of the disk (`nvme0n1`, `sda`) and of the NVMe controller (`nvme0`). */
  dev?: string;
  ctrl?: string;
  /** Where its partitions are mounted (`/`, `/datos`), through LUKS too. */
  mounts: string[];
  sizeBytes?: number;
  /** °C, now. */
  temp?: number;
  /** The drive's own warning and critical temperatures (°C): NVMe WCTEMP / CCTEMP, or hwmon's max / crit. */
  tempWarn?: number;
  tempCrit?: number;
  /** Minutes spent over the warning and the critical temperature, in its whole life. */
  warnTempMinutes?: number;
  critTempMinutes?: number;
  /** Percentage used: the drive's own estimate of its wear (100 = its rated life; it can go past). */
  used?: number;
  /** Available spare and the threshold under which the drive warns, in %. */
  spare?: number;
  spareThreshold?: number;
  writtenBytes?: number;
  readBytes?: number;
  powerOnHours?: number;
  powerCycles?: number;
  unsafeShutdowns?: number;
  /** Media and data integrity errors (NVMe), in its whole life. */
  mediaErrors?: number;
  errorLogEntries?: number;
  /** NVMe critical warnings, UDisks' names: `spare`, `temperature`, `degraded`, `readonly`, `volatile_mem`, `pmr_readonly`. */
  criticalWarning?: string[];
  /** ATA: SMART says it is failing; reallocated and pending sectors; attributes failing now; interface CRC errors. */
  smartFailing?: boolean;
  reallocated?: number;
  pending?: number;
  attrsFailing?: number;
  crcErrors?: number;
  smart: SmartFrom;
  pcie?: Pcie;
  /** The controller's APST latency limit, µs (`power/pm_qos_latency_tolerance_us`): 0 = APST off. */
  apstUs?: number;
  /** The NVMe controller's state (`live`, `resetting`, `connecting`, `deleting`, `dead`). */
  state?: string;
  /** The last hours of its temperature, one value per bucket (null: not read then). */
  history?: History;
  /** Kernel nvme errors logged this boot for this controller. */
  kernelErrors?: number;
  level: Level;
  problems: Problem[];
}

/** One boot of the persistent journal. */
export interface Boot {
  id: string;
  /** First and last entry (epoch ms). */
  first: number;
  last: number;
  /** How it ended: shut down, or it just stopped (a hang, a power cut, the reset button). */
  end: 'clean' | 'unclean' | 'running' | 'unknown';
}

/** Something the kernel said about an NVMe drive or a PCIe link (journal.ts `classify`). */
export type KernelKind = 'timeout' | 'reset' | 'down' | 'removed' | 'ioerror' | 'aer' | 'power';

export interface KernelEvent {
  at: number;
  boot: string;
  kind: KernelKind;
  /** `nvme0`, or the PCI address the line names. */
  dev?: string;
  text: string;
}

/** A boot that ended without shutting down. */
export interface Drop {
  boot: string;
  /** Its last entry in the journal: about when it went. */
  at: number;
  /** When the next boot started. */
  back?: number;
  /** The kernel logged nvme errors in that boot before it ended. */
  nvme: boolean;
}

export interface Drops {
  /** ok; `denied`: the system journal can't be read (not in the adm / systemd-journal group); `volatile`: it keeps no past boots; `off`: no journalctl. */
  state: 'ok' | 'denied' | 'volatile' | 'off' | 'error';
  message?: string;
  boots: Boot[];
  drops: Drop[];
  /** Since when there has been none: when the boot after the last drop started, else the oldest boot in the journal. */
  since?: number;
  /** True when `since` is the oldest boot the journal has (there may have been drops before it). */
  sinceIsOldest?: boolean;
  /** When this boot started. */
  bootAt?: number;
  /** The latest NVMe and PCIe errors the kernel logged, of every boot, oldest first (at most 50). */
  events: KernelEvent[];
}

/** How the kernel is told to manage the power of NVMe drives and PCIe links. */
export interface KernelPower {
  /** nvme_core.default_ps_max_latency_us: 0 = APST off for every drive. */
  apstDefaultUs?: number;
  /** pcie_aspm policy in use (`default`, `performance`, `powersave`, `powersupersave`). */
  aspmPolicy?: string;
  /** The boot parameters about it (`nvme_core.default_ps_max_latency_us=0`, `pcie_aspm=off`, `pcie_port_pm=off`). */
  params: string[];
}

export type ReaderState = 'ok' | 'off' | 'denied' | 'error';

/** How each way of reading went. */
export interface ReaderStatus {
  reader: 'udisks' | 'sysfs' | 'smartctl' | 'journal';
  state: ReaderState;
  message?: string;
}

/** An alert-worthy fact found by the read, with an id that is stable while it is the same event (rules.ts). */
export interface Finding {
  id: string;
  level: 'info' | 'warn' | 'critical';
  code: 'temp' | 'spare' | 'critical' | 'media' | 'aer' | 'kernel' | 'drop' | 'failing' | 'sectors' | 'state';
  disk?: string;
  value?: number;
  limit?: number;
  /** Kernel: the kind; critical: the warnings. */
  what?: string;
  at?: number;
  back?: number;
}

export interface DisksData {
  at: number;
  platform: string;
  disks: Disk[];
  drops: Drops;
  kernel: KernelPower;
  readers: ReaderStatus[];
  findings: Finding[];
  /** The thresholds in use (source options). */
  tempWarn: number;
  tempAlert: number;
  wearWarn: number;
  wearAlert: number;
  fullScreen: boolean;
}
