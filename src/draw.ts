/**
 * Icons, the status dot, the temperature line and the boot timeline, drawn
 * with canvas paths (the panel's fonts have no emoji).
 */
import type { Graphics } from '@kiosko/sdk';

function pen(g: Graphics, s: number, color: string): void {
  g.strokeStyle = color;
  g.fillStyle = color;
  g.lineWidth = Math.max(1.2, s * 0.09);
  g.lineCap = 'round';
  g.lineJoin = 'round';
}

/** A filled dot of diameter `s` centred at (cx, cy). */
export function drawDot(g: Graphics, cx: number, cy: number, s: number, color: string): void {
  g.save();
  g.fillStyle = color;
  g.beginPath();
  g.arc(cx, cy, s / 2, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

/** A check mark in a circle, for the calm states. */
export function drawCheck(g: Graphics, x: number, y: number, s: number, color: string): void {
  g.save();
  pen(g, s, color);
  g.beginPath();
  g.arc(x + s / 2, y + s / 2, s * 0.42, 0, Math.PI * 2);
  g.stroke();
  g.beginPath();
  g.moveTo(x + s * 0.3, y + s * 0.52);
  g.lineTo(x + s * 0.45, y + s * 0.66);
  g.lineTo(x + s * 0.71, y + s * 0.38);
  g.stroke();
  g.restore();
}

/**
 * A line of the values in the box, scaled to their range (at least
 * `minRange`), with a faint area under it; a dashed line at `mark` when it
 * falls inside. Gaps (null) break the line.
 */
export function drawSparkline(
  g: Graphics,
  values: (number | null)[],
  x: number,
  y: number,
  w: number,
  h: number,
  o: { color: string; area: string; minRange: number; mark?: number; markColor?: string; lineWidth?: number },
): void {
  const real = values.filter((v): v is number => v != null);
  if (!real.length || w < 4 || h < 4) return;
  let lo = Math.min(...real);
  let hi = Math.max(...real);
  if (hi - lo < o.minRange) {
    const mid = (hi + lo) / 2;
    lo = mid - o.minRange / 2;
    hi = mid + o.minRange / 2;
  }
  const lw = o.lineWidth ?? Math.max(1.5, Math.min(3, h * 0.05));
  const top = y + lw;
  const span = h - lw * 2;
  const px = (i: number) => x + (values.length === 1 ? w : (i / (values.length - 1)) * w);
  const py = (v: number) => top + span - ((v - lo) / (hi - lo)) * span;
  g.save();
  if (o.mark !== undefined && o.mark >= lo && o.mark <= hi) {
    g.strokeStyle = o.markColor ?? o.color;
    g.lineWidth = Math.max(1, lw * 0.6);
    g.setLineDash([Math.max(3, lw * 2), Math.max(3, lw * 2)]);
    g.beginPath();
    g.moveTo(x, py(o.mark));
    g.lineTo(x + w, py(o.mark));
    g.stroke();
    g.setLineDash([]);
  }
  const runs: [number, number][][] = [];
  let run: [number, number][] = [];
  values.forEach((v, i) => {
    if (v == null) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push([px(i), py(v)]);
  });
  if (run.length) runs.push(run);
  for (const r of runs) {
    if (r.length === 1) {
      g.fillStyle = o.color;
      g.beginPath();
      g.arc(r[0]![0], r[0]![1], lw * 1.4, 0, Math.PI * 2);
      g.fill();
      continue;
    }
    g.beginPath();
    g.moveTo(r[0]![0], y + h);
    for (const [a, b] of r) g.lineTo(a, b);
    g.lineTo(r[r.length - 1]![0], y + h);
    g.closePath();
    g.fillStyle = o.area;
    g.fill();
    g.beginPath();
    r.forEach(([a, b], i) => (i ? g.lineTo(a, b) : g.moveTo(a, b)));
    g.strokeStyle = o.color;
    g.lineWidth = lw;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.stroke();
  }
  g.restore();
}

/**
 * Boots on a time line from `from` to `to`: each one a bar while the
 * computer ran, a gap while it was off, and a red tick (taller) where one
 * ended without shutting down.
 */
export function drawTimeline(
  g: Graphics,
  boots: { first: number; last: number; end: string }[],
  from: number,
  to: number,
  x: number,
  y: number,
  w: number,
  h: number,
  o: { up: string; drop: string; base: string },
): void {
  if (w < 10 || h < 4 || to <= from) return;
  const px = (t: number) => x + ((Math.max(from, Math.min(to, t)) - from) / (to - from)) * w;
  const barH = Math.max(3, Math.round(h * 0.34));
  const cy = y + h / 2;
  g.save();
  g.fillStyle = o.base;
  g.fillRect(x, cy - Math.max(1, barH * 0.12), w, Math.max(1, barH * 0.24));
  for (const b of boots) {
    if (b.last < from || b.first > to) continue;
    const a = px(b.first);
    const e = px(b.end === 'running' ? to : b.last);
    g.fillStyle = o.up;
    g.fillRect(a, cy - barH / 2, Math.max(1.5, e - a - 1), barH);
  }
  const tick = Math.max(2, Math.round(w / 220));
  for (const b of boots) {
    if (b.end !== 'unclean' || b.last < from || b.last > to) continue;
    const e = px(b.last);
    g.fillStyle = o.drop;
    g.fillRect(Math.min(x + w - tick, e - tick / 2), y, tick, h);
  }
  g.restore();
}

/** A small drive (an M.2 stick): for messages about disks. */
export function drawDrive(g: Graphics, x: number, y: number, s: number, color: string): void {
  g.save();
  pen(g, s, color);
  const u = s / 24;
  g.beginPath();
  g.rect(x + 2 * u, y + 7 * u, 20 * u, 10 * u);
  g.stroke();
  g.fillRect(x + 5 * u, y + 10 * u, 5 * u, 4 * u);
  g.fillRect(x + 12 * u, y + 10 * u, 5 * u, 4 * u);
  g.beginPath();
  g.arc(x + 20 * u, y + 12 * u, 0.9 * u, 0, Math.PI * 2);
  g.fill();
  g.restore();
}
