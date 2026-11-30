import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSmartctl, criticalWarningNames } from './smartctl.ts';
import { aerTotal, ataDisks, bootId, gts, kernelPower, nvmeControllers } from './sysfs.ts';
import { HOST, fixture, hostFs } from './test-helpers.ts';
import { busctlFailure, drivesOf, kelvin, parseAtaSmart, parseManagedObjects, parseNvmeSmart } from './udisks.ts';
import { mapFs } from './run.ts';

const out = (match: string) => HOST.runs.find((r) => r.args.join(' ').includes(match))!.stdout;

test('UDisks2: the drives of this machine, with their disk device and mounts, through LUKS too', () => {
  const drives = drivesOf(parseManagedObjects(out('GetManagedObjects')));
  // The SD card reader (no card: size 0) is left out.
  assert.deepEqual(drives.map((d) => [d.dev, d.model, d.kind]), [
    ['nvme0n1', 'WDS500G1X0E-00AFY0', 'nvme'],
    ['nvme1n1', 'WDC WDBA3V5000ANC-WRSN', 'nvme'],
  ]);
  const [sn850, old] = drives;
  // / is a partition, /datos a LUKS mapping on another one; /boot/efi says nothing and is left out.
  assert.deepEqual(sn850!.mounts, ['/', '/datos']);
  assert.deepEqual(old!.mounts, ['/run/media/user/fc07c77c-9c94-4e0e-ab46-86b6c62eeb43']);
  assert.equal(sn850!.serial, '0000000000A1');
  assert.equal(sn850!.state, 'live');
  assert.equal(sn850!.temp, 55);
  assert.equal(sn850!.powerOnHours, 1433);
  assert.deepEqual(sn850!.criticalWarning, []);
  assert.equal(sn850!.size, 500107862016);
});

test('UDisks2: NVMe SMART attributes, temperatures from kelvin', () => {
  const f = parseNvmeSmart(out('WDS500G1X0E_00AFY0_0000000000A1'));
  assert.deepEqual(
    { spare: f.spare, thr: f.spareThreshold, used: f.used, media: f.mediaErrors, log: f.errorLogEntries, unsafe: f.unsafeShutdowns, cycles: f.powerCycles, warn: f.tempWarn, crit: f.tempCrit, warnMin: f.warnTempMinutes },
    { spare: 100, thr: 10, used: 1, media: 0, log: 0, unsafe: 212, cycles: 2216, warn: 84, crit: 88, warnMin: 0 },
  );
  assert.ok(f.writtenBytes! > 12e12 && f.writtenBytes! < 13e12);
  assert.equal(kelvin(0), undefined);
  assert.equal(kelvin(328), 55);
});

test('UDisks2: ATA attributes (a sample in UDisks\' format): sectors, CRC, written, unsafe', () => {
  const f = parseAtaSmart(fixture('sample-udisks-ata-smart.json'));
  assert.deepEqual(f, { reallocated: 8, pending: 2, crcErrors: 0, powerCycles: 288, unsafeShutdowns: 41, writtenBytes: 79876543210 * 512 });
});

test('busctl failures: UDisks missing, refused, other', () => {
  assert.equal(busctlFailure('Call failed: The name org.freedesktop.UDisks2 was not provided by any .service files'), 'absent');
  assert.equal(busctlFailure('Call failed: Access denied'), 'denied');
  assert.equal(busctlFailure('Call failed: Timeout was reached'), 'error');
});

test('sysfs: each NVMe controller, its temperature, APST, PCIe link, AER and ASPM', async () => {
  const [n0, n1] = await nvmeControllers(hostFs());
  assert.equal(n0!.ctrl, 'nvme0');
  assert.deepEqual(n0!.namespaces, ['nvme0n1']);
  assert.equal(n0!.temp, 55);
  assert.equal(n0!.tempMax, 84);
  assert.equal(n0!.tempCrit, 88);
  // APST turned off by hand on this one (pm_qos_latency_tolerance_us = 0), on for the other.
  assert.equal(n0!.apstUs, 0);
  assert.equal(n1!.apstUs, 100000);
  assert.deepEqual(n0!.pcie, {
    address: '0000:01:00.0',
    gts: 16,
    maxGts: 16,
    width: 4,
    maxWidth: 4,
    aer: { cor: 0, nonfatal: 0, fatal: 0 },
    port: '0000:00:06.0',
    // The firmware kept AER ("_OSC: platform does not support [AER]"): no 0000:00:06.0:pcie002.
    aerByOs: false,
    aspm: { l1: false, clkpm: false },
  });
  assert.deepEqual(n1!.pcie?.aspm, { l1: true, l1_2: true, clkpm: true });
  assert.equal(n1!.pcie?.gts, 8);
});

test('sysfs: kernel power settings, boot id; nothing read means nothing invented', async () => {
  assert.deepEqual(await kernelPower(hostFs()), { params: [], apstDefaultUs: 100000, aspmPolicy: 'default' });
  assert.equal((await bootId(hostFs()))?.length, 32);
  assert.deepEqual(await nvmeControllers(mapFs({})), []);
  assert.deepEqual(await ataDisks(mapFs({})), []);
  const fs = mapFs({ '/proc/cmdline': 'BOOT_IMAGE=/vmlinuz ro quiet nvme_core.default_ps_max_latency_us=0 pcie_aspm=off splash' });
  assert.deepEqual((await kernelPower(fs)).params, ['nvme_core.default_ps_max_latency_us=0', 'pcie_aspm=off']);
  assert.equal(gts('8.0 GT/s PCIe'), 8);
  assert.equal(gts('Unknown'), undefined);
  assert.equal(aerTotal('RxErr 2\nBadTLP 1\nTOTAL_ERR_COR 3\n'), 3);
});

test('sysfs: a SATA disk with its drivetemp hwmon', async () => {
  const fs = mapFs({
    '/sys/block/sda/size': '7814037168\n',
    '/sys/block/sda/removable': '0\n',
    '/sys/block/sda/device/model': 'ST4000VN008-2DR1\n',
    '/sys/block/sda/device/vendor': 'ATA     \n',
    '/sys/block/sda/device': { '->': '../../../2:0:0:0' },
    '/sys/block/sdb/size': '0\n',
    '/sys/class/hwmon/hwmon4/name': 'drivetemp\n',
    '/sys/class/hwmon/hwmon4/device': { '->': '../../../2:0:0:0' },
    '/sys/class/hwmon/hwmon4/temp1_input': '36000\n',
    '/sys/class/hwmon/hwmon4/temp1_max': '60000\n',
    '/sys/class/hwmon/hwmon4/temp1_crit': '70000\n',
  });
  const [a, ...rest] = await ataDisks(fs);
  assert.equal(rest.length, 0);
  assert.deepEqual(a, { dev: 'sda', model: 'ST4000VN008-2DR1', vendor: 'ATA', sizeBytes: 7814037168 * 512, removable: false, temp: 36, tempMax: 60, tempCrit: 70 });
});

test('smartctl: refused without root on this machine; a readable NVMe log when it works', () => {
  assert.deepEqual(parseSmartctl(fixture('smartctl-nvme-denied-host.json')), { ok: false, note: 'denied', fields: {} });
  const ok = parseSmartctl(
    JSON.stringify({
      smartctl: { exit_status: 0 },
      smart_status: { passed: true },
      nvme_smart_health_information_log: { critical_warning: 4, temperature: 47, available_spare: 100, available_spare_threshold: 10, percentage_used: 2, data_units_written: 1000, media_errors: 0, power_on_hours: 10, unsafe_shutdowns: 3 },
      nvme_composite_temperature_threshold: { warning: 84, critical: 88 },
    }),
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.fields.writtenBytes, 512_000_000);
  assert.equal(ok.fields.tempWarn, 84);
  assert.deepEqual(criticalWarningNames(ok.criticalWarning!), ['degraded']);
});
