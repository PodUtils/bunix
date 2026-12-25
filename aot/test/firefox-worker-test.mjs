// SPDX-License-Identifier: 0BSD
// Exercise diagnostic calls on a running guest before a Firefox measurement.
import assert from 'node:assert/strict';
import { Bench } from '../../app/test/case.ts';
import { drop } from '../../mem/test/leftovers.ts';

const mode = process.argv[2];
assert.ok(['sample', 'network'].includes(mode), 'choose sample or network');
const x = new Bench('firefox-worker-test');
await x.s.start();
try {
  await x.browser();
  const t = await x.first();
  await t.waitRunning();
  const ask = op => t.p.evaluate(op => bunix.session.machine.ask(op), op);
  if (mode === 'sample') {
    await ask('firefoxSampleStart');
    await t.must("awk 'BEGIN {for (i=0;i<100000;i++) n+=i; print n}'");
    const report = await ask('firefoxSampleEnd');
    assert.equal(report.period, 1000000);
    assert.equal(report.dropped, 0);
    assert.ok(report.samples > 0);
    assert.equal(report.sites.reduce((n, site) => n + site.count, 0), report.samples);
    await assert.rejects(ask('firefoxSampleEnd'), /no start/);
    console.log('Recorded', report.samples, 'guest instruction samples with zero drops.');
  } else {
    const gateway = await t.must("ip -4 route show default | awk 'NR == 1 {print $3}'");
    assert.match(gateway, /^\d{1,3}(?:\.\d{1,3}){3}$/);
    const ping = 'ping -nq -c 1 -W 3 ' + gateway + ' >/dev/null';
    await t.must(ping);
    for (const [op, forwarded] of [['firefoxCountFrames', true], ['firefoxDisconnect', false]]) {
      assert.equal(await ask(op), true);
      let frames;
      try {
        await assert.rejects(ask(op), /trial is active/);
        assert.equal((await t.sh(ping)).exitCode, forwarded ? 0 : 1);
      } finally {
        frames = await ask('firefoxReconnect');
      }
      assert.ok(frames.sent > 0);
      if (forwarded) assert.ok(frames.received > 0);
      await t.must(ping);
      console.log(op, 'sent', frames.sent, 'received', frames.received, 'and restored the card.');
    }
  }
} finally {
  await x.b?.close();
  await x.s.stop();
  drop(x.dir);
}
