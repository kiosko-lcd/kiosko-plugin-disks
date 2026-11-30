# kiosko-plugin-disks

Disk health at a glance: temperature, wear, errors and the PCIe link of each drive, and how many days since the computer last stopped without shutting down. Without root, through UDisks2, sysfs and the journal. With a full-screen warning when a disk gets worse.

A plugin for [Kiosko](https://github.com/kiosko-lcd/kiosko), the widget mosaic for small USB LCD panels.

![Disk health](docs/health.png)

## Install

In Kiosko, **Plugins → Install from npm** → `kiosko-plugin-disks`, then restart Kiosko. Or from a terminal:

```sh
npm install --prefix ~/.config/kiosko/plugins kiosko-plugin-disks
```

(macOS: `~/Library/Application Support/Kiosko/plugins`, Windows: `%APPDATA%\Kiosko\plugins`.)

## Requirements

- Linux. Nothing to install on a desktop: UDisks2 (`udisksd`, in every desktop distribution) gives SMART without root, read with `busctl` (systemd 240 or newer); sysfs gives the temperatures and the PCIe links.
- For *Days without a crash*: a persistent systemd journal (the default on most distributions) and a user who can read it: in the `adm` or `systemd-journal` group (Debian and Ubuntu put the first user in `adm`).
- Optional: `smartctl` (smartmontools) for drives UDisks2 does not cover; it usually needs root, and then the widget says so. Windows and macOS: not yet.

## What it does on your machine

- **Runs**: `busctl`, `journalctl`, `smartctl`.
- **Reads**: `/sys/class/nvme`, `/sys/class/hwmon`, `/sys/block`, `/sys/bus/pci/devices`, `/sys/bus/pci_express/devices`, `/sys/module/nvme_core/parameters`, `/sys/module/pcie_aspm/parameters`, `/proc/cmdline`, `/proc/sys/kernel/random/boot_id`.
- **Devices**: udisks2, journald.

## Widgets

### Disk health — `disks/health`

A card per disk: its temperature big against its own limit, wear, spare, errors, data written and the PCIe link, with a coloured dot and its worst problem in words. Read without root.

![Disk health](docs/health.png)

Uses: `disks/drives`.

| Option | Type | Default | |
|---|---|---|---|
| `disks` | list | `[]` | Disks. Which to show, by name, model, device or mount point; !sda leaves one out. Empty: all. |
| `rows` | number | `0` | Rows. 0 = as many as fit. A number shows that many, in rows of a readable size (fewer when the tile is too small for them); the rest are counted in "+N more". |

### Days without a crash — `disks/drops`

How long since the computer last stopped without shutting down (a hang, a drive that fell off the bus, a power cut), from the journal: the last one, how many lately, a line of the boots, and the PCIe link, AER errors, APST and ASPM of each NVMe drive.

![Days without a crash](docs/drops.png)

Uses: `disks/drives`.

| Option | Type | Default | |
|---|---|---|---|
| `lookbackDays` | number | `30` | Days counted. How far back the count and the line of boots go. |
| `showLinks` | boolean | `true` | Show the PCIe link of each NVMe drive |
| `disks` | list | `[]` | Disks. Which to show, by name, model, device or mount point; !sda leaves one out. Empty: all. |

### Disk temperature — `disks/temperature`

Each disk's temperature now and a line of the last hours, with its range and the drive's own limit; the limit's line shows when it gets near.

![Disk temperature](docs/temperature.png)

Uses: `disks/drives`.

| Option | Type | Default | |
|---|---|---|---|
| `disks` | list | `[]` | Disks. Which to show, by name, model, device or mount point; !sda leaves one out. Empty: all. |
| `historyMs` | duration (ms) | `21600000` | Line of the last |

## Data sources

### Disks — `disks/drives`

Each disk's health without root: SMART through UDisks2 (temperature and its limits, wear, spare, data written, errors), each NVMe drive's PCIe link from sysfs (speed, AER errors, ASPM and APST), and from the journal the times the computer stopped without shutting down. Linux for now. Read every 1 min while a widget uses it. Options are set once in Kiosko → Settings → Data sources.

| Option | Type | Default | |
|---|---|---|---|
| `disks` | list | `[]` | Disks. Which to show, by name, model, device (nvme0n1, sda) or mount point (/, /home); !sda leaves one out. Empty: all. |
| `names` | map | `{}` | Names. A name for each disk, by its model and the end of its serial number (as offered) or by device (nvme0): "WDS500G1X0E-00AFY0#4910" → "System". |
| `tempWarn` | number | `0` | Hot at. Amber, and an alert. 0: the drive's own warning temperature (70 °C if it says none). |
| `tempAlert` | number | `0` | Too hot at. Red, and a critical alert. 0: the drive's own critical temperature (80 °C if it says none). |
| `wearWarn` | number | `80` | Worn at. Of its rated life used, as the drive itself estimates it. Amber. |
| `wearAlert` | number | `95` | Worn out at. Red. |
| `showAlerts` | boolean | `true` | Full-screen alert when a disk gets worse. New PCIe or media errors, too hot, spare running out, an NVMe timeout in the kernel log, or the computer back after stopping without shutting down. Once per event. |

## How it reads, without root

Everything is read as the user Kiosko runs as. The plugin never uses sudo,
never writes to `/sys`, never changes a power setting and never starts a
self-test.

| What | From | Needs |
|---|---|---|
| Model, size, where it is mounted (through LUKS too) | UDisks2 over D-Bus: `busctl --system --json=short call org.freedesktop.UDisks2 … GetManagedObjects` | udisksd running (every desktop distribution) |
| SMART: wear, spare, data written and read, power-on hours, power cycles, unsafe shutdowns, media errors, the error log, the drive's own temperature limits, NVMe critical warnings; ATA reallocated and pending sectors, CRC errors | `NVMe.Controller.SmartGetAttributes` and `Drive.Ata.SmartGetAttributes`: the SMART log udisksd itself read (it does so every ten minutes, as root). Asked again only when udisksd has read it again | nothing |
| Temperature now, and its limits | `/sys/class/nvme/nvme*/hwmon*/temp1_*`; SATA through `drivetemp` (`/sys/class/hwmon`) when the module is loaded | nothing |
| PCIe link speed and width, AER counters, ASPM, APST | `/sys/bus/pci/devices/<address>/{current,max}_link_*`, `aer_dev_{correctable,nonfatal,fatal}`, `link/*_aspm`, `/sys/class/nvme/nvme*/power/pm_qos_latency_tolerance_us`; whether Linux or the firmware handles AER from `/sys/bus/pci_express/devices` | nothing |
| The kernel's power settings | `/sys/module/nvme_core/parameters/default_ps_max_latency_us`, `/sys/module/pcie_aspm/parameters/policy`, `/proc/cmdline` | nothing |
| Boots, crashes, kernel NVMe errors | `journalctl --list-boots`, the last entries of each past boot, and the kernel's lines about NVMe and PCIe (`_TRANSPORT=kernel --grep …`) | a persistent journal, and the `adm` or `systemd-journal` group |
| SMART when UDisks2 has none (servers without udisksd) | `smartctl -j -a -n standby` | usually root: then the card says *needs root* and the plugin asks again only once an hour |

CPU: the source runs only while a widget uses it (or with *Watch for alerts
without a widget* on), at most once a minute. A read is one `busctl` call
plus one per drive only when udisksd has new SMART data, a few dozen small
files in `/sys`, and two short `journalctl` calls that read only what is
new since the last cursor. The whole journal is grepped once, the first
time; how each past boot ended is asked once and remembered in the plugin's
data folder.

Reading an NVMe drive's temperature from sysfs makes the kernel ask the
drive (a SMART log page). Once a minute is what every sensor monitor does,
but it is a small wake-up: lengthen the source's interval if you'd rather
not.

## What counts as a crash

A boot of the journal whose last entries have no shutdown in them
(`systemd-shutdown`, *Journal stopped*): the computer just stopped. A hang
you had to reset, a drive that fell off the bus, a kernel panic, a power
cut. When the drive that went away holds the journal, its own last words
never reach it, so the end of the boot is often the only trace; when the
kernel did log NVMe timeouts or resets in that boot, the crash is marked as
the drive's.

*Days without a crash* counts from when the boot after the last one began.
With no crash in the journal, it counts from the oldest boot the journal
keeps, and says so.

## Warnings

Full-screen alerts (Kiosko 0.2.7 and later), once per event, only for what
got worse while Kiosko was watching; the card's colour shows the rest:

| When | Level |
|---|---|
| The temperature reaches the drive's warning limit (or `tempWarn`); again, red, at its critical one (or `tempAlert`). One per episode: it ends 3 °C under the limit | warning, critical |
| Available spare at or under the drive's threshold | critical |
| An NVMe critical warning (degraded, read-only, backup memory) | critical |
| New media and data integrity errors, beyond the count when Kiosko first read the drive | critical |
| New reallocated or pending sectors (ATA) | warning |
| SMART says the drive is failing (ATA) | critical |
| PCIe AER errors on the drive's link this boot: fatal ones each time, correctable and uncorrectable ones at 1, 2, 4, 8… | critical, warning |
| The kernel logged an NVMe timeout, reset, I/O error, "controller is down" or a removal this boot | warning, critical |
| The NVMe controller is not `live` | critical |
| The boot before this one ended without shutting down (for 12 hours after coming back) | warning |

AER counters stay at 0 when the firmware keeps AER for itself (the kernel
says `_OSC: platform does not support [AER]` at boot, and there is no
`pcie002` service under `/sys/bus/pci_express/devices`): the cards then say
*AER by BIOS* instead of a reassuring but meaningless 0.

## When a drive keeps dropping off the bus

The widgets show what the usual suspects look like on your machine: APST
(the drive's own power states, `pm_qos_latency_tolerance_us`, 0 = off) and
ASPM L1 on its link, the kernel's `nvme_core.default_ps_max_latency_us`, and
whether `nvme_core.default_ps_max_latency_us=0 pcie_aspm=off` are on the
kernel command line. The kernel's own hint, "Does your device have a faulty
power saving mode enabled?", is kept with the NVMe errors. The plugin only
shows them; changing them is up to you (and needs root).

## Development

```sh
npm install
npm test          # node:test
npm run check     # TypeScript
npm run build     # dist/index.js, what Kiosko loads
```

To try it in a running Kiosko without publishing: `kiosko plugins link .` and restart Kiosko.

Working on Kiosko and its plugins together: clone them side by side
(`kiosko/` and `kiosko-plugins/kiosko-plugin-disks/`) and run `npm install` in
`kiosko/`; its workspaces link every plugin found in `../kiosko-plugins`.

## License

MIT
