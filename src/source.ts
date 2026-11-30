/**
 * The `disks/drives` source: every minute while a widget uses it (or in the
 * background, if the user turns that on, so its alerts come without a
 * widget), one read of sysfs, UDisks2 and the journal's new lines, merged by
 * read.ts; the state lives in `dataDir/state.json`.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineSource, t, type Alert, type Localized } from '@kiosko/sdk';
import { demoData } from './demo.ts';
import { L } from './i18n.ts';
import { emptyMemo, readAll, type Memo, type Options } from './read.ts';
import { execRun, realFs, type Fs, type Run } from './run.ts';
import { emptyStore, reviveStore, type Store } from './state.ts';
import { mountText } from './common.ts';
import type { Disk, DisksData, Finding } from './types.ts';

export const sourceOptions = t.object({
  disks: t.filter({
    label: L('Disks', 'Discos', 'Laufwerke', '磁盘', '磁碟'),
    help: L(
      'Which to show, by name, model, device (nvme0n1, sda) or mount point (/, /home); !sda leaves one out. Empty: all.',
      'Cuáles mostrar, por nombre, modelo, dispositivo (nvme0n1, sda) o punto de montaje (/, /home); !sda quita uno. Vacío: todos.',
      'Welche gezeigt werden, nach Name, Modell, Gerät (nvme0n1, sda) oder Einhängepunkt (/, /home); !sda lässt eines weg. Leer: alle.',
      '按名称、型号、设备（nvme0n1、sda）或挂载点（/、/home）选择要显示的；用 !sda 排除某个。留空：全部。',
      '依名稱、型號、裝置（nvme0n1、sda）或掛載點（/、/home）選擇要顯示的；用 !sda 排除某個。留空：全部。',
    ),
    choices: { source: 'disks/drives', list: 'disks' },
  }),
  names: t.map({
    ...({ keyChoices: { source: 'disks/drives', list: 'ids' } } as {}),
    label: L('Names', 'Nombres', 'Namen', '名称', '名稱'),
    help: L(
      'A name for each disk, by its model and the end of its serial number (as offered) or by device (nvme0): "WDS500G1X0E-00AFY0#4910" → "System".',
      'Un nombre para cada disco, por su modelo y el final de su número de serie (como se ofrece) o por dispositivo (nvme0): "WDS500G1X0E-00AFY0#4910" → "Sistema".',
      'Ein Name für jedes Laufwerk, nach Modell und dem Ende der Seriennummer (wie angeboten) oder nach Gerät (nvme0): "WDS500G1X0E-00AFY0#4910" → "System".',
      '按型号加序列号末尾（如列出的）或按设备（nvme0）给每个磁盘起名："WDS500G1X0E-00AFY0#4910" → "系统盘"。',
      '依型號加序號末尾（如列出的）或依裝置（nvme0）為每個磁碟命名："WDS500G1X0E-00AFY0#4910" → "系統碟"。',
    ),
  }),
  tempWarn: t.integer({
    default: 0,
    min: 0,
    max: 120,
    unit: '°C',
    label: L('Hot at', 'Caliente a partir de', 'Heiß ab', '过热阈值', '過熱門檻'),
    help: L(
      "Amber, and an alert. 0: the drive's own warning temperature (70 °C if it says none).",
      'En ámbar, y un aviso. 0: la temperatura de aviso del propio disco (70 °C si no dice ninguna).',
      'Gelb, und eine Warnung. 0: die Warntemperatur des Laufwerks selbst (70 °C, wenn es keine nennt).',
      '显示为琥珀色并提醒。0：用磁盘自己的警告温度（没有则为 70 °C）。',
      '顯示為琥珀色並提醒。0：用磁碟自己的警告溫度（沒有則為 70 °C）。',
    ),
  }),
  tempAlert: t.integer({
    default: 0,
    min: 0,
    max: 130,
    unit: '°C',
    label: L('Too hot at', 'Demasiado caliente a partir de', 'Zu heiß ab', '严重过热阈值', '嚴重過熱門檻'),
    help: L(
      "Red, and a critical alert. 0: the drive's own critical temperature (80 °C if it says none).",
      'En rojo, y un aviso crítico. 0: la temperatura crítica del propio disco (80 °C si no dice ninguna).',
      'Rot, und eine kritische Warnung. 0: die kritische Temperatur des Laufwerks selbst (80 °C, wenn es keine nennt).',
      '显示为红色并发出严重提醒。0：用磁盘自己的临界温度（没有则为 80 °C）。',
      '顯示為紅色並發出嚴重提醒。0：用磁碟自己的臨界溫度（沒有則為 80 °C）。',
    ),
  }),
  wearWarn: t.integer({
    default: 80,
    min: 0,
    max: 100,
    unit: '%',
    label: L('Worn at', 'Desgastado a partir de', 'Abgenutzt ab', '磨损阈值', '磨損門檻'),
    help: L("Of its rated life used, as the drive itself estimates it. Amber.", 'De su vida útil gastada, según la calcula el propio disco. En ámbar.', 'Verbrauchte Nennlebensdauer, wie das Laufwerk sie selbst schätzt. Gelb.', '磁盘自己估算的已用寿命。显示为琥珀色。', '磁碟自己估算的已用壽命。顯示為琥珀色。'),
  }),
  wearAlert: t.integer({
    default: 95,
    min: 0,
    max: 100,
    unit: '%',
    label: L('Worn out at', 'Gastado a partir de', 'Verschlissen ab', '寿命将尽阈值', '壽命將盡門檻'),
    help: L('Red.', 'En rojo.', 'Rot.', '显示为红色。', '顯示為紅色。'),
  }),
  showAlerts: t.boolean({
    default: true,
    label: L('Full-screen alert when a disk gets worse', 'Aviso a pantalla completa si un disco empeora', 'Vollbild-Warnung, wenn ein Laufwerk schlechter wird', '磁盘变差时全屏提醒', '磁碟變差時全螢幕提醒'),
    help: L(
      'New PCIe or media errors, too hot, spare running out, an NVMe timeout in the kernel log, or the computer back after stopping without shutting down. Once per event.',
      'Errores PCIe o de medio nuevos, demasiado calor, reserva agotándose, un timeout de NVMe en el registro del kernel, o el ordenador de vuelta tras pararse sin apagarse. Una vez por suceso.',
      'Neue PCIe- oder Medienfehler, zu heiß, Reserve geht aus, ein NVMe-Timeout im Kernel-Log oder der Computer wieder da, nachdem er ohne Herunterfahren stehen blieb. Einmal pro Ereignis.',
      '新的 PCIe 或介质错误、过热、备用空间将尽、内核日志里的 NVMe 超时，或电脑未关机就停下后重新启动。每件事只提醒一次。',
      '新的 PCIe 或媒體錯誤、過熱、備用空間將盡、核心日誌裡的 NVMe 逾時，或電腦未關機就停下後重新開機。每件事只提醒一次。',
    ),
  }),
});

/* State ------------------------------------------------------------------------------------- */

/** The state is written at most this often, unless something that alerts changed. */
export const SAVE_EVERY_MS = 10 * 60_000;

export interface StateFile {
  load(): Promise<Store>;
  save(s: Store, now: number, urgent: boolean): Promise<void>;
}

export function stateFile(dataDir: string): StateFile {
  let cache: Store | undefined;
  let savedAt = 0;
  const file = join(dataDir, 'state.json');
  return {
    async load() {
      if (cache) return cache;
      try {
        cache = reviveStore(JSON.parse(await readFile(file, 'utf8')));
      } catch {
        cache = emptyStore();
      }
      return cache;
    },
    async save(s, now, urgent) {
      cache = s;
      if (!urgent && now - savedAt < SAVE_EVERY_MS) return;
      savedAt = now;
      try {
        await mkdir(dataDir, { recursive: true });
        await writeFile(`${file}.tmp`, JSON.stringify(s));
        await rename(`${file}.tmp`, file);
      } catch {
        /* kept in memory */
      }
    },
  };
}

export interface Deps {
  run?: Run;
  fs?: Fs;
  platform?: NodeJS.Platform;
  state: StateFile;
  memo: Memo;
}

/** What must be on disk at once when it changes: the first counters, a temperature episode, a boot's end, a kernel event. */
const mattering = (s: Store) => JSON.stringify([Object.entries(s.disks).map(([k, m]) => [k, m.mediaFirst, m.sectorsFirst, m.hotSince]), Object.keys(s.journal.ends).length, s.journal.events.length]);

/** One read, with everything it touches passed in (tests give fakes). */
export async function readSource(o: Options, ctx: { now: number; signal: AbortSignal; log?: (m: string) => void }, deps: Deps): Promise<DisksData> {
  const store = await deps.state.load();
  const before = mattering(store);
  const data = await readAll({ run: deps.run ?? execRun, fs: deps.fs ?? realFs, platform: deps.platform ?? process.platform, signal: ctx.signal, now: ctx.now, ...(ctx.log ? { log: ctx.log } : {}) }, o, store, deps.memo);
  for (const r of data.readers) if (r.state === 'error') ctx.log?.(`disks/${r.reader}: ${r.message ?? r.state}`);
  await deps.state.save(store, ctx.now, mattering(store) !== before);
  return data;
}

/* Alerts ------------------------------------------------------------------------------------ */

/** "05:17", as plain text (alerts get no formatters). */
const clock = (at: number) => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** A disk in a sentence: the user's name, else where it is mounted, else its model. */
export const diskLabel = (d: Pick<Disk, 'name' | 'mounts' | 'model'> | undefined) => (d ? d.name || (d.mounts.length ? d.mounts.slice(0, 2).map(mountText).join(' · ') : d.model) : '');

const KERNEL_WORDS: Record<string, Localized> = {
  timeout: L('an I/O timeout', 'un timeout de E/S', 'einen E/A-Timeout', 'I/O 超时', 'I/O 逾時'),
  reset: L('a controller reset', 'un reinicio del controlador', 'einen Controller-Reset', '控制器重置', '控制器重設'),
  down: L('the controller down', 'el controlador caído', 'den Controller ausgefallen', '控制器掉线', '控制器掉線'),
  removed: L('the drive removed', 'el disco retirado', 'das Laufwerk entfernt', '磁盘被移除', '磁碟被移除'),
  ioerror: L('an I/O error', 'un error de E/S', 'einen E/A-Fehler', 'I/O 错误', 'I/O 錯誤'),
};

const each = (l: Localized, f: (s: string, lang: string) => string): Localized => Object.fromEntries(Object.entries(l as Record<string, string>).map(([k, v]) => [k, f(v, k)])) as Localized;
const fill = (l: Localized, vars: Record<string, string | number>) => each(l, (s) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? '')));

/** The full-screen alert of a finding. */
export function alertOf(f: Finding, data: DisksData): Alert | undefined {
  const d = data.disks.find((x) => x.id === f.disk);
  const disk = diskLabel(d);
  const v = { disk, value: f.value ?? '', limit: f.limit ?? '', what: f.what ?? '' };
  const a = (icon: string, title: Localized, text: Localized, source = 'SMART'): Alert => ({ id: f.id, level: f.level, icon, title: fill(title, v), text: fill(text, v), source });
  switch (f.code) {
    case 'temp':
      return f.level === 'critical'
        ? a('thermometer', L('{disk} is too hot: {value} °C', '{disk}, demasiado caliente: {value} °C', '{disk} ist zu heiß: {value} °C', '{disk} 严重过热：{value} °C', '{disk} 嚴重過熱：{value} °C'), L('Over its critical limit, {limit} °C', 'Por encima de su límite crítico, {limit} °C', 'Über seiner kritischen Grenze, {limit} °C', '超过临界温度 {limit} °C', '超過臨界溫度 {limit} °C'))
        : a('thermometer', L('{disk} is hot: {value} °C', '{disk}, caliente: {value} °C', '{disk} ist heiß: {value} °C', '{disk} 过热：{value} °C', '{disk} 過熱：{value} °C'), L('Over its warning limit, {limit} °C', 'Por encima de su límite de aviso, {limit} °C', 'Über seiner Warngrenze, {limit} °C', '超过警告温度 {limit} °C', '超過警告溫度 {limit} °C'));
    case 'spare':
      return a('shield-alert', L('{disk}: spare running out', '{disk}: se acaba la reserva', '{disk}: Reserve geht aus', '{disk}：备用空间将尽', '{disk}：備用空間將盡'), L('{value} % left, its threshold is {limit} %. Back it up.', 'Queda un {value} %, su umbral es {limit} %. Haz copia.', 'Noch {value} %, Schwelle {limit} %. Sichern!', '剩余 {value}%，阈值 {limit}%。请备份。', '剩餘 {value}%，門檻 {limit}%。請備份。'));
    case 'critical':
      return a('octagon-alert', L('{disk} reports a problem', '{disk} avisa de un problema', '{disk} meldet ein Problem', '{disk} 报告故障', '{disk} 回報故障'), L('NVMe critical warning: {what}. Back it up.', 'Aviso crítico NVMe: {what}. Haz copia.', 'NVMe-Warnung: {what}. Sichern!', 'NVMe 严重警告：{what}。请备份。', 'NVMe 嚴重警告：{what}。請備份。'));
    case 'media':
      return a('octagon-alert', L('{disk}: new media errors', '{disk}: errores de medio nuevos', '{disk}: neue Medienfehler', '{disk}：新的介质错误', '{disk}：新的媒體錯誤'), L('{value} more since Kiosko started watching it. Back it up.', '{value} más desde que Kiosko lo vigila. Haz copia.', '{value} mehr, seit Kiosko es beobachtet. Sichern!', '自 Kiosko 开始监控以来新增 {value} 个。请备份。', '自 Kiosko 開始監控以來新增 {value} 個。請備份。'));
    case 'sectors':
      return a('triangle-alert', L('{disk}: new bad sectors', '{disk}: sectores dañados nuevos', '{disk}: neue defekte Sektoren', '{disk}：新的坏扇区', '{disk}：新的壞軌'), L('{value} more reallocated or pending.', '{value} más reasignados o pendientes.', '{value} mehr umgelagert oder ausstehend.', '新增 {value} 个重新分配或待处理扇区。', '新增 {value} 個重新配置或待處理磁區。'));
    case 'failing':
      return a('octagon-alert', L('{disk} says it is failing', '{disk} dice que está fallando', '{disk} meldet, dass es ausfällt', '{disk} 报告即将故障', '{disk} 回報即將故障'), L('SMART health check failed. Back it up now.', 'Ha fallado su prueba de salud SMART. Haz copia ya.', 'SMART-Prüfung fehlgeschlagen. Jetzt sichern!', 'SMART 健康检查未通过。请立即备份。', 'SMART 健康檢查未通過。請立即備份。'));
    case 'state':
      return a('octagon-alert', L('{disk}: controller {what}', '{disk}: controlador {what}', '{disk}: Controller {what}', '{disk}：控制器 {what}', '{disk}：控制器 {what}'), L('The NVMe controller is not live.', 'El controlador NVMe no está activo.', 'Der NVMe-Controller ist nicht aktiv.', 'NVMe 控制器未处于工作状态。', 'NVMe 控制器未處於運作狀態。'), 'kernel');
    case 'aer': {
      const kind = f.what === 'fatal' ? L('fatal', 'fatales', 'fatale', '致命', '致命') : f.what === 'nonfatal' ? L('uncorrectable', 'no corregibles', 'nicht korrigierbare', '不可纠正', '不可修正') : L('correctable', 'corregibles', 'korrigierbare', '可纠正', '可修正');
      return {
        id: f.id,
        level: f.level,
        icon: 'activity',
        title: fill(L('{disk}: PCIe link errors', '{disk}: errores del enlace PCIe', '{disk}: PCIe-Verbindungsfehler', '{disk}：PCIe 链路错误', '{disk}：PCIe 連結錯誤'), v),
        text: each(L('{value} {kind} errors (AER) this boot', '{value} errores {kind} (AER) en este arranque', '{value} {kind} Fehler (AER) seit dem Start', '本次开机 {value} 个{kind}错误（AER）', '本次開機 {value} 個{kind}錯誤（AER）'), (s, lang) => s.replace('{value}', String(f.value ?? '')).replace('{kind}', (kind as Record<string, string>)[lang] ?? '')),
        source: 'AER',
      };
    }
    case 'kernel': {
      const w = KERNEL_WORDS[f.what ?? ''] ?? KERNEL_WORDS.ioerror!;
      return {
        id: f.id,
        level: f.level,
        icon: 'triangle-alert',
        title: each(L('{disk}: the kernel saw {w}', '{disk}: el kernel ha visto {w}', '{disk}: Der Kernel meldet {w}', '{disk}：内核发现{w}', '{disk}：核心發現{w}'), (s, lang) => s.replace('{disk}', disk).replace('{w}', (w as Record<string, string>)[lang] ?? '')),
        text: fill(L('{value} NVMe errors this boot, the last at {at}', '{value} errores NVMe en este arranque, el último a las {at}', '{value} NVMe-Fehler seit dem Start, der letzte um {at}', '本次开机 {value} 个 NVMe 错误，最近一次在 {at}', '本次開機 {value} 個 NVMe 錯誤，最近一次在 {at}'), { ...v, at: f.at ? clock(f.at) : '' }),
        source: 'kernel',
      };
    }
    case 'drop': {
      const alert: Alert = {
        id: f.id,
        level: f.level,
        icon: 'circle-x',
        title: L('It stopped without shutting down', 'Se paró sin apagarse', 'Ohne Herunterfahren stehen geblieben', '电脑未关机就停止了', '電腦未關機就停止了'),
        text: f.what === 'nvme'
          ? fill(L('Last sign of life at {at}, after NVMe errors; back at {back}', 'Última señal a las {at}, tras errores NVMe; de vuelta a las {back}', 'Letztes Lebenszeichen um {at}, nach NVMe-Fehlern; zurück um {back}', '最后记录在 {at}，之前有 NVMe 错误；{back} 恢复', '最後紀錄在 {at}，之前有 NVMe 錯誤；{back} 恢復'), { at: clock(f.at!), back: clock(f.back!) })
          : fill(L('Last sign of life at {at}; back at {back}', 'Última señal a las {at}; de vuelta a las {back}', 'Letztes Lebenszeichen um {at}; zurück um {back}', '最后记录在 {at}；{back} 恢复', '最後紀錄在 {at}；{back} 恢復'), { at: clock(f.at!), back: clock(f.back!) }),
        source: 'journal',
      };
      if (f.back) alert.expiresAt = f.back + 12 * 3600_000;
      return alert;
    }
  }
  return undefined;
}

export function diskAlerts(data: DisksData | undefined): Alert[] {
  if (!data?.fullScreen) return [];
  return data.findings.map((f) => alertOf(f, data)).filter((a): a is Alert => !!a);
}

/* The source -------------------------------------------------------------------------------- */

const files = new Map<string, StateFile>();
const memos = new Map<string, Memo>();

export const drivesSource = defineSource({
  id: 'drives',
  name: L('Disks', 'Discos', 'Laufwerke', '磁盘', '磁碟'),
  description: L(
    "Each disk's health without root: SMART through UDisks2 (temperature and its limits, wear, spare, data written, errors), each NVMe drive's PCIe link from sysfs (speed, AER errors, ASPM and APST), and from the journal the times the computer stopped without shutting down. Linux for now.",
    'La salud de cada disco sin root: SMART a través de UDisks2 (temperatura y sus límites, desgaste, reserva, datos escritos, errores), el enlace PCIe de cada NVMe desde sysfs (velocidad, errores AER, ASPM y APST), y del journal las veces que el ordenador se paró sin apagarse. De momento, en Linux.',
    'Die Gesundheit jedes Laufwerks ohne root: SMART über UDisks2 (Temperatur und ihre Grenzen, Abnutzung, Reserve, geschriebene Daten, Fehler), die PCIe-Verbindung jedes NVMe-Laufwerks aus sysfs (Geschwindigkeit, AER-Fehler, ASPM und APST) und aus dem Journal, wann der Computer ohne Herunterfahren stehen blieb. Vorerst unter Linux.',
    '无需 root 查看每块磁盘的健康状况：通过 UDisks2 读取 SMART（温度及其上限、磨损、备用空间、写入量、错误），从 sysfs 读取每块 NVMe 的 PCIe 链路（速率、AER 错误、ASPM 和 APST），并从日志找出电脑未关机就停止的时刻。目前支持 Linux。',
    '無需 root 查看每顆磁碟的健康狀況：透過 UDisks2 讀取 SMART（溫度及其上限、磨損、備用空間、寫入量、錯誤），從 sysfs 讀取每顆 NVMe 的 PCIe 連結（速率、AER 錯誤、ASPM 與 APST），並從日誌找出電腦未關機就停止的時刻。目前支援 Linux。',
  ),
  options: sourceOptions,
  intervalMs: 60_000,
  minIntervalMs: 60_000,
  timeoutMs: 90_000,
  background: true,
  async read(ctx) {
    let state = files.get(ctx.dataDir);
    if (!state) files.set(ctx.dataDir, (state = stateFile(ctx.dataDir)));
    let memo = memos.get(ctx.dataDir);
    if (!memo) memos.set(ctx.dataDir, (memo = emptyMemo()));
    return readSource(ctx.options as Options, { now: ctx.now, signal: ctx.signal, log: ctx.log }, { state, memo });
  },
  demo: ({ now, locale }) => demoData(now, locale),
  alerts: ({ data }) => diskAlerts(data as DisksData | undefined),
  choices: {
    disks: (data) => (data as DisksData).disks.map((d) => ({ value: d.name || d.dev || d.id, label: `${diskLabel(d)} (${d.model})`, group: d.kind })),
    ids: (data) => (data as DisksData).disks.map((d) => ({ value: d.id, label: [d.dev, d.mounts.join(' '), d.model].filter(Boolean).join(' · ') })),
  },
});
