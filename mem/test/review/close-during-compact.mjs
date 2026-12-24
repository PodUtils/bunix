// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { Browser } from "../browser.ts";
import { serve } from "../serve.ts";
const server = await serve(0, {"/": process.env.OUT, "/img/": process.env.IMG});
const browser = await Browser.launch("close-compact-" + process.pid);
try {
  const page = browser.ctx.pages()[0];
  await page.goto(`http://127.0.0.1:${server.port}/index.html?manual&mem=256`);
  await page.waitForFunction("typeof window.start === 'function'");
  await page.evaluate(async worker => { await window.start({vmWorker:worker}); }, process.argv[2] || "vm-worker.js");
  assert.equal(await page.evaluate("machine.exec('echo before > /root/before && sync').then(r => r.exitCode)"), 0);
  const result = await page.evaluate(async () => {
    const original = Worker.prototype.postMessage;
    const on = machine.goOn.bind(machine);
    let continued = false, saved;
    machine.goOn = () => { continued = true; on(); };
    Worker.prototype.postMessage = function(message, ...rest) {
      original.call(this, message, ...rest);
      if (message.op === "release") {
        saved = machine.saveNow(900);
      }
    };
    try {
      const released = Promise.withResolvers();
      machine.addEventListener("state", e => {
        if (e.detail === "suspended") released.resolve();
      });
      const compact = machine.compact();
      await Promise.race([released.promise, compact]);
      await new Promise(resolve => setTimeout(resolve, 100));
      if (machine.state !== "suspended") {
        await compact;
        const write = await machine.exec("echo after > /root/after && sync && cat /root/after");
        return { saved, continued, state: machine.state, answer: write.stdout.trim(),
          savedForDisk: (await machine.refresh()).saved };
      }
      const hold = { saved, continued, state: machine.state };
      machine.goOn();
      const { boot } = await compact;
      const command = await machine.exec("cat /root/before");
      return { ...hold, resumed: boot.how, answer: command.stdout.trim() };
    } finally { Worker.prototype.postMessage = original; }
  });
  console.log(JSON.stringify(result));
  assert.equal(result.saved, true, "the close was acknowledged");
  assert.equal(result.continued, false, "the page has not called goOn");
  assert.equal(result.state, "suspended");
  assert.equal(result.resumed, "resumed");
  assert.equal(result.answer, "before");
} finally { await browser.close(); await server.close(); }
