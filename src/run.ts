/**
 * How the plugin touches the machine, passed in so tests give fakes: it runs
 * three programs (busctl, journalctl, smartctl) and reads files under /sys
 * and /proc. Nothing here writes, and nothing asks for more rights.
 */
import { execFile } from 'node:child_process';
import { readFile, readdir, readlink } from 'node:fs/promises';

export interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a program and gives its output and exit code; throws only when it can't start (`code: 'ENOENT'`) or is aborted. */
export type Run = (cmd: string, args: string[], o: { signal: AbortSignal; timeoutMs: number }) => Promise<Ran>;

/** Read-only access to files: `undefined` when the file is missing or can't be read. */
export interface Fs {
  read(path: string): Promise<string | undefined>;
  list(dir: string): Promise<string[]>;
  link(path: string): Promise<string | undefined>;
}

/** The real `Run`: execFile with the C locale, no shell. */
export const execRun: Run = (cmd, args, { signal, timeoutMs }) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { signal, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, LC_ALL: 'C', LANG: 'C', SYSTEMD_COLORS: '0', SYSTEMD_PAGER: '' } }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: unknown; killed?: boolean }) | null;
      if (e && (typeof e.code !== 'number' || e.killed || signal.aborted)) return reject(e);
      resolve({ code: e ? (e.code as unknown as number) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });

/** The real `Fs`. */
export const realFs: Fs = {
  async read(path) {
    try {
      return await readFile(path, 'utf8');
    } catch {
      return undefined;
    }
  },
  async list(dir) {
    try {
      return (await readdir(dir)).sort();
    } catch {
      return [];
    }
  },
  async link(path) {
    try {
      return await readlink(path);
    } catch {
      return undefined;
    }
  },
};

/** An `Fs` over a map of path → content (tests, and the fixtures captured from a real machine). Links are `{ "->": target }`. */
export function mapFs(files: Record<string, string | { '->': string }>): Fs {
  const keys = Object.keys(files);
  return {
    read: async (p) => {
      const v = files[p];
      return typeof v === 'string' ? v : undefined;
    },
    list: async (dir) => {
      const pre = dir.endsWith('/') ? dir : `${dir}/`;
      return [...new Set(keys.filter((k) => k.startsWith(pre)).map((k) => k.slice(pre.length).split('/')[0]!))].sort();
    },
    link: async (p) => {
      const v = files[p];
      return v && typeof v === 'object' ? v['->'] : undefined;
    },
  };
}

/** The first line of an error, short. */
export const firstLine = (s: string) => (s.trim().split('\n')[0] ?? '').slice(0, 200);
