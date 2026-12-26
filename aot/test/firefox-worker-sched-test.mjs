// SPDX-License-Identifier: 0BSD
// Identify two workers in one renderer before sampling their CPU counters.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chrome } from '../../app/test/chrome.ts';
import { openWorkerSched, vmWorker, workerSchedChange, workerSchedSample } from './firefox-worker-sched.mjs';

const server = createServer((req, res) => {
  if (req.url.endsWith('.js')) {
    res.setHeader('Content-Type', 'text/javascript');
    res.end("onmessage = () => { let n = 0; for (let i = 0; i < 40000000; i++) n += Math.sqrt(i); postMessage(n); }; postMessage('ready');");
  } else {
    res.end("<script>let replies = 0; const workers = ['vm-worker.js', 'other.js'].map(url => new Worker(url)); for (const w of workers) w.onmessage = () => replies++;</script>");
  }
});
const dir = await mkdtemp(join(tmpdir(), 'firefox-sched-'));
let browser;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = await Chrome.launch(dir);
  const page = await browser.ctx.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.waitForFunction(() => replies === 2);
  const session = await browser.ctx.browser().newBrowserCDPSession();
  const target = vmWorker(page);
  const other = page.workers().find(w => w.url().endsWith('/other.js'));
  await using vm = await openWorkerSched(session, target, true);
  await using idle = await openWorkerSched(session, other, true);
  assert.notEqual((await vm.stat()).ino, (await idle.stat()).ino);
  const before = await workerSchedSample(vm), idleBefore = await workerSchedSample(idle);
  await page.evaluate(() => workers[0].postMessage('run'));
  await page.waitForFunction(() => replies === 3);
  const run = workerSchedChange(before, await workerSchedSample(vm));
  const background = workerSchedChange(idleBefore, await workerSchedSample(idle));
  assert.ok(run.slices > 0 && run.runningMs > background.runningMs);
  await session.detach();
  console.log('Two marks identified separate worker threads. The selected worker ran the job.');
} finally {
  try {
    await browser?.close();
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, {recursive: true, force: true});
  }
}
