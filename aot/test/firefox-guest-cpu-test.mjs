// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {guestCpuTrace} from './firefox-guest-cpu.mjs';

const root = mkdtempSync(join(tmpdir(), 'guest-ticks-'));
const log = console.log;
try {
  const dir = join(root, '123');
  mkdirSync(join(dir, 'task/123'), {recursive: true});
  symlinkSync('/usr/lib/firefox-esr/firefox-esr', join(dir, 'exe'));
  function stat(user, system) {
    return `123 (role ) one) R 45 0 0 0 0 0 0 0 0 0 ${user} ${system} 7 9 0 0 2 0 100\n`;
  }
  writeFileSync(join(dir, 'stat'), stat(25, 3));
  writeFileSync(join(dir, 'task/123/stat'), stat(20, 2));
  mkdirSync(join(root, '124'));
  symlinkSync('/usr/bin/perl', join(root, '124/exe'));

  let scans = 0;
  const tab = {
    p: {evaluate: () => performance.now()},
    exec(file, args) {
      assert.equal(args.pop(), '/proc');
      scans++;
      return {exitCode: 0, stdout: execFileSync(file, [...args, root], {encoding: 'utf8'})};
    },
  };
  delete process.env.FIREFOX_GUEST_CPU;
  assert.equal(guestCpuTrace(tab, 'stock', 1, 'first'), null);
  assert.equal(scans, 0);
  process.env.FIREFOX_GUEST_CPU = '1';
  const trace = guestCpuTrace(tab, 'stock', 1, 'first');
  let row;
  console.log = line => { row = JSON.parse(line); };
  await trace('before');
  await trace('probe');
  assert.equal(scans, 1);
  assert.equal(row.point, 'before');
  assert.deepEqual(row.tasks, [{pid: 123, parent: 45, start: 100, user: 25, system: 3,
    waitedUser: 7, waitedSystem: 9, leadUser: 20, leadSystem: 2, name: 'role ) one'}]);
  await trace('toolbar');
  assert.equal(scans, 2);
  assert.equal(row.point, 'toolbar');
} finally {
  console.log = log;
  rmSync(root, {recursive: true, force: true});
}
console.log('Guest process, lead thread and waited child ticks agree. The off setting ran no scan.');
