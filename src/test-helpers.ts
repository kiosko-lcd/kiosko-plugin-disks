/** Fakes for the tests: this machine's recorded files and programs (src/fixtures), replayed. */
import { readFileSync } from 'node:fs';
import { mapFs, type Fs, type Ran, type Run } from './run.ts';

export const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

export interface Recorded {
  now: number;
  runs: { cmd: string; args: string[]; code: number; stdout: string; stderr: string }[];
}

/** A desktop with two WD NVMe drives (an SN850 holding / and /datos, and an older one), captured with scripts/capture-fixtures.ts. */
export const HOST: Recorded = JSON.parse(fixture('runs-host.json'));
export const hostFs = (): Fs => mapFs(JSON.parse(fixture('sysfs-host.json')));

/** Arguments that change from run to run (times, cursors) don't count when matching. */
const norm = (args: string[]) => args.map((a) => a.replace(/^@\d+$/, '@T').replace(/^s=[^;]+;i=.*$/, 'CURSOR')).join(' ');

/**
 * A `Run` answering from recordings; what wasn't recorded exits 1 with
 * nothing (journalctl's "no match"). `calls` keeps what was asked.
 */
export function replay(rec: Recorded['runs'], extra: Record<string, Partial<Ran> | Error> = {}) {
  const calls: string[] = [];
  const run: Run = async (cmd, args) => {
    const key = `${cmd} ${norm(args)}`;
    calls.push(key);
    for (const [k, v] of Object.entries(extra)) {
      if (!key.includes(k)) continue;
      if (v instanceof Error) throw v;
      return { code: 0, stdout: '', stderr: '', ...v };
    }
    const r = rec.find((x) => `${x.cmd} ${norm(x.args)}` === key);
    return r ? { code: r.code, stdout: r.stdout, stderr: r.stderr } : { code: 1, stdout: '', stderr: '' };
  };
  return { run, calls };
}

export const enoent = (cmd: string) => Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: 'ENOENT' });
