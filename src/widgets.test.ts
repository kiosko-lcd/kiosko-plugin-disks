import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import * as kit from '@loksly/lcd-canvas-kit';
import { THEMES, createBaseContext, defaultsOf } from '@kiosko/sdk';
import { widgetState } from '@kiosko/sdk/testing';
import { MIN_PX, SOURCE, mountText } from './common.ts';
import { demoData } from './demo.ts';
import { emptyMemo } from './read.ts';
import { readSource } from './source.ts';
import { emptyStore } from './state.ts';
import { HOST, hostFs, replay } from './test-helpers.ts';
import type { DisksData } from './types.ts';
import { drops, health, linkText, temperature } from './widgets.ts';

const theme = THEMES[0]!;
type W = typeof health | typeof drops | typeof temperature;

/** This machine's data, as the source read it from the recordings. */
async function hostData(): Promise<DisksData> {
  let s = emptyStore();
  const { run } = replay(HOST.runs);
  return readSource({ disks: [], names: {}, tempWarn: 0, tempAlert: 0, wearWarn: 80, wearAlert: 95, showAlerts: true }, { now: HOST.now, signal: new AbortController().signal }, { run, fs: hostFs(), platform: 'linux', memo: emptyMemo(), state: { load: async () => s, save: async (n) => void (s = n) } });
}

/** Paints a widget and returns every text drawn, with its size. */
function paint(w: W, data: DisksData | undefined, size: [number, number], locale: string, options: Record<string, unknown> = {}, now = data?.at ?? HOST.now) {
  const texts: { text: string; size: number }[] = [];
  const spy = { ...kit, drawTracked: (g: never, text: string, x: number, y: number, o: { size: number }) => (texts.push({ text, size: o.size }), kit.drawTracked(g, text, x, y, o as never)) };
  const g = createCanvas(size[0], size[1]).getContext('2d');
  const opts = { ...(defaultsOf(w.options as never) as Record<string, unknown>), ...options };
  w.render(g as never, { ...createBaseContext({ now, locale }), options: opts, data: undefined, sources: data ? { [SOURCE]: data } : {}, working: true, box: { x: 0, y: 0, w: size[0], h: size[1] }, theme, fonts: theme.fonts, kit: spy, canvas: { createCanvas }, preview: true } as never);
  return texts;
}
const join = (t: { text: string }[]) => t.map((x) => x.text).join(' | ');

const SIZES: [number, number][] = [[1920, 462], [600, 440], [480, 320], [172, 320], [320, 110], [200, 60], [160, 24]];
const LOCALES = ['en', 'es', 'de', 'zh-Hant', 'zh-Hans'];

test('nothing under 11 px, in every language and size, with real, demo, no and denied data; something is painted', async () => {
  const host = await hostData();
  const now = HOST.now;
  for (const locale of LOCALES) {
    const demo = demoData(now, locale);
    const denied: DisksData = { ...host, drops: { state: 'denied', boots: [], drops: [], events: [] } };
    const empty: DisksData = { ...demo, disks: [] };
    for (const size of SIZES)
      for (const w of [health, drops, temperature] as W[])
        for (const data of [host, demo, denied, empty, undefined]) {
          const texts = paint(w, data, size, locale, {}, now);
          assert.ok(texts.length > 0, `${w.id} ${size} ${locale} paints`);
          assert.deepEqual(texts.filter((t) => t.size < MIN_PX), [], `${w.id} ${size.join('x')} ${locale}`);
        }
  }
});

test('health: this machine, its two drives by where they are mounted, temperature against its limit', async () => {
  const t = join(paint(health, await hostData(), [480, 320], 'en'));
  for (const s of ['/ · /datos', 'Healthy', '55°', 'limit 84°', 'Wear', '1%', 'Spare', '100%', 'fc07c77c', '46°', 'limit 80°']) assert.ok(t.includes(s), `${s} in ${t}`);
  // On a strip, the PCIe link, AER kept by the BIOS and APST off show too.
  const wide = join(paint(health, await hostData(), [1920, 462], 'es'));
  for (const s of ['Sano', 'Desgaste', '4.0 ×4', 'en BIOS', 'Apagados bruscos', '212']) assert.ok(wide.includes(s), `${s} in ${wide}`);
  assert.equal(mountText('/run/media/user/fc07c77c-9c94-4e0e-ab46-86b6c62eeb43'), 'fc07c77c');
});

test('health: the worst problem in words, urgent only when red', () => {
  const now = HOST.now;
  const d = demoData(now, 'en');
  assert.match(join(paint(health, d, [600, 440], 'en')), /Hot \| Games.*71°.*2 \| Kernel errors/);
  const o = { disks: [], rows: 0 };
  assert.equal(widgetState(health, 'urgent', { sources: { [SOURCE]: d }, options: o } as never), false);
  const red = { ...d, disks: d.disks.map((x, i) => (i === 1 ? { ...x, level: 'alert' as const } : x)) };
  assert.equal(widgetState(health, 'urgent', { sources: { [SOURCE]: red }, options: o } as never), true);
  // One line per disk when rows are asked for.
  assert.match(join(paint(health, d, [480, 240], 'en', { rows: 3 })), /41° \| 3% \| System \| 71° \| Hot \| Games/);
});

test('drops: 13 days on this machine, the last one and how many lately', async () => {
  const data = await hostData();
  const now = Date.parse('2026-11-30T01:00:00+01:00');
  const t = join(paint(drops, data, [600, 440], 'en', {}, now));
  assert.match(t, /13 \| days/);
  assert.match(t, /without a crash since Nov 16/);
  assert.match(t, /Last: Mon, Nov 16, .* · off 5 h 09/);
  assert.match(t, /4 in the last 30 days/);
  assert.match(t, /nvme0 · PCIe 4\.0 ×4 · AER by BIOS · APST off · ASPM off/);
  const es = join(paint(drops, data, [480, 320], 'es', {}, now));
  assert.match(es, /13 \| días/);
  assert.match(es, /sin cuelgues/);
  const zh = join(paint(drops, data, [480, 320], 'zh-Hans', {}, now));
  assert.match(zh, /13 \| 天/);
  // On one line.
  assert.match(join(paint(drops, data, [320, 40], 'en', {}, now)), /13 days \| without a crash · Last/);
});

test('drops: no journal, a journal of one boot, not Linux: each says so, the links stay', async () => {
  const data = await hostData();
  const denied = join(paint(drops, { ...data, drops: { state: 'denied', boots: [], drops: [], events: [] } }, [600, 440], 'en'));
  assert.match(denied, /Can't read the system journal.*adm or systemd-journal/);
  assert.match(denied, /nvme0 · PCIe 4\.0/);
  assert.match(join(paint(drops, { ...data, drops: { state: 'volatile', boots: [], drops: [], events: [] } }, [480, 320], 'en')), /keeps no earlier boots/);
  assert.match(join(paint(drops, { ...data, disks: [], platform: 'win32', drops: { state: 'off', boots: [], drops: [], events: [] } }, [480, 320], 'en')), /Linux only for now/);
});

test('drops: urgent for twelve hours after coming back from one', () => {
  const now = HOST.now;
  const d = demoData(now, 'en');
  assert.equal(widgetState(drops, 'urgent', { sources: { [SOURCE]: d } } as never), false);
  const back = { ...d, drops: { ...d.drops, bootAt: now - 3600_000, drops: [...d.drops.drops, { boot: 'x', at: now - 5 * 3600_000, back: now - 3600_000, nvme: false }] } };
  assert.equal(widgetState(drops, 'urgent', { sources: { [SOURCE]: back } } as never), true);
});

test('temperature: now, the range and the limit; the line only with half an hour of readings', async () => {
  const now = HOST.now;
  const t = join(paint(temperature, demoData(now, 'en'), [480, 320], 'en'));
  assert.match(t, /41°.*System.*37–42° · limit 82°/);
  const host = join(paint(temperature, await hostData(), [480, 320], 'en'));
  assert.match(host, /55°.*limit 84°.*The line fills in/);
});

test('the PCIe link: as it runs, and what it could be when it runs slower or narrower', () => {
  const d = demoData(HOST.now, 'en').disks[0]!;
  assert.equal(linkText(d), '4.0 ×4');
  assert.equal(linkText({ ...d, pcie: { ...d.pcie!, gts: 8, width: 2 } }), '3.0 ×2 / 4.0 ×4');
});
