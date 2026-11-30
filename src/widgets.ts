/**
 * Three widgets on the `disks/drives` source: a card per disk (`health`),
 * the days since the computer last stopped without shutting down with the
 * PCIe link of each NVMe drive (`drops`), and the last hours of each disk's
 * temperature (`temperature`).
 */
import { defineWidget, drawMore, listLayout, listOptions, matchFilter, t, type Graphics, type StateContext } from '@kiosko/sdk';
import {
  HEALTHY,
  MIN_PX,
  SOURCE,
  WAITING,
  bytesText,
  clamp,
  clipped,
  dataOf,
  dateTime,
  diskName,
  diskSub,
  drawMessage,
  fitText,
  gridFor,
  levelColor,
  noneHint,
  num,
  pcieGen,
  pctText,
  statusText,
  t2,
  tempColor,
  tempText,
  type Box,
  type Ctx,
} from './common.ts';
import { demoData } from './demo.ts';
import { drawDot, drawSparkline, drawTimeline } from './draw.ts';
import { L } from './i18n.ts';
import { SERIOUS } from './journal.ts';
import { DROP_ALERT_MS, tempLimits } from './rules.ts';
import { historyWindow } from './state.ts';
import type { Disk, DisksData, Drops } from './types.ts';

const demo = ({ now, locale }: { now: number; locale: string }) => ({ sources: { [SOURCE]: demoData(now, locale) } });

const diskFilter = () =>
  t.filter({
    label: L('Disks', 'Discos', 'Laufwerke', '磁盘', '磁碟'),
    help: L(
      'Which to show, by name, model, device or mount point; !sda leaves one out. Empty: all.',
      'Cuáles mostrar, por nombre, modelo, dispositivo o punto de montaje; !sda quita uno. Vacío: todos.',
      'Welche gezeigt werden, nach Name, Modell, Gerät oder Einhängepunkt; !sda lässt eines weg. Leer: alle.',
      '按名称、型号、设备或挂载点选择要显示的；用 !sda 排除某个。留空：全部。',
      '依名稱、型號、裝置或掛載點選擇要顯示的；用 !sda 排除某個。留空：全部。',
    ),
    choices: { source: SOURCE, list: 'disks' },
  });

const pick = (data: DisksData | undefined, filter: string[] | undefined) => (data?.disks ?? []).filter((d) => matchFilter([d.name, d.model, d.id, d.dev ?? '', d.ctrl ?? '', ...d.mounts].filter(Boolean), filter));

/* Metrics ----------------------------------------------------------------------------------- */

interface Metric {
  label: string;
  value: string;
  color?: string;
}

const M = {
  wear: L('Wear', 'Desgaste', 'Abnutzung', '磨损', '磨損'),
  media: L('Media errors', 'Errores de medio', 'Medienfehler', '介质错误', '媒體錯誤'),
  sectors: L('Bad sectors', 'Sectores dañados', 'Defekte Sektoren', '坏扇区', '壞軌'),
  spare: L('Spare', 'Reserva', 'Reserve', '备用空间', '備用空間'),
  written: L('Written', 'Escrito', 'Geschrieben', '写入', '寫入'),
  read: L('Read', 'Leído', 'Gelesen', '读取', '讀取'),
  on: L('Powered on', 'Encendido', 'In Betrieb', '通电时间', '通電時間'),
  unsafe: L('Unsafe shutdowns', 'Apagados bruscos', 'Harte Abschaltungen', '异常断电', '異常斷電'),
  cycles: L('Power cycles', 'Arranques', 'Einschaltungen', '通电次数', '通電次數'),
  kernel: L('Kernel errors', 'Errores del kernel', 'Kernel-Fehler', '内核错误', '核心錯誤'),
  smart: L('SMART', 'SMART', 'SMART', 'SMART', 'SMART'),
  errlog: L('Error log', 'Registro de errores', 'Fehlerprotokoll', '错误日志', '錯誤日誌'),
  firmware: L('Firmware', 'Firmware', 'Firmware', '固件', '韌體'),
  crc: L('Cable errors', 'Errores de cable', 'Kabelfehler', '线缆错误', '線材錯誤'),
};
const ON = L('on', 'activo', 'an', '开', '開');
const OFF = L('off', 'apagado', 'aus', '关', '關');
const BY_BIOS = L('by BIOS', 'en BIOS', 'im BIOS', '由 BIOS', '由 BIOS');
const NEEDS_ROOT = L('needs root', 'pide root', 'braucht root', '需要 root', '需要 root');
const NO_SMART = L('none', 'no hay', 'keine', '无', '無');

/** "4.0 ×4", and what it could be when it runs slower or narrower ("3.0 ×2 of 4.0 ×4"). */
export function linkText(d: Disk): string | undefined {
  const p = d.pcie;
  if (!p?.gts) return undefined;
  const now = `${pcieGen(p.gts)} ×${p.width ?? '?'}`;
  const max = `${pcieGen(p.maxGts ?? p.gts)} ×${p.maxWidth ?? p.width ?? '?'}`;
  return now === max ? now : `${now} / ${max}`;
}

/** What a card shows besides the temperature, most telling first. */
export function metricsOf(ctx: Ctx, d: Disk): Metric[] {
  const c = ctx.theme.colors;
  const lv = (code: string) => d.problems.find((p) => p.code === code)?.level;
  const col = (code: string) => {
    const l = lv(code);
    return l ? levelColor(ctx, l) : undefined;
  };
  const m: Metric[] = [];
  const push = (label: Parameters<Ctx['t']>[0], value: string | undefined, color?: string) => {
    if (value !== undefined) m.push({ label: ctx.t(label), value, ...(color ? { color } : {}) });
  };
  if (d.kernelErrors) push(M.kernel, num(ctx.locale, d.kernelErrors), col('kernel') ?? c.warn);
  if (d.smart.via === 'none' && d.used === undefined) push(M.smart, ctx.t(d.smart.note === 'denied' || d.kind === 'nvme' ? NEEDS_ROOT : NO_SMART), c.inkFaint);
  if (d.used !== undefined) push(M.wear, pctText(ctx, d.used), col('wear'));
  if (d.kind === 'nvme' && d.mediaErrors !== undefined) push(M.media, num(ctx.locale, d.mediaErrors), col('media'));
  if (d.reallocated !== undefined || d.pending !== undefined) push(M.sectors, num(ctx.locale, (d.reallocated ?? 0) + (d.pending ?? 0)), col('sectors'));
  if (d.spare !== undefined) push(M.spare, pctText(ctx, d.spare), col('spare'));
  if (d.writtenBytes !== undefined) push(M.written, bytesText(ctx.locale, d.writtenBytes));
  const link = linkText(d);
  if (link) push(L('PCIe', 'PCIe', 'PCIe', 'PCIe', 'PCIe'), link, col('link'));
  const aer = d.pcie?.aer;
  if (aer) {
    if (d.pcie?.aerByOs === false && !(aer.cor + aer.nonfatal + aer.fatal)) push(L('AER', 'AER', 'AER', 'AER', 'AER'), ctx.t(BY_BIOS), c.inkFaint);
    else push(L('AER', 'AER', 'AER', 'AER', 'AER'), num(ctx.locale, aer.cor + aer.nonfatal + aer.fatal), col('aer'));
  }
  if (d.powerOnHours !== undefined) push(M.on, `${num(ctx.locale, d.powerOnHours)} h`);
  if (d.unsafeShutdowns !== undefined) push(M.unsafe, num(ctx.locale, d.unsafeShutdowns));
  if (d.apstUs !== undefined) push(L('APST', 'APST', 'APST', 'APST', 'APST'), ctx.t(d.apstUs > 0 ? ON : OFF));
  if (d.pcie?.aspm?.l1 !== undefined) push(L('ASPM L1', 'ASPM L1', 'ASPM L1', 'ASPM L1', 'ASPM L1'), ctx.t(d.pcie.aspm.l1 ? ON : OFF));
  if (d.crcErrors) push(M.crc, num(ctx.locale, d.crcErrors), c.warn);
  if (d.readBytes !== undefined) push(M.read, bytesText(ctx.locale, d.readBytes));
  if (d.powerCycles !== undefined) push(M.cycles, num(ctx.locale, d.powerCycles));
  if (d.errorLogEntries !== undefined) push(M.errlog, num(ctx.locale, d.errorLogEntries));
  if (d.firmware) push(M.firmware, d.firmware);
  return m;
}

/**
 * Metrics in the area as tables, label left and value right, in as many
 * columns as the width holds; as many as fit, in order. A metric whose label
 * and value don't both fit whole is left out rather than cut.
 */
function drawMetrics(g: Graphics, ctx: Ctx, list: Metric[], a: Box, maxSize: number): void {
  const { kit, theme } = ctx;
  const c = theme.colors;
  if (a.w < 40 || a.h < MIN_PX) return;
  const fs = clamp(Math.round(Math.min(maxSize, a.w / 8, a.h / 2)), MIN_PX, 24);
  const gap = Math.round(fs * 1.6);
  const cols = clamp(Math.floor((a.w + gap) / (fs * 12 + gap)), 1, 3);
  const cw = (a.w - gap * (cols - 1)) / cols;
  // Chinese labels are painted at the panel's legible minimum: room for it.
  const rowH = Math.round(/^zh/i.test(ctx.locale) ? Math.max(fs * 1.6, 21) : fs * 1.6);
  const rows = Math.floor(a.h / rowH);
  const lf = { size: Math.max(MIN_PX, Math.round(fs * 0.86)), family: theme.fonts.sans, color: c.inkDim };
  let slot = 0;
  for (const m of list) {
    if (slot >= rows * cols) break;
    const vf = { size: fs, family: theme.fonts.sansBold, color: m.color ?? c.ink };
    const vw = kit.measureTracked(g, m.value, vf);
    const lw = kit.measureTracked(g, m.label, lf);
    if (vw + fs * 0.6 + lw > cw) continue;
    // Down each column, then the next.
    const col = Math.floor(slot / rows);
    const row = slot % rows;
    const x = a.x + col * (cw + gap);
    const base = a.y + row * rowH + rowH * 0.68;
    kit.drawTracked(g, m.value, x + cw, base, { ...vf, align: 'right' });
    kit.drawTracked(g, m.label, x, base, lf);
    slot++;
  }
}

/* Health ------------------------------------------------------------------------------------ */

/** A disk on one line: status dot, name, temperature and wear (or its problem) on the right. */
function drawDiskRow(g: Graphics, ctx: Ctx, data: DisksData, d: Disk, box: Box): void {
  const { kit, theme } = ctx;
  const c = theme.colors;
  const size = clamp(Math.round(Math.min(box.h * 0.55, box.w / 9)), MIN_PX, 30);
  const base = box.y + box.h / 2 + size * 0.36;
  const dot = Math.max(6, Math.round(size * 0.55));
  drawDot(g, box.x + dot / 2, box.y + box.h / 2, dot, levelColor(ctx, d.level));
  let x = box.x + dot + Math.round(size * 0.45);
  const right = box.x + box.w;
  const tf = { size, family: theme.fonts.sansBold, color: tempColor(ctx, data, d) };
  const tw = kit.drawTracked(g, tempText(ctx, d.temp), right, base, { ...tf, align: 'right' });
  let end = right - tw - Math.round(size * 0.5);
  const second = d.level !== 'ok' ? statusText(ctx, d) : d.used !== undefined ? pctText(ctx, d.used) : '';
  const sf = { size: Math.max(MIN_PX, Math.round(size * 0.8)), family: theme.fonts.sans, color: d.level !== 'ok' ? levelColor(ctx, d.level) : c.inkDim };
  const sw = second ? kit.measureTracked(g, second, sf) : 0;
  const nf = { size: Math.max(MIN_PX, Math.round(size * 0.85)), family: theme.fonts.sans, color: c.ink };
  if (second && end - sw - x > nf.size * 4) {
    kit.drawTracked(g, second, end, base, { ...sf, align: 'right' });
    end -= sw + Math.round(size * 0.5);
  }
  if (end - x > MIN_PX * 2) kit.drawTracked(g, kit.truncate(g, diskName(d), end - x, nf), x, base, nf);
  x = 0;
}

/** A disk as a card: name and status, the temperature big with its limit, and its metrics. */
function drawDiskCard(g: Graphics, ctx: Ctx, data: DisksData, d: Disk, box: Box): void {
  const { kit, theme } = ctx;
  const c = theme.colors;
  const hs = clamp(Math.round(Math.min(box.h * 0.1, box.w / 11)), MIN_PX, 28);
  const dot = Math.max(7, Math.round(hs * 0.62));
  drawDot(g, box.x + dot / 2, box.y + hs * 0.62, dot, levelColor(ctx, d.level));
  const nameX = box.x + dot + Math.round(hs * 0.45);
  const status = statusText(ctx, d);
  const sf = { size: Math.max(MIN_PX, Math.round(hs * 0.85)), family: theme.fonts.sansBold, color: d.level === 'ok' ? c.ok : levelColor(ctx, d.level) };
  let nameRoom = box.x + box.w - nameX;
  const sw = kit.measureTracked(g, status, sf);
  if (sw < box.w * 0.42 && box.w >= 200) {
    kit.drawTracked(g, status, box.x + box.w, box.y + hs * 0.95, { ...sf, align: 'right' });
    nameRoom -= sw + hs * 0.6;
  }
  const nf = { size: hs, family: theme.fonts.sansBold, color: c.ink };
  const ns = fitText(ctx, g, diskName(d), nameRoom, nf, Math.max(MIN_PX, Math.round(hs * 0.8)));
  kit.drawTracked(g, kit.truncate(g, diskName(d), nameRoom, { ...nf, size: ns }), nameX, box.y + hs * 0.95, { ...nf, size: ns });
  let top = box.y + hs * 1.35;
  const sub = diskSub(d);
  const subF = { size: Math.max(MIN_PX, Math.round(hs * 0.7)), family: theme.fonts.sans, color: c.inkFaint };
  if (sub && box.h >= 110) {
    const sz = d.sizeBytes ? ` · ${bytesText(ctx.locale, d.sizeBytes)}` : '';
    kit.drawTracked(g, kit.truncate(g, `${sub}${sz}`, box.w, subF), box.x, top + subF.size * 0.95, subF);
    top += subF.size * 1.45;
  }
  // Status under the name when it didn't fit beside it.
  if (!(sw < box.w * 0.42 && box.w >= 200) && box.h >= 90) {
    kit.drawTracked(g, kit.truncate(g, status, box.w, sf), box.x, top + sf.size * 0.95, sf);
    top += sf.size * 1.4;
  }
  top += Math.round(hs * 0.3);
  const body: Box = { x: box.x, y: top, w: box.w, h: box.y + box.h - top };
  if (body.h < MIN_PX * 2) return;
  const metrics = metricsOf(ctx, d);
  const landscape = body.w >= body.h * 1.2;
  const temp = tempText(ctx, d.temp);
  const lim = d.temp !== undefined ? tempLimits(d, data) : undefined;
  const limText = lim ? t2(ctx, L('limit {n}°', 'límite {n}°', 'Grenze {n}°', '上限 {n}°', '上限 {n}°'), { n: num(ctx.locale, lim.warn) }) : '';
  if (landscape) {
    const tw = Math.round(Math.min(body.w * 0.36, body.h * 1.5));
    const tf = { size: clamp(Math.round(body.h * 0.6), MIN_PX, 150), family: theme.fonts.sansBold, color: tempColor(ctx, data, d) };
    tf.size = fitText(ctx, g, '88°', tw * 0.92, tf);
    const lf = { size: clamp(Math.round(tf.size * 0.24), MIN_PX, 24), family: theme.fonts.sans, color: c.inkFaint };
    const blockH = tf.size * 0.78 + (limText ? lf.size * 1.6 : 0);
    const ty = body.y + Math.max(0, Math.min((body.h - blockH) / 2, body.h * 0.12));
    kit.drawTracked(g, temp, body.x, ty + tf.size * 0.78, tf);
    if (limText) kit.drawTracked(g, kit.truncate(g, limText, tw, lf), body.x, ty + tf.size * 0.78 + lf.size * 1.5, lf);
    drawMetrics(g, ctx, metrics, { x: body.x + tw + Math.round(hs * 0.8), y: body.y, w: body.w - tw - Math.round(hs * 0.8), h: body.h }, hs * 0.95);
  } else {
    const th = Math.round(Math.min(body.h * 0.34, body.w * 0.42));
    const tf = { size: clamp(Math.round(th * 0.95), MIN_PX, 150), family: theme.fonts.sansBold, color: tempColor(ctx, data, d) };
    tf.size = fitText(ctx, g, '88°', body.w * 0.55, tf);
    const tw = kit.drawTracked(g, temp, body.x, body.y + tf.size * 0.8, tf);
    const lf = { size: clamp(Math.round(tf.size * 0.28), MIN_PX, 22), family: theme.fonts.sans, color: c.inkFaint };
    let my = body.y + tf.size * 0.8 + Math.round(hs * 0.7);
    // The limit beside the temperature, or under it when it doesn't fit there.
    if (limText && body.w - tw - lf.size > kit.measureTracked(g, limText, lf)) kit.drawTracked(g, limText, body.x + body.w, body.y + tf.size * 0.8, { ...lf, align: 'right' });
    else if (limText) {
      kit.drawTracked(g, kit.truncate(g, limText, body.w, lf), body.x, my + lf.size * 0.4, lf);
      my += Math.round(lf.size * 1.3);
    }
    drawMetrics(g, ctx, metrics, { x: body.x, y: my, w: body.w, h: body.y + body.h - my }, hs * 0.9);
  }
}

function drawHealth(g: Graphics, ctx: Ctx, data: DisksData, list: Disk[], rows: number): void {
  const { box } = ctx;
  const gap = Math.round(Math.min(box.w, box.h) * 0.07);
  const { cols, rows: r } = gridFor(box.w, box.h, list.length, gap, 150);
  const cw = (box.w - gap * (cols - 1)) / cols;
  const ch = (box.h - gap * (r - 1)) / r;
  if (ch >= 70 && cw >= 120 && rows === 0) {
    list.forEach((d, i) => drawDiskCard(g, ctx, data, d, { x: box.x + (i % cols) * (cw + gap), y: box.y + Math.floor(i / cols) * (ch + gap), w: cw, h: ch }));
    return;
  }
  const plan = listLayout(box, list.length, { rows }, { sizes: { 'one-line': { min: 20, max: 90 } } });
  const pad = Math.round(plan.rowH * 0.1);
  plan.rows.forEach((row, i) => drawDiskRow(g, ctx, data, list[i]!, { x: row.x, y: row.y + pad, w: row.w, h: row.h - pad * 2 }));
  drawMore(g, ctx, plan, {});
}

export const health = defineWidget({
  id: 'health',
  name: L('Disk health', 'Salud de los discos', 'Laufwerksgesundheit', '磁盘健康', '磁碟健康'),
  description: L(
    'A card per disk: its temperature big against its own limit, wear, spare, errors, data written and the PCIe link, with a coloured dot and its worst problem in words. Read without root.',
    'Una tarjeta por disco: su temperatura en grande frente a su propio límite, desgaste, reserva, errores, datos escritos y el enlace PCIe, con un punto de color y su peor problema en palabras. Leído sin root.',
    'Eine Karte pro Laufwerk: die Temperatur groß gegen seine eigene Grenze, Abnutzung, Reserve, Fehler, geschriebene Daten und die PCIe-Verbindung, mit einem farbigen Punkt und seinem schlimmsten Problem in Worten. Ohne root gelesen.',
    '每块磁盘一张卡片：大字显示温度及其自身上限，磨损、备用空间、错误、写入量和 PCIe 链路，并用彩色圆点和文字标出最严重的问题。无需 root 读取。',
    '每顆磁碟一張卡片：大字顯示溫度及其自身上限，磨損、備用空間、錯誤、寫入量與 PCIe 連結，並以彩色圓點和文字標出最嚴重的問題。無需 root 讀取。',
  ),
  icon: 'hard-drive',
  category: 'system',
  tags: ['disk', 'ssd', 'nvme', 'smart', 'health', 'temperature'],
  size: { min: { w: 120, h: 24 }, preferred: { w: 480, h: 320 } },
  sources: [SOURCE],
  options: t.object({
    disks: diskFilter(),
    ...listOptions(),
  }),
  redraw: 'never',
  urgent: ({ sources, options }) => pick(dataOf(sources), options.disks).some((d) => d.level === 'alert'),
  idle: ({ sources, options }) => pick(dataOf(sources), options.disks).every((d) => d.level === 'ok'),
  empty: ({ sources, options }) => !!dataOf(sources) && pick(dataOf(sources), options.disks).length === 0,
  render(g, ctx) {
    const data = dataOf(ctx.sources);
    clipped(g, ctx, () => {
      if (!data) return drawMessage(g, ctx, ctx.t(WAITING));
      const list = pick(data, ctx.options.disks);
      if (!list.length) return drawMessage(g, ctx, ctx.t(L('No disk to show', 'Ningún disco que mostrar', 'Kein Laufwerk zu zeigen', '没有可显示的磁盘', '沒有可顯示的磁碟')), { sub: noneHint(ctx, data) });
      drawHealth(g, ctx, data, list, ctx.options.rows);
    });
  },
  demo,
});

/* Drops ------------------------------------------------------------------------------------- */

const D = 24 * 3600_000;

/** How many days (or hours, under one) since the last drop, and the word for them. */
export function streak(ctx: Ctx, drops: Drops): { n: string; unit: string } | undefined {
  if (drops.since === undefined) return undefined;
  const ms = Math.max(0, ctx.now - drops.since);
  if (ms < D) {
    const h = Math.floor(ms / 3600_000);
    return { n: num(ctx.locale, h), unit: ctx.plural(h, { en: { one: 'hour', other: 'hours' }, es: { one: 'hora', other: 'horas' }, de: { one: 'Stunde', other: 'Stunden' }, 'zh-Hans': { other: '小时' }, 'zh-Hant': { other: '小時' } }) };
  }
  const days = Math.floor(ms / D);
  return { n: num(ctx.locale, days), unit: ctx.plural(days, { en: { one: 'day', other: 'days' }, es: { one: 'día', other: 'días' }, de: { one: 'Tag', other: 'Tage' }, 'zh-Hans': { other: '天' }, 'zh-Hant': { other: '天' } }) };
}

const WITHOUT = L('without a crash', 'sin cuelgues', 'ohne Absturz', '未死机', '未當機');

/** The lines under the number: the last drop, and how many lately. */
export function dropLines(ctx: Ctx, drops: Drops, days: number): Line[] {
  const c = ctx.theme.colors;
  const out: Line[] = [];
  const last = drops.drops[drops.drops.length - 1];
  if (last) {
    const parts = [t2(ctx, L('Last: {at}', 'El último: {at}', 'Zuletzt: {at}', '上次：{at}', '上次：{at}'), { at: dateTime(ctx, last.at, { weekday: true }) })];
    if (last.back) parts.push(t2(ctx, L('off {d}', 'parado {d}', '{d} aus', '停机 {d}', '停機 {d}'), { d: ctx.fmt.duration(last.back - last.at, { compact: true }) }));
    out.push({ parts, ...(last.nvme ? { color: c.warn } : {}) });
  } else if (drops.sinceIsOldest && drops.since !== undefined) {
    out.push({ parts: [t2(ctx, L('None since {at}, as far as the journal goes', 'Ninguno desde el {at}, hasta donde llega el journal', 'Keiner seit {at}, so weit das Journal reicht', '自 {at} 起没有（日志最早记录）', '自 {at} 起沒有（日誌最早紀錄）'), { at: dateTime(ctx, drops.since, { time: false }) })] });
  }
  const recent = drops.drops.filter((x) => ctx.now - x.at <= days * D).length;
  if (drops.drops.length) {
    out.push({
      parts: [ctx.plural(recent, {
        en: { one: '{n} in the last {d} days', other: '{n} in the last {d} days' },
        es: { one: '{n} en los últimos {d} días', other: '{n} en los últimos {d} días' },
        de: { one: '{n} in den letzten {d} Tagen', other: '{n} in den letzten {d} Tagen' },
        'zh-Hans': { other: '最近 {d} 天 {n} 次' },
        'zh-Hant': { other: '最近 {d} 天 {n} 次' },
      }).replace('{d}', String(days))],
      ...(recent >= 2 ? { color: c.warn } : {}),
    });
  }
  const nvme = drops.drops.filter((x) => x.nvme).length;
  if (nvme) out.push({ parts: [t2(ctx, L('{n} after NVMe errors in the kernel log', '{n} tras errores NVMe en el registro del kernel', '{n} nach NVMe-Fehlern im Kernel-Log', '其中 {n} 次之前内核日志有 NVMe 错误', '其中 {n} 次之前核心日誌有 NVMe 錯誤'), { n: nvme })], color: c.warn });
  return out;
}

/** Per NVMe drive, the parts of its line: name, link, AER and power management ("nvme0", "PCIe 4.0 ×4", "AER by BIOS", "APST off", "ASPM off"). */
export function linkLines(ctx: Ctx, data: DisksData, list: Disk[]): Line[] {
  const c = ctx.theme.colors;
  const out: Line[] = [];
  const running = data.drops.boots.find((b) => b.end === 'running')?.id;
  for (const d of list) {
    if (d.kind !== 'nvme') continue;
    const parts: string[] = [d.name || d.ctrl || d.dev || d.model];
    const link = linkText(d);
    if (link) parts.push(`PCIe ${link}`);
    const aer = d.pcie?.aer;
    const aerN = aer ? aer.cor + aer.nonfatal + aer.fatal : 0;
    if (aer) parts.push(d.pcie?.aerByOs === false && !aerN ? `AER ${ctx.t(BY_BIOS)}` : `AER ${num(ctx.locale, aerN)}`);
    if (d.apstUs !== undefined) parts.push(`APST ${ctx.t(d.apstUs > 0 ? ON : OFF)}`);
    if (d.pcie?.aspm?.l1 !== undefined) parts.push(`ASPM ${ctx.t(d.pcie.aspm.l1 ? ON : OFF)}`);
    const k = data.drops.events.filter((e) => e.boot === running && SERIOUS.includes(e.kind) && (e.dev === d.ctrl || e.dev === d.pcie?.address)).length;
    if (k) parts.push(t2(ctx, L('{n} kernel errors', '{n} errores del kernel', '{n} Kernel-Fehler', '{n} 个内核错误', '{n} 個核心錯誤'), { n: k }));
    // Nothing but its name (sysfs out of reach): no line.
    if (parts.length > 1) out.push({ parts, ...(aerN || k ? { color: c.warn } : {}) });
  }
  return out;
}

/** Why there are no drops to count: the journal can't be read, keeps no past boots, isn't there. */
function journalMessage(ctx: Ctx, data: DisksData): { text: string; sub: string } | undefined {
  const d = data.drops;
  if (data.platform !== 'linux') return { text: ctx.t(L('Linux only for now', 'De momento solo en Linux', 'Vorerst nur unter Linux', '目前仅支持 Linux', '目前僅支援 Linux')), sub: '' };
  if (d.state === 'denied')
    return {
      text: ctx.t(L("Can't read the system journal", 'No se puede leer el journal del sistema', 'Das System-Journal ist nicht lesbar', '无法读取系统日志', '無法讀取系統日誌')),
      sub: ctx.t(L('Join the adm or systemd-journal group, then log in again', 'Únete al grupo adm o systemd-journal y vuelve a iniciar sesión', 'Tritt der Gruppe adm oder systemd-journal bei und melde dich neu an', '加入 adm 或 systemd-journal 组，然后重新登录', '加入 adm 或 systemd-journal 群組，然後重新登入')),
    };
  if (d.state === 'volatile')
    return {
      text: ctx.t(L('The journal keeps no earlier boots', 'El journal no guarda arranques anteriores', 'Das Journal behält keine früheren Starts', '日志未保留之前的开机记录', '日誌未保留之前的開機紀錄')),
      sub: ctx.t(L('Make it persistent: Storage=persistent in journald.conf', 'Hazlo persistente: Storage=persistent en journald.conf', 'Dauerhaft machen: Storage=persistent in journald.conf', '设为持久保存：在 journald.conf 中设置 Storage=persistent', '設為持久保存：在 journald.conf 中設定 Storage=persistent')),
    };
  if (d.state === 'off') return { text: ctx.t(L('No journalctl here', 'No hay journalctl', 'Kein journalctl vorhanden', '没有 journalctl', '沒有 journalctl')), sub: ctx.t(L('Drops are read from the systemd journal', 'Los cuelgues se leen del journal de systemd', 'Abstürze werden aus dem systemd-Journal gelesen', '死机记录来自 systemd 日志', '當機紀錄來自 systemd 日誌')) };
  if (d.state === 'error') return { text: ctx.t(L("Couldn't read the journal", 'No se pudo leer el journal', 'Journal nicht lesbar', '无法读取日志', '無法讀取日誌')), sub: d.message ?? '' };
  return undefined;
}

interface Line {
  /** Pieces joined with " · ", wrapped between them when the line is too long. */
  parts: string[];
  color?: string;
}

/**
 * The height of a line of text: Kiosko paints Chinese characters asked
 * smaller than the panel can show at its legible minimum (about 15 px on
 * the usual panels), so their lines get the room for that.
 */
const rowHeight = (ctx: Ctx, size: number) => Math.round(/^zh/i.test(ctx.locale) ? Math.max(size * 1.45, 21) : size * 1.45);

/** Lines of text, each wrapped at its " · " when too long; as many as fit. Returns the height used. */
function drawLines(g: Graphics, ctx: Ctx, lines: Line[], a: Box, size: number): number {
  const { kit, theme } = ctx;
  const rowH = rowHeight(ctx, size);
  const max = Math.floor(a.h / rowH);
  let n = 0;
  for (const l of lines) {
    const f = { size, family: theme.fonts.sans, color: l.color ?? theme.colors.inkDim };
    const rows: string[] = [];
    for (const p of l.parts) {
      const last = rows[rows.length - 1];
      if (last !== undefined && kit.measureTracked(g, `${last} · ${p}`, f) <= a.w) rows[rows.length - 1] = `${last} · ${p}`;
      else rows.push(rows.length ? `  ${p}` : p);
    }
    for (const r of rows) {
      if (n >= max) return n * rowH;
      kit.drawTracked(g, kit.truncate(g, r, a.w, f), a.x, a.y + n * rowH + rowH * 0.7, f);
      n++;
    }
  }
  return n * rowH;
}

/** How many rows `drawLines` would take. */
function linesRows(g: Graphics, ctx: Ctx, lines: Line[], w: number, size: number): number {
  const f = { size, family: ctx.theme.fonts.sans };
  let n = 0;
  for (const l of lines) {
    let cur: string | undefined;
    for (const p of l.parts) {
      if (cur !== undefined && ctx.kit.measureTracked(g, `${cur} · ${p}`, f) <= w) cur = `${cur} · ${p}`;
      else {
        cur = p;
        n++;
      }
    }
  }
  return n;
}

/** The boots of the last `days`, with a date under each end. */
function drawBootLine(g: Graphics, ctx: Ctx, drops: Drops, days: number, a: Box): void {
  const { kit, theme } = ctx;
  const c = theme.colors;
  const from = ctx.now - days * D;
  const lf = { size: clamp(Math.round(a.h * 0.32), MIN_PX, 16), family: theme.fonts.sans, color: c.inkFaint };
  const lineH = a.h - lf.size * 1.4;
  drawTimeline(g, drops.boots, from, ctx.now, a.x, a.y, a.w, lineH, { up: kit.css(kit.hex(c.ok), 0.55), drop: c.alert, base: c.surfaceEdge });
  const y = a.y + a.h - lf.size * 0.25;
  kit.drawTracked(g, dateTime(ctx, from, { time: false }), a.x, y, lf);
  kit.drawTracked(g, ctx.t(L('today', 'hoy', 'heute', '今天', '今天')), a.x + a.w, y, { ...lf, align: 'right' });
}

function drawDrops(g: Graphics, ctx: Ctx, data: DisksData, days: number, showLinks: boolean, list: Disk[]): void {
  const { box, kit, theme } = ctx;
  const c = theme.colors;
  const drops = data.drops;
  const msg = journalMessage(ctx, data);
  const links = showLinks ? linkLines(ctx, data, list) : [];
  const s = streak(ctx, drops);
  if (msg || !s) {
    // No journal: still the links, which come from sysfs.
    if (links.length && box.h >= 120) {
      const lsz = clamp(Math.round(Math.min(box.h / 10, box.w / 30)), MIN_PX, 20);
      const lh = Math.min(linesRows(g, ctx, links, box.w, lsz), 4) * rowHeight(ctx, lsz);
      drawMessage(g, { ...ctx, box: { ...box, h: box.h - lh - lsz } }, msg?.text ?? ctx.t(WAITING), msg?.sub ? { sub: msg.sub } : {});
      drawLines(g, ctx, links, { x: box.x, y: box.y + box.h - lh, w: box.w, h: lh }, lsz);
      return;
    }
    return drawMessage(g, ctx, msg?.text ?? ctx.t(WAITING), msg?.sub ? { sub: msg.sub } : {});
  }
  const color = drops.drops.length && ctx.now - (drops.since ?? 0) < 7 * D ? c.warn : c.ink;
  const lines = dropLines(ctx, drops, days);
  // One line: "13 days without a crash · Last: …".
  if (box.h < 64) {
    const size = clamp(Math.round(box.h * 0.62), MIN_PX, 34);
    const f = { size, family: theme.fonts.sansBold, color };
    const w = kit.drawTracked(g, `${s.n} ${s.unit}`, box.x, box.y + box.h / 2 + size * 0.36, f);
    const f2 = { size: Math.max(MIN_PX, Math.round(size * 0.7)), family: theme.fonts.sans, color: c.inkDim };
    const rest = [ctx.t(WITHOUT), lines[0]?.parts.join(' · ')].filter(Boolean).join(' · ');
    if (box.w - w > size * 3) kit.drawTracked(g, kit.truncate(g, rest, box.w - w - size * 0.4, f2), box.x + w + size * 0.4, box.y + box.h / 2 + size * 0.36, f2);
    return;
  }
  const wide = box.w >= box.h * 1.9;
  const hero: Box = wide ? { x: box.x, y: box.y, w: Math.round(Math.min(box.w * 0.34, box.h * 1.6)), h: box.h } : { ...box, h: Math.round(box.h * (box.h > box.w * 1.2 ? 0.36 : 0.42)) };
  // The number with its unit beside it, and under them since when.
  const big = { size: clamp(Math.round(hero.h * (wide ? 0.5 : 0.66)), MIN_PX * 2, 200), family: theme.fonts.sansBold, color };
  const unitOf = (sz: number) => clamp(Math.round(sz * 0.3), MIN_PX, 60);
  const unitF = { size: unitOf(big.size), family: theme.fonts.sans, color };
  const nw = (sz: number) => kit.measureTracked(g, s.n, { ...big, size: sz }) + sz * 0.12 + kit.measureTracked(g, s.unit, { ...unitF, size: unitOf(sz) });
  while (big.size > MIN_PX * 2 && nw(big.size) > hero.w) big.size--;
  unitF.size = unitOf(big.size);
  const subF = { size: clamp(Math.round(big.size * 0.22), MIN_PX, 34), family: theme.fonts.sans, color: c.inkDim };
  // "without a crash, since Nov 16": the title may be off, so the sentence stands on its own.
  const sinceText = drops.since !== undefined ? t2(ctx, L('{w} since {at}', '{w} desde el {at}', '{w} seit {at}', '{at} 起{w}', '{at} 起{w}'), { w: ctx.t(WITHOUT), at: dateTime(ctx, drops.since, { time: false }) }) : ctx.t(WITHOUT);
  const sub = kit.measureTracked(g, sinceText, subF) <= hero.w ? sinceText : ctx.t(WITHOUT);
  const heroH = big.size * 0.76 + subF.size * 1.7;
  const hy = hero.y + Math.max(0, (hero.h - heroH) / 2);
  const base = hy + big.size * 0.76;
  const w = kit.drawTracked(g, s.n, hero.x, base, big);
  kit.drawTracked(g, s.unit, hero.x + w + big.size * 0.12, base, unitF);
  kit.drawTracked(g, kit.truncate(g, sub, hero.w, subF), hero.x, base + subF.size * 1.5, subF);
  // The rest: the lines, the boot line, the links; centred in a wide tile.
  const restTop = wide ? box.y : Math.round(base + subF.size * 2.3);
  const rest: Box = wide ? { x: hero.x + hero.w + Math.round(box.h * 0.1), y: box.y, w: box.w - hero.w - Math.round(box.h * 0.1), h: box.h } : { x: box.x, y: restTop, w: box.w, h: box.y + box.h - restTop };
  const ls = clamp(Math.round(Math.min(wide ? rest.h / 8 : rest.h / 6.5, rest.w / (wide ? 34 : 19))), MIN_PX, wide ? 30 : 22);
  const lsLinks = Math.max(MIN_PX, Math.round(ls * 0.9));
  const rowH = (sz: number) => rowHeight(ctx, sz);
  const tlH = clamp(Math.round(ls * 2.3), 24, 72);
  const linesH = Math.min(linesRows(g, ctx, lines, rest.w, ls), 3) * rowH(ls);
  const linksH = links.length ? linesRows(g, ctx, links, rest.w, lsLinks) * rowH(lsLinks) : 0;
  const total = linesH + (drops.boots.length ? Math.round(ls * 0.5) + tlH : 0) + (linksH ? Math.round(ls * 0.6) + linksH : 0);
  let y = rest.y + (wide ? Math.max(0, Math.round((rest.h - total) / 2)) : 0);
  y += drawLines(g, ctx, lines, { x: rest.x, y, w: rest.w, h: Math.min(rest.y + rest.h - y, linesH) }, ls);
  y += Math.round(ls * 0.5);
  if (drops.boots.length && rest.y + rest.h - y >= tlH) {
    drawBootLine(g, ctx, drops, days, { x: rest.x, y, w: rest.w, h: tlH });
    y += tlH + Math.round(ls * 0.6);
  }
  if (links.length) drawLines(g, ctx, links, { x: rest.x, y, w: rest.w, h: rest.y + rest.h - y }, lsLinks);
}

export const drops = defineWidget({
  id: 'drops',
  name: L('Days without a crash', 'Días sin cuelgues', 'Tage ohne Absturz', '无死机天数', '無當機天數'),
  description: L(
    'How long since the computer last stopped without shutting down (a hang, a drive that fell off the bus, a power cut), from the journal: the last one, how many lately, a line of the boots, and the PCIe link, AER errors, APST and ASPM of each NVMe drive.',
    'Cuánto hace que el ordenador no se para sin apagarse (un cuelgue, un disco que se cae del bus, un corte de luz), según el journal: el último, cuántos últimamente, una línea de los arranques, y el enlace PCIe, errores AER, APST y ASPM de cada NVMe.',
    'Wie lange der Computer nicht mehr ohne Herunterfahren stehen blieb (ein Hänger, ein Laufwerk, das vom Bus fiel, ein Stromausfall), laut Journal: der letzte, wie viele zuletzt, eine Linie der Starts, und PCIe-Verbindung, AER-Fehler, APST und ASPM jedes NVMe-Laufwerks.',
    '根据系统日志，显示电脑距上次未关机就停止（死机、磁盘从总线掉线、断电）已有多久：上一次的时间、近期次数、开机时间线，以及每块 NVMe 的 PCIe 链路、AER 错误、APST 和 ASPM。',
    '根據系統日誌，顯示電腦距上次未關機就停止（當機、磁碟從匯流排掉線、斷電）已有多久：上一次的時間、近期次數、開機時間線，以及每顆 NVMe 的 PCIe 連結、AER 錯誤、APST 與 ASPM。',
  ),
  icon: 'activity',
  category: 'system',
  tags: ['disk', 'nvme', 'crash', 'uptime', 'pcie', 'aer', 'journal'],
  size: { min: { w: 120, h: 24 }, preferred: { w: 480, h: 320 } },
  sources: [SOURCE],
  options: t.object({
    lookbackDays: t.integer({
      default: 30,
      min: 7,
      max: 365,
      label: L('Days counted', 'Días contados', 'Gezählte Tage', '统计天数', '統計天數'),
      help: L('How far back the count and the line of boots go.', 'Hasta dónde llegan la cuenta y la línea de arranques.', 'Wie weit Zählung und Linie der Starts zurückreichen.', '统计次数和开机时间线覆盖的天数。', '統計次數與開機時間線涵蓋的天數。'),
    }),
    showLinks: t.boolean({ default: true, label: L('Show the PCIe link of each NVMe drive', 'Mostrar el enlace PCIe de cada NVMe', 'PCIe-Verbindung jedes NVMe-Laufwerks zeigen', '显示每块 NVMe 的 PCIe 链路', '顯示每顆 NVMe 的 PCIe 連結') }),
    disks: diskFilter(),
  }),
  redraw: 'minute',
  urgent: ({ sources }) => {
    const data = dataOf(sources);
    const last = data?.drops.drops[data.drops.drops.length - 1];
    return !!data && !!last?.back && last.back === data.drops.bootAt && data.at - last.back < DROP_ALERT_MS;
  },
  render(g, ctx) {
    const data = dataOf(ctx.sources);
    clipped(g, ctx, () => {
      if (!data) return drawMessage(g, ctx, ctx.t(WAITING));
      drawDrops(g, ctx, data, ctx.options.lookbackDays, ctx.options.showLinks, pick(data, ctx.options.disks));
    });
  },
  demo,
});

/* Temperature ------------------------------------------------------------------------------- */

/** Half an hour of readings at least: two points make a line that says nothing. */
const MIN_POINTS = 6;

function drawTempCell(g: Graphics, ctx: Ctx, data: DisksData, d: Disk, box: Box, historyMs: number): void {
  const { kit, theme } = ctx;
  const c = theme.colors;
  const color = tempColor(ctx, data, d);
  if (box.h < 56) {
    const size = clamp(Math.round(Math.min(box.h * 0.6, box.w / 8)), MIN_PX, 30);
    const base = box.y + box.h / 2 + size * 0.36;
    const tw = kit.drawTracked(g, tempText(ctx, d.temp), box.x + box.w, base, { size, family: theme.fonts.sansBold, color, align: 'right' });
    const nf = { size: Math.max(MIN_PX, Math.round(size * 0.85)), family: theme.fonts.sans, color: c.inkDim };
    if (box.w - tw > nf.size * 3) kit.drawTracked(g, kit.truncate(g, diskName(d), box.w - tw - size * 0.5, nf), box.x, base, nf);
    return;
  }
  const ns = clamp(Math.round(Math.min(box.h * 0.12, box.w / 12)), MIN_PX, 24);
  const nf = { size: ns, family: theme.fonts.sans, color: c.inkDim };
  const tf = { size: clamp(Math.round(Math.min(box.h * 0.3, box.w * 0.28)), MIN_PX, 110), family: theme.fonts.sansBold, color };
  tf.size = fitText(ctx, g, '88°', box.w * 0.4, tf);
  const temp = tempText(ctx, d.temp);
  const tw = kit.measureTracked(g, temp, tf);
  // Name top left, temperature top right.
  kit.drawTracked(g, temp, box.x + box.w, box.y + tf.size * 0.8, { ...tf, align: 'right' });
  kit.drawTracked(g, kit.truncate(g, diskName(d), box.w - tw - ns, nf), box.x, box.y + ns * 0.95, nf);
  const lim = tempLimits(d, data);
  const hist = historyWindow(d.history, ctx.now, historyMs);
  // From the first reading when there is less history than the window: a young line fills the width.
  const all = hist?.temp ?? [];
  const first = all.findIndex((v) => v != null);
  const vals = first > 0 ? all.slice(first) : all;
  const real = vals.filter((v): v is number => v != null);
  const lf = { size: Math.max(MIN_PX, Math.round(ns * 0.8)), family: theme.fonts.sans, color: c.inkFaint };
  const sub = real.length >= MIN_POINTS ? t2(ctx, L('{lo}–{hi}° · limit {lim}°', '{lo}–{hi}° · límite {lim}°', '{lo}–{hi}° · Grenze {lim}°', '{lo}–{hi}° · 上限 {lim}°', '{lo}–{hi}° · 上限 {lim}°'), { lo: Math.min(...real), hi: Math.max(...real), lim: lim.warn }) : t2(ctx, L('limit {lim}°', 'límite {lim}°', 'Grenze {lim}°', '上限 {lim}°', '上限 {lim}°'), { lim: lim.warn });
  const limOnly = t2(ctx, L('limit {lim}°', 'límite {lim}°', 'Grenze {lim}°', '上限 {lim}°', '上限 {lim}°'), { lim: lim.warn });
  const subShown = kit.measureTracked(g, sub, lf) <= box.w - tw - ns ? sub : limOnly;
  kit.drawTracked(g, kit.truncate(g, subShown, box.w - tw - ns, lf), box.x, box.y + ns * 1.2 + lf.size * 1.25, lf);
  const top = box.y + Math.max(tf.size * 0.95, ns * 1.2 + lf.size * 1.6) + Math.round(box.h * 0.05);
  const h = box.y + box.h - top;
  if (h < 14) return;
  if (real.length < MIN_POINTS) {
    const f = { size: lf.size, family: theme.fonts.sans, color: c.inkFaint };
    const msg = ctx.t(L('The line fills in as it reads, every minute', 'La línea se llena según lee, cada minuto', 'Die Linie füllt sich mit jedem Lesen, jede Minute', '曲线会随着每分钟的读取逐渐出现', '曲線會隨每分鐘的讀取逐漸出現'));
    const rows = kit.wrapLines(g, msg, box.w, clamp(Math.floor(h / (f.size * 1.3)), 1, 3), f);
    const y0 = top + (h - rows.length * f.size * 1.3) / 2;
    rows.forEach((r: string, i: number) => kit.drawTracked(g, r, box.x, y0 + (i + 0.8) * f.size * 1.3, f));
    return;
  }
  // Scaled to the readings, with the limit's line when it is near them.
  const near = Math.max(...real) >= lim.warn - 8;
  const span = near ? [...real, lim.warn] : real;
  drawSparkline(g, vals, box.x, top, box.w, h, { color: d.level === 'ok' ? c.accent : color, area: kit.css(kit.hex(d.level === 'ok' ? c.accent : color), 0.15), minRange: Math.max(4, Math.max(...span) - Math.min(...span)), ...(near ? { mark: lim.warn, markColor: c.warn } : {}) });
}

export const temperature = defineWidget({
  id: 'temperature',
  name: L('Disk temperature', 'Temperatura de los discos', 'Laufwerkstemperatur', '磁盘温度', '磁碟溫度'),
  description: L(
    "Each disk's temperature now and a line of the last hours, with its range and the drive's own limit; the limit's line shows when it gets near.",
    'La temperatura de cada disco ahora y una línea de las últimas horas, con su rango y el límite del propio disco; la línea del límite aparece cuando se acerca.',
    'Die Temperatur jedes Laufwerks jetzt und eine Linie der letzten Stunden, mit Spanne und der eigenen Grenze des Laufwerks; deren Linie erscheint, wenn sie näher kommt.',
    '每块磁盘的当前温度和最近几小时的曲线，附温度范围和磁盘自身上限；接近上限时显示上限线。',
    '每顆磁碟的目前溫度和最近幾小時的曲線，附溫度範圍與磁碟自身上限；接近上限時顯示上限線。',
  ),
  icon: 'thermometer',
  category: 'system',
  tags: ['disk', 'temperature', 'nvme', 'ssd'],
  size: { min: { w: 120, h: 24 }, preferred: { w: 480, h: 240 } },
  sources: [SOURCE],
  options: t.object({
    disks: diskFilter(),
    historyMs: t.duration({
      default: 6 * 3600_000,
      min: 30 * 60_000,
      max: 24 * 3600_000,
      label: L('Line of the last', 'Línea de las últimas', 'Linie der letzten', '曲线显示最近', '曲線顯示最近'),
    }),
  }),
  redraw: 'minute',
  urgent: ({ sources, options }) => pick(dataOf(sources), options.disks).some((d) => d.problems.some((p) => p.code === 'temp' && p.level === 'alert')),
  empty: ({ sources, options }) => !!dataOf(sources) && !pick(dataOf(sources), options.disks).some((d) => d.temp !== undefined),
  render(g, ctx) {
    const data = dataOf(ctx.sources);
    clipped(g, ctx, () => {
      if (!data) return drawMessage(g, ctx, ctx.t(WAITING));
      const list = pick(data, ctx.options.disks).filter((d) => d.temp !== undefined);
      if (!list.length) return drawMessage(g, ctx, ctx.t(L('No disk temperature', 'Ninguna temperatura de disco', 'Keine Laufwerkstemperatur', '没有磁盘温度', '沒有磁碟溫度')), { sub: noneHint(ctx, data) });
      const { box } = ctx;
      const gap = Math.round(Math.min(box.w, box.h) * 0.08);
      let { cols, rows } = gridFor(box.w, box.h, list.length, gap, 150);
      if ((box.h - gap * (rows - 1)) / rows < 22) rows = Math.max(1, Math.floor((box.h + gap) / (22 + gap)));
      const cw = (box.w - gap * (cols - 1)) / cols;
      const ch = (box.h - gap * (rows - 1)) / rows;
      list.slice(0, cols * rows).forEach((d, i) => drawTempCell(g, ctx, data, d, { x: box.x + (i % cols) * (cw + gap), y: box.y + Math.floor(i / cols) * (ch + gap), w: cw, h: ch }, ctx.options.historyMs));
    });
  },
  demo,
});

export const WIDGETS = [health, drops, temperature];

/** For tests: the state functions with a given source data. */
export const stateOf = (data: DisksData | undefined): Pick<StateContext<any, any>, 'sources'> => ({ sources: data ? { [SOURCE]: data } : {} });

export { HEALTHY };
