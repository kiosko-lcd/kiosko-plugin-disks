import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootEnd, classify, devOf, emptyJournal, kernelEvents, parseBoots, scanJournal } from './journal.ts';
import { HOST, enoent, fixture, replay } from './test-helpers.ts';

const BOOT = '83b02d4f41264949a3906dd9d8d56ba4';
const signal = new AbortController().signal;
const listBoots = HOST.runs.find((r) => r.args.includes('--list-boots'))!.stdout;

test('boots of this machine, oldest first', () => {
  const b = parseBoots(listBoots);
  assert.equal(b.length, 7);
  assert.equal(b[0]!.id, '6651a46bcb5f4205bc2ef1162d88153b');
  assert.equal(b[6]!.id, BOOT);
  assert.equal(new Date(b[6]!.first).toISOString(), '2026-11-16T09:27:01.749Z');
});

test('boots from the table of an older journalctl, in local time', () => {
  const b = parseBoots('-1 94443eaa30f44206a60d15902f45119d Sun 2026-11-15 19:46:21 CET—Mon 2026-11-16 05:17:51 CET\n 0 83b02d4f41264949a3906dd9d8d56ba4 Mon 2026-11-16 10:27:01 CET—Mon 2026-11-30 00:53:10 CET\n');
  assert.deepEqual(b.map((x) => x.id), ['94443eaa30f44206a60d15902f45119d', BOOT]);
  assert.equal(b[0]!.last - b[0]!.first, (9 * 3600 + 31 * 60 + 30) * 1000);
});

test('how each past boot of this machine ended: four just stopped, two shut down', () => {
  const ends = HOST.runs.filter((r) => r.args.includes('-b')).map((r) => [r.args[r.args.indexOf('-b') + 1]!.slice(0, 6), bootEnd(r.stdout)]);
  assert.deepEqual(ends, [
    ['6651a4', 'unclean'],
    ['78803f', 'unclean'],
    ['253aba', 'unclean'],
    ['8007fd', 'clean'],
    ['3d0199', 'clean'],
    ['94443e', 'unclean'],
  ]);
  assert.equal(bootEnd(''), 'unknown');
});

test("kernel lines: this boot's NVMe and PCIe start-up messages are not errors", () => {
  assert.deepEqual(kernelEvents(fixture('kernel-boot-host.jsonl')).events, []);
});

test('kernel lines: timeouts, resets, the controller down, removals, I/O and AER errors', () => {
  const { events, last } = kernelEvents(fixture('sample-kernel-errors.jsonl'));
  assert.deepEqual(events.map((e) => [e.kind, e.dev]), [
    ['timeout', 'nvme0'],
    ['timeout', 'nvme0'],
    ['down', 'nvme0'],
    ['power', 'nvme0'],
    ['power', 'nvme0'],
    ['down', '0000:01:00.0'],
    ['removed', 'nvme0'],
    ['ioerror', 'nvme0'],
    ['ioerror', 'nvme0'],
    ['aer', '0000:01:00.0'],
    ['aer', '0000:01:00.0'],
    ['removed', 'nvme1'],
  ]);
  assert.equal(last, 's=1;i=14');
  assert.equal(events[2]!.text, 'controller is down; will reset: CSTS=0xffffffff, PCI_STATUS=0xffff');
  assert.equal(classify('nvme nvme0: 16/0/0 default/read/poll queues'), undefined);
  assert.equal(classify('pcieport 0000:00:06.0: AER: enabled with IRQ 124'), undefined);
  assert.equal(classify('nvme nvme0: resetting controller'), 'reset');
  assert.equal(devOf('EXT4-fs error (device nvme0n1p3): ext4_find_entry'), 'nvme0');
});

test('drops on this machine: four, the last ending 16 Nov 05:17, none since this boot began', async () => {
  const { run, calls } = replay(HOST.runs);
  const cache = emptyJournal();
  const d = await scanJournal({ run, signal, now: HOST.now, boot: BOOT }, cache);
  assert.equal(d.state, 'ok');
  assert.equal(d.drops.length, 4);
  assert.deepEqual(d.drops.map((x) => new Date(x.at).toISOString().slice(0, 16)), ['2026-11-08T19:09', '2026-11-12T16:44', '2026-11-13T09:53', '2026-11-16T04:17']);
  assert.equal(d.drops[3]!.back, d.bootAt);
  assert.equal(d.since, d.bootAt);
  assert.equal(d.sinceIsOldest, undefined);
  assert.ok(d.drops.every((x) => !x.nvme));
  // The first read asks every past boot once and greps the whole journal.
  assert.equal(calls.filter((c) => c.includes(' -b ')).length, 6);
  assert.ok(calls.some((c) => c.includes('--since @T') && c.includes('-g')));

  // The next one, a minute later: no boots asked again, the kernel only after the cursor.
  const again = replay(HOST.runs, { '--after-cursor': { code: 0, stdout: fixture('sample-kernel-errors.jsonl').split('\n').slice(9, 11).join('\n') } });
  const d2 = await scanJournal({ run: again.run, signal, now: HOST.now + 60_000, boot: BOOT }, cache);
  assert.deepEqual(again.calls.filter((c) => !c.includes('-n 1 ')).map((c) => c.split(' ').slice(0, 5).join(' ')), ['journalctl --no-pager -q _TRANSPORT=kernel --after-cursor']);
  assert.deepEqual(d2.events.map((e) => e.kind), ['aer', 'aer']);
});

test('a cursor the journal no longer has: from the last read time instead', async () => {
  const cache = { ...emptyJournal(), cursor: 'gone', scannedAt: HOST.now - 60_000 };
  const { run, calls } = replay(HOST.runs, { '--after-cursor': { code: 1, stderr: 'Failed to seek to cursor: Invalid argument' } });
  await scanJournal({ run, signal, now: HOST.now, boot: BOOT }, cache);
  assert.ok(calls.some((c) => c.includes('--since @T')));
  assert.notEqual(cache.cursor, 'gone');
});

test('without --grep (journalctl built without PCRE): filtered here', async () => {
  const cache = emptyJournal();
  const { run } = replay(HOST.runs, {
    ' -g ': { code: 1, stderr: 'Compiled without pattern matching support' },
    '--output-fields=MESSAGE,_BOOT_ID': { code: 0, stdout: fixture('sample-kernel-errors.jsonl') },
  });
  const d = await scanJournal({ run, signal, now: HOST.now, boot: BOOT }, cache);
  assert.equal(cache.noGrep, true);
  assert.equal(d.events.length, 12);
});

test('the system journal out of reach, no journalctl, a journal of one boot', async () => {
  const denied = replay([], { '--list-boots': { code: 0, stdout: '[]', stderr: 'Hint: You are currently not seeing messages from other users and the system.\n      Users in groups \'adm\', \'systemd-journal\' can see all messages.' } });
  const cache = emptyJournal();
  assert.equal((await scanJournal({ run: denied.run, signal, now: HOST.now, boot: BOOT }, cache)).state, 'denied');
  // Still denied a minute later, when --list-boots isn't asked again.
  assert.equal((await scanJournal({ run: denied.run, signal, now: HOST.now + 60_000, boot: BOOT }, cache)).state, 'denied');
  assert.equal(denied.calls.filter((c) => c.includes('--list-boots')).length, 1);
  const none = replay([], { journalctl: enoent('journalctl') });
  assert.equal((await scanJournal({ run: none.run, signal, now: HOST.now, boot: BOOT }, emptyJournal())).state, 'off');
  const one = replay([], { '--list-boots': { code: 0, stdout: JSON.stringify([{ index: 0, boot_id: BOOT, first_entry: (HOST.now - 3600_000) * 1000, last_entry: HOST.now * 1000 }]) } });
  const d = await scanJournal({ run: one.run, signal, now: HOST.now, boot: BOOT }, emptyJournal());
  assert.equal(d.state, 'volatile');
  assert.equal(d.sinceIsOldest, true);
});
