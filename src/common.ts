/** What every widget of the plugin shares: the source's data, names, numbers, messages. */
import type { Graphics, Localized, RenderContext } from '@kiosko/sdk';
import { drawCheck } from './draw.ts';
import { L } from './i18n.ts';
import { tempLimits } from './rules.ts';
import type { Disk, DisksData, Level, Problem } from './types.ts';

export const SOURCE = 'disks/drives';
/** The smallest text drawn, in px of the box: readable on a panel across the room. */
export const MIN_PX = 11;

export type Ctx = RenderContext<any, any>;
export type Box = { x: number; y: number; w: number; h: number };

export const dataOf = (sources: Record<string, unknown>): DisksData | undefined => sources[SOURCE] as DisksData | undefined;

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Paints inside the box only, whatever happens. */
export function clipped(g: Graphics, ctx: Ctx, paint: () => void): void {
  const { box } = ctx;
  g.save();
  g.beginPath();
  g.rect(box.x, box.y, box.w, box.h);
  g.clip();
  try {
    paint();
  } finally {
    g.restore();
  }
}

const formats = new Map<string, Intl.NumberFormat>();
function nf(locale: string, digits: number): Intl.NumberFormat {
  const k = `${locale}|${digits}`;
  let f = formats.get(k);
  if (!f) {
    try {
      f = new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
    } catch {
      f = new Intl.NumberFormat('en', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    }
    formats.set(k, f);
  }
  return f;
}
/** A number as the language writes it ("1.432", "1,432", "12,6"). */
export const num = (locale: string, n: number, digits = 0) => nf(locale, digits).format(n).replace('-', '−');

/** "12,6 TB", "980 GB": decimal units, as drives are sold. */
export function bytesText(locale: string, b: number): string {
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let v = b;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${num(locale, v, v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

/** "52%" or "52 %", as each language writes it. */
export function pctText(ctx: Pick<Ctx, 't'>, n: number): string {
  const s = String(Math.round(n));
  return ctx.t({ en: `${s}%`, es: `${s} %`, de: `${s} %`, 'zh-Hans': `${s}%`, 'zh-Hant': `${s}%` });
}

/** "4.0" for 16 GT/s: the PCIe generation of a link speed. */
export function pcieGen(gts: number | undefined): string | undefined {
  if (!gts) return undefined;
  const g = gts >= 60 ? '6.0' : gts >= 30 ? '5.0' : gts >= 15 ? '4.0' : gts >= 7 ? '3.0' : gts >= 4 ? '2.0' : '1.0';
  return g;
}

/**
 * A mount point to show: a desktop's /run/media/<user>/<uuid> or
 * /media/<user>/<label> becomes its last part, a UUID its first eight
 * characters.
 */
export function mountText(m: string): string {
  let s = m.replace(/^\/(?:run\/)?media\/[^/]+\//, '');
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) s = s.slice(0, 8);
  return s;
}

/** The user's name, else where it is mounted ("/ · /datos"), else the model. */
export function diskName(d: Disk): string {
  if (d.name) return d.name;
  if (d.mounts.length) return d.mounts.slice(0, 3).map(mountText).join(' · ');
  return d.model;
}

/** What tells it apart under its name: the model, and the device when it is named. */
export const diskSub = (d: Disk): string => (d.name || d.mounts.length ? d.model : d.dev ?? '');

export const levelColor = (ctx: Pick<Ctx, 'theme'>, l: Level, ok?: string) => (l === 'alert' ? ctx.theme.colors.alert : l === 'warn' ? ctx.theme.colors.warn : (ok ?? ctx.theme.colors.ok));

/** "55°", and "°C" with `unit`. */
export const tempText = (ctx: Pick<Ctx, 'locale'>, t: number | undefined, unit = false) => (t === undefined ? '–' : `${num(ctx.locale, t)}°${unit ? 'C' : ''}`);

/** The colour of a disk's temperature against its limits. */
export function tempColor(ctx: Ctx, data: DisksData, d: Disk): string {
  const c = ctx.theme.colors;
  if (d.temp === undefined) return c.inkFaint;
  const l = tempLimits(d, data);
  return d.temp >= l.alert ? c.alert : d.temp >= l.warn ? c.warn : c.ink;
}

/** The short word of a problem, for a card's status ("Hot", "PCIe errors"). */
export function problemText(ctx: Ctx, p: Problem): string {
  switch (p.code) {
    case 'temp':
      return ctx.t(p.level === 'alert' ? L('Too hot', 'Demasiado caliente', 'Zu heiß', '严重过热', '嚴重過熱') : L('Hot', 'Caliente', 'Heiß', '过热', '過熱'));
    case 'wear':
      return ctx.t(p.level === 'alert' ? L('Worn out', 'Gastado', 'Verschlissen', '寿命将尽', '壽命將盡') : L('Worn', 'Desgastado', 'Abgenutzt', '磨损较多', '磨損較多'));
    case 'spare':
      return ctx.t(L('Spare low', 'Reserva baja', 'Reserve knapp', '备用空间不足', '備用空間不足'));
    case 'critical':
      return ctx.t(L('Drive warning', 'Aviso del disco', 'Laufwerkswarnung', '磁盘警告', '磁碟警告'));
    case 'media':
      return ctx.t(L('Media errors', 'Errores de medio', 'Medienfehler', '介质错误', '媒體錯誤'));
    case 'aer':
      return ctx.t(L('PCIe errors', 'Errores PCIe', 'PCIe-Fehler', 'PCIe 错误', 'PCIe 錯誤'));
    case 'kernel':
      return ctx.t(L('NVMe errors', 'Errores NVMe', 'NVMe-Fehler', 'NVMe 错误', 'NVMe 錯誤'));
    case 'failing':
      return ctx.t(L('Failing', 'Fallando', 'Fällt aus', '即将故障', '即將故障'));
    case 'sectors':
      return ctx.t(L('Bad sectors', 'Sectores dañados', 'Defekte Sektoren', '坏扇区', '壞軌'));
    case 'state':
      return ctx.t(L('Not responding', 'No responde', 'Reagiert nicht', '无响应', '無回應'));
    case 'link':
      return ctx.t(L('Narrow link', 'Enlace estrecho', 'Schmale Verbindung', '链路降宽', '連結降寬'));
  }
}

export const HEALTHY = L('Healthy', 'Sano', 'Gesund', '健康', '健康');
export const WAITING = L('Reading…', 'Leyendo…', 'Lese…', '正在读取…', '正在讀取…');

/** The worst problem of a disk, or "Healthy". */
export function statusText(ctx: Ctx, d: Disk): string {
  const order = { alert: 0, warn: 1, ok: 2 } as const;
  const p = [...d.problems].sort((a, b) => order[a.level] - order[b.level])[0];
  return p ? problemText(ctx, p) : ctx.t(HEALTHY);
}

/** Why there is nothing: Linux only, nothing found. */
export function noneHint(ctx: Ctx, data: DisksData): string {
  if (data.platform !== 'linux') return ctx.t(L('Linux only for now', 'De momento solo en Linux', 'Vorerst nur unter Linux', '目前仅支持 Linux', '目前僅支援 Linux'));
  return ctx.t(L('No NVMe or SATA disk found', 'No se encuentra ningún disco NVMe o SATA', 'Kein NVMe- oder SATA-Laufwerk gefunden', '未找到 NVMe 或 SATA 磁盘', '未找到 NVMe 或 SATA 磁碟'));
}

/**
 * The largest size, up to `font.size`, at which `text` fits in `maxW`: one
 * measure and a rule of three, then a check.
 */
export function fitText(ctx: Pick<Ctx, 'kit'>, g: Graphics, text: string, maxW: number, font: { size: number; family: string }, min = MIN_PX): number {
  const w = ctx.kit.measureTracked(g, text, { ...font, size: 100 });
  let size = w > 0 ? Math.min(font.size, Math.floor((100 * maxW) / w)) : font.size;
  while (size > min && ctx.kit.measureTracked(g, text, { ...font, size }) > maxW) size--;
  return Math.max(min, size);
}

/** A message in the middle of the box, with a check for the calm ones and a dimmer line under it. */
export function drawMessage(g: Graphics, ctx: Ctx, text: string, o: { check?: boolean; sub?: string } = {}): void {
  const { box, kit, theme } = ctx;
  const c = theme.colors;
  const size = clamp(Math.round(Math.min(box.h * 0.3, box.w / 10)), MIN_PX, 34);
  const icon = o.check ? clamp(Math.round(size * 1.4), 14, 56) : 0;
  const subSize = clamp(Math.round(size * 0.62), MIN_PX, 20);
  const subLines = o.sub && box.h >= size + subSize * 1.6 ? kit.wrapLines(g, o.sub, box.w - (icon && box.w >= icon * 3.5 ? icon + size * 0.5 : 0), Math.max(1, Math.min(3, Math.floor((box.h - size * 1.4) / (subSize * 1.3)))), { size: subSize, family: theme.fonts.sans }) : [];
  const blockH = size + subLines.length * subSize * 1.3 + (subLines.length ? subSize * 0.3 : 0);
  const top = box.y + Math.max(0, (box.h - Math.max(blockH, icon)) / 2);
  let x = box.x;
  if (icon && box.w >= icon * 3.5) {
    drawCheck(g, x, top + (Math.max(blockH, icon) - icon) / 2, icon, c.ok);
    x += icon + Math.round(size * 0.5);
  }
  const textTop = top + (Math.max(blockH, icon) - blockH) / 2;
  const font = { size, family: theme.fonts.sans, color: o.check ? c.ink : c.inkDim };
  kit.drawTracked(g, kit.truncate(g, text, box.x + box.w - x, font), x, textTop + size * 0.85, font);
  const f2 = { size: subSize, family: theme.fonts.sans, color: c.inkFaint };
  subLines.forEach((l: string, i: number) => kit.drawTracked(g, kit.truncate(g, l, box.x + box.w - x, f2), x, textTop + size + subSize * (1.25 + i * 1.3), f2));
}

/** The grid for `n` cells in the box: the arrangement whose cells are biggest, wide rather than tall. */
export function gridFor(w: number, h: number, n: number, gap: number, minCellW = 140): { cols: number; rows: number } {
  let best = { cols: 1, rows: n, score: -1 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cw = (w - gap * (cols - 1)) / cols;
    const ch = (h - gap * (rows - 1)) / rows;
    const score = cols > 1 && cw < minCellW ? -1 : Math.min(cw / 1.5, ch);
    if (score > best.score + 0.5) best = { cols, rows, score };
  }
  return { cols: best.cols, rows: best.rows };
}

/** A date and time as the language writes it: "Sun 16 Nov, 05:17". */
export function dateTime(ctx: Ctx, at: number, o: { weekday?: boolean; time?: boolean } = {}): string {
  let day: string;
  try {
    day = new Intl.DateTimeFormat(ctx.locale, { day: 'numeric', month: 'short', ...(o.weekday ? { weekday: 'short' } : {}) }).format(new Date(at));
  } catch {
    day = new Date(at).toISOString().slice(0, 10);
  }
  return o.time === false ? day : `${day}, ${ctx.fmt.time(at)}`;
}

export const t2 = (ctx: Ctx, l: Localized, vars: Record<string, string | number>) => ctx.t(l).replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
