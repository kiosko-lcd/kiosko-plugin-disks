/**
 * Disk health at a glance: each drive's SMART (temperature against its own
 * limits, wear, spare, errors), the PCIe link of each NVMe drive (AER
 * errors, ASPM, APST), and how long since the computer last stopped without
 * shutting down; read without root, through UDisks2, sysfs and the journal,
 * with a full-screen warning when a disk gets worse.
 */
import { definePlugin } from '@kiosko/sdk';
import { L, LANGUAGES } from './i18n.ts';
import { drivesSource } from './source.ts';
import { SYSFS_PATHS } from './sysfs.ts';
import { WIDGETS } from './widgets.ts';

export { drivesSource } from './source.ts';
export { drops, health, temperature } from './widgets.ts';

export default definePlugin({
  id: 'disks',
  name: L('Disks', 'Discos', 'Laufwerke', '磁盘', '磁碟'),
  version: '0.1.1',
  description: L(
    'Disk health at a glance: temperature, wear, errors and the PCIe link of each drive, and how many days since the computer last stopped without shutting down. Without root, through UDisks2, sysfs and the journal. With a full-screen warning when a disk gets worse.',
    'La salud de los discos de un vistazo: temperatura, desgaste, errores y el enlace PCIe de cada uno, y cuántos días lleva el ordenador sin pararse sin apagarse. Sin root, a través de UDisks2, sysfs y el journal. Con un aviso a pantalla completa si un disco empeora.',
    'Laufwerksgesundheit auf einen Blick: Temperatur, Abnutzung, Fehler und PCIe-Verbindung jedes Laufwerks, und wie viele Tage der Computer nicht mehr ohne Herunterfahren stehen blieb. Ohne root, über UDisks2, sysfs und das Journal. Mit einer Vollbild-Warnung, wenn ein Laufwerk schlechter wird.',
    '一眼看清磁盘健康：每块磁盘的温度、磨损、错误和 PCIe 链路，以及电脑已经多少天没有未关机就停止。无需 root，通过 UDisks2、sysfs 和系统日志读取。磁盘变差时全屏提醒。',
    '一眼看清磁碟健康：每顆磁碟的溫度、磨損、錯誤和 PCIe 連結，以及電腦已經多少天沒有未關機就停止。無需 root，透過 UDisks2、sysfs 與系統日誌讀取。磁碟變差時全螢幕提醒。',
  ),
  author: 'Loksly',
  license: 'MIT',
  homepage: 'https://github.com/kiosko-lcd/kiosko-plugin-disks#readme',
  repository: 'https://github.com/kiosko-lcd/kiosko-plugin-disks',
  icon: 'hard-drive',
  sdk: '^0.2.0',
  platforms: ['linux'],
  languages: LANGUAGES,
  permissions: {
    exec: ['busctl', 'journalctl', 'smartctl'],
    files: SYSFS_PATHS,
    devices: ['udisks2', 'journald'],
  },
  resources: { memoryMb: 105, cpu: 'low' },
  widgets: WIDGETS,
  sources: [drivesSource],
  templates: [
    {
      id: 'disks',
      name: L('Disks', 'Discos', 'Laufwerke', '磁盘', '磁碟'),
      icon: 'hard-drive',
      wide: [
        { x: 0, y: 0, w: 0.62, h: 1, widgets: ['health'] },
        { x: 0.62, y: 0, w: 0.38, h: 0.6, widgets: ['drops'] },
        { x: 0.62, y: 0.6, w: 0.38, h: 0.4, widgets: ['temperature'] },
      ],
      tall: [
        { x: 0, y: 0, w: 1, h: 0.55, widgets: ['health'] },
        { x: 0, y: 0.55, w: 1, h: 0.25, widgets: ['drops'] },
        { x: 0, y: 0.8, w: 1, h: 0.2, widgets: ['temperature'] },
      ],
    },
  ],
});
