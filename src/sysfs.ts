/**
 * What Linux says about the drives in sysfs, readable by anyone: each NVMe
 * controller (model, state, temperature from its hwmon, APST limit), its PCIe
 * link (speed and width, AER counters, ASPM), SATA drives' temperature
 * (drivetemp), and how the kernel was told to manage power. Only reads; the
 * files that would change something (`reset_controller`, `link/*` writes)
 * are never touched.
 */
import type { Fs } from './run.ts';
import type { KernelPower, Pcie } from './types.ts';

/** The folders and files read, as `permissions.files` declares them. */
export const SYSFS_PATHS = [
  '/sys/class/nvme',
  '/sys/class/hwmon',
  '/sys/block',
  '/sys/bus/pci/devices',
  '/sys/bus/pci_express/devices',
  '/sys/module/nvme_core/parameters',
  '/sys/module/pcie_aspm/parameters',
  '/proc/cmdline',
  '/proc/sys/kernel/random/boot_id',
];

const trim = (s: string | undefined) => (s ?? '').trim();
const int = (s: string | undefined): number | undefined => {
  const n = Number.parseInt(trim(s), 10);
  return Number.isFinite(n) ? n : undefined;
};
/** hwmon's millidegrees → °C, rounded. */
const milli = (s: string | undefined): number | undefined => {
  const n = int(s);
  return n === undefined ? undefined : Math.round(n / 1000);
};
/** `16.0 GT/s PCIe` → 16; "Unknown" → undefined. */
export const gts = (s: string | undefined): number | undefined => {
  const m = /([\d.]+)\s*GT\/s/.exec(trim(s));
  return m ? Number(m[1]) : undefined;
};
/** `TOTAL_ERR_COR 3` out of an `aer_dev_*` file. */
export function aerTotal(text: string | undefined): number | undefined {
  const m = /^TOTAL_ERR_\w+\s+(\d+)/m.exec(text ?? '');
  return m ? Number(m[1]) : undefined;
}
const PCI_ADDR = /^[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$/;

/** The temperature and limits of a hwmon folder (temp1: NVMe's Composite, drivetemp's only one). */
async function hwmonTemp(fs: Fs, dir: string): Promise<{ temp?: number; max?: number; crit?: number }> {
  const [t, max, crit] = await Promise.all([fs.read(`${dir}/temp1_input`), fs.read(`${dir}/temp1_max`), fs.read(`${dir}/temp1_crit`)]);
  const out: { temp?: number; max?: number; crit?: number } = {};
  const v = milli(t);
  // -273 °C and 65 °C sentinels some firmwares report: only plausible readings.
  if (v !== undefined && v > -40 && v < 150) out.temp = v;
  const m = milli(max);
  if (m !== undefined && m > 0 && m < 150) out.max = m;
  const c = milli(crit);
  if (c !== undefined && c > 0 && c < 150) out.crit = c;
  return out;
}

/** The PCIe link of the device at `address`, and the port above it. */
export async function pcieOf(fs: Fs, address: string): Promise<Pcie> {
  const d = `/sys/bus/pci/devices/${address}`;
  const [cur, max, cw, mw, cor, nonfatal, fatal, target] = await Promise.all([
    fs.read(`${d}/current_link_speed`),
    fs.read(`${d}/max_link_speed`),
    fs.read(`${d}/current_link_width`),
    fs.read(`${d}/max_link_width`),
    fs.read(`${d}/aer_dev_correctable`),
    fs.read(`${d}/aer_dev_nonfatal`),
    fs.read(`${d}/aer_dev_fatal`),
    fs.link(d),
  ]);
  const p: Pcie = { address };
  const g = gts(cur);
  if (g !== undefined) p.gts = g;
  const mg = gts(max);
  if (mg !== undefined) p.maxGts = mg;
  const w = int(cw);
  if (w) p.width = w;
  const m = int(mw);
  if (m) p.maxWidth = m;
  const c = aerTotal(cor);
  const n = aerTotal(nonfatal);
  const f = aerTotal(fatal);
  if (c !== undefined || n !== undefined || f !== undefined) p.aer = { cor: c ?? 0, nonfatal: n ?? 0, fatal: f ?? 0 };
  // ../../../devices/pci0000:00/0000:00:06.0/0000:01:00.0: the root port is the first address of the chain.
  const chain = (target ?? '').split('/').filter((s) => PCI_ADDR.test(s));
  const root = chain.length >= 2 ? chain[0] : undefined;
  if (chain.length >= 2) p.port = chain[chain.length - 2];
  if (root) {
    const services = await fs.list('/sys/bus/pci_express/devices');
    // Port services are named <port>:pcie0XY; 002 is AER. None listed at all: the folder can't be read, so unknown.
    if (services.length) p.aerByOs = services.includes(`${root}:pcie002`);
  }
  const link = `${d}/link`;
  const files = await fs.list(link);
  if (files.length) {
    const on = async (f: string) => (files.includes(f) ? trim(await fs.read(`${link}/${f}`)) === '1' : undefined);
    const [l0s, l1, l1_1, l1_2, clkpm] = await Promise.all([on('l0s_aspm'), on('l1_aspm'), on('l1_1_aspm'), on('l1_2_aspm'), on('clkpm')]);
    const a: NonNullable<Pcie['aspm']> = {};
    if (l0s !== undefined) a.l0s = l0s;
    if (l1 !== undefined) a.l1 = l1;
    if (l1_1 !== undefined) a.l1_1 = l1_1;
    if (l1_2 !== undefined) a.l1_2 = l1_2;
    if (clkpm !== undefined) a.clkpm = clkpm;
    p.aspm = a;
  }
  return p;
}

/** One NVMe controller as sysfs has it. */
export interface SysNvme {
  ctrl: string;
  model: string;
  firmware: string;
  serial: string;
  state: string;
  transport: string;
  /** Its namespaces' block devices (`nvme0n1`). */
  namespaces: string[];
  temp?: number;
  tempMax?: number;
  tempCrit?: number;
  apstUs?: number;
  pcie?: Pcie;
}

export async function nvmeControllers(fs: Fs): Promise<SysNvme[]> {
  const out: SysNvme[] = [];
  for (const ctrl of (await fs.list('/sys/class/nvme')).filter((n) => /^nvme\d+$/.test(n))) {
    const d = `/sys/class/nvme/${ctrl}`;
    const entries = await fs.list(d);
    const [model, firmware, serial, state, transport, address, qos] = await Promise.all(
      ['model', 'firmware_rev', 'serial', 'state', 'transport', 'address', 'power/pm_qos_latency_tolerance_us'].map((f) => fs.read(`${d}/${f}`)),
    );
    const c: SysNvme = {
      ctrl,
      model: trim(model),
      firmware: trim(firmware),
      serial: trim(serial),
      state: trim(state),
      transport: trim(transport),
      namespaces: entries.filter((e) => new RegExp(`^${ctrl}n\\d+$`).test(e)),
    };
    // A multipath namespace hangs off the subsystem (nvme0c0n1 → nvme0n1): fall back to the usual name.
    if (!c.namespaces.length) c.namespaces = entries.filter((e) => /^nvme\d+c\d+n\d+$/.test(e)).map((e) => e.replace(/c\d+n/, 'n'));
    const hw = entries.find((e) => /^hwmon\d+$/.test(e));
    if (hw) {
      const t = await hwmonTemp(fs, `${d}/${hw}`);
      if (t.temp !== undefined) c.temp = t.temp;
      if (t.max !== undefined) c.tempMax = t.max;
      if (t.crit !== undefined) c.tempCrit = t.crit;
    }
    const q = int(qos);
    if (q !== undefined && q >= 0) c.apstUs = q;
    const addr = trim(address);
    if (c.transport === 'pcie' && PCI_ADDR.test(addr)) c.pcie = await pcieOf(fs, addr);
    out.push(c);
  }
  return out;
}

/** SATA and SAS disks (`/sys/block/sd*`) with the temperature of their drivetemp hwmon, when the module is loaded. */
export interface SysAta {
  dev: string;
  model: string;
  vendor: string;
  sizeBytes: number;
  removable: boolean;
  temp?: number;
  tempMax?: number;
  tempCrit?: number;
}

export async function ataDisks(fs: Fs): Promise<SysAta[]> {
  const devs = (await fs.list('/sys/block')).filter((n) => /^(sd[a-z]+|hd[a-z]+)$/.test(n));
  if (!devs.length) return [];
  // drivetemp hwmons, by the SCSI address their device link ends in (3:0:0:0).
  const temps = new Map<string, string>();
  for (const h of await fs.list('/sys/class/hwmon')) {
    if (trim(await fs.read(`/sys/class/hwmon/${h}/name`)) !== 'drivetemp') continue;
    const l = await fs.link(`/sys/class/hwmon/${h}/device`);
    if (l) temps.set(l.split('/').pop()!, `/sys/class/hwmon/${h}`);
  }
  const out: SysAta[] = [];
  for (const dev of devs) {
    const d = `/sys/block/${dev}`;
    const [model, vendor, size, removable, link] = await Promise.all([fs.read(`${d}/device/model`), fs.read(`${d}/device/vendor`), fs.read(`${d}/size`), fs.read(`${d}/removable`), fs.link(`${d}/device`)]);
    const a: SysAta = { dev, model: trim(model), vendor: trim(vendor), sizeBytes: (int(size) ?? 0) * 512, removable: trim(removable) === '1' };
    if (a.sizeBytes <= 0) continue;
    const hw = link ? temps.get(link.split('/').pop()!) : undefined;
    if (hw) {
      const t = await hwmonTemp(fs, hw);
      if (t.temp !== undefined) a.temp = t.temp;
      if (t.max !== undefined) a.tempMax = t.max;
      if (t.crit !== undefined) a.tempCrit = t.crit;
    }
    out.push(a);
  }
  return out;
}

/** The boot parameters about NVMe and PCIe power management. */
const POWER_PARAM = /^(nvme_core\.default_ps_max_latency_us|nvme\.noacpi|pcie_aspm(\.policy)?|pcie_port_pm|pcie_aspm_policy)=/;

export async function kernelPower(fs: Fs): Promise<KernelPower> {
  const [apst, policy, cmdline] = await Promise.all([fs.read('/sys/module/nvme_core/parameters/default_ps_max_latency_us'), fs.read('/sys/module/pcie_aspm/parameters/policy'), fs.read('/proc/cmdline')]);
  const k: KernelPower = { params: trim(cmdline).split(/\s+/).filter((p) => POWER_PARAM.test(p)) };
  const a = int(apst);
  if (a !== undefined) k.apstDefaultUs = a;
  const m = /\[(\w+)\]/.exec(policy ?? '');
  if (m) k.aspmPolicy = m[1];
  return k;
}

/** This boot's id, as the journal writes it (no dashes). */
export async function bootId(fs: Fs): Promise<string | undefined> {
  const b = trim(await fs.read('/proc/sys/kernel/random/boot_id')).replace(/-/g, '');
  return b || undefined;
}
