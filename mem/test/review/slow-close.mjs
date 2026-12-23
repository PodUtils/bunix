// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { Browser } from "../browser.ts";
import { serve } from "../serve.ts";

const server = await serve(0, {"/":process.env.OUT,"/img/":process.env.IMG});
const browser = await Browser.launch("slow-close-" + process.pid);
try {
  const page = browser.ctx.pages()[0];
  await page.goto(`http://127.0.0.1:${server.port}/index.html?manual&mem=256`);
  await page.waitForFunction("typeof window.start === 'function'");
  await page.evaluate(async worker => {
    const bus = window.barrier = new BroadcastChannel("save-barrier");
    bus.onmessage = () => window.barrierWaits = true;
    const prelude = `
      const bus = new BroadcastChannel("save-barrier");
      const gate = Promise.withResolvers();
      bus.onmessage = () => gate.resolve();
      const get = FileSystemDirectoryHandle.prototype.getDirectoryHandle;
      FileSystemDirectoryHandle.prototype.getDirectoryHandle = async function(name, opts) {
        if (this.name === "machine" && name.startsWith("churn-")) {
          bus.postMessage("waiting");
          await gate.promise;
        }
        return get.call(this,name,opts);
      };

    `;
    const moduleUrl = source => URL.createObjectURL(new Blob([source], {type:"text/javascript"}));
    const blob = moduleUrl("import " + JSON.stringify(moduleUrl(prelude)) + "; import " +
      JSON.stringify(new URL(worker,location.href).href) + ";");
    const machine = await window.start({makeWorker:(url,name) => new Worker(name === "kernel" ? blob : url,{type:"module",name})});
    await machine.ready;
  }, process.argv[2] || "vm-worker.js");
  await page.waitForFunction("window.barrierWaits");
  const ack = await page.evaluate("machine.saveNow(900)");
  await page.waitForFunction("machine.refresh().then(s => s.fresh)");
  await page.evaluate("machine.goOn()");
  await new Promise(r => setTimeout(r,1700));
  const held = await page.evaluate("machine.refresh().then(s => s.fresh)");
  await page.evaluate("window.barrier.postMessage('release')");
  await page.waitForFunction("machine.refresh().then(s => !s.fresh)", null, {timeout:20000});
  console.log(JSON.stringify({ack, stillFrozenAfterGoOn:held, runsAfterNameSync:true}));
  assert.equal(held,false,"goOn must let the guest run after a cancelled close");
} finally { await browser.close(); await server.close(); }
