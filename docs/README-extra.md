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
