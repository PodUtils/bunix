// SPDX-License-Identifier: 0BSD
// Compare the save status with the next boot after a failed write.
import assert from "node:assert/strict";
import { Browser } from "../browser.ts";
import { serve } from "../serve.ts";
import { DATA } from "../../src/snaphead.ts";
import { FRAME_HEAD } from "../../src/codec.ts";

const mode = process.argv[2];
assert.ok(["healthy", "damage"].includes(mode));
const server = await serve(0, { "/": process.env.OUT, "/img/": process.env.IMG });
const browser = await Browser.launch("quota-after-proof-" + process.pid);
try {
  let page = browser.ctx.pages()[0];
  const url = `http://127.0.0.1:${server.port}/index.html?manual&mem=256`;
  async function open() {
    await page.goto(url);
    await page.waitForFunction("typeof window.start === 'function'");
  }
  await open();
  await page.evaluate(async ([offset, dataStart]) => {
    const prelude = `
      const bus = new BroadcastChannel("quota-test");
      const originalOpen = FileSystemFileHandle.prototype.createSyncAccessHandle;
      const originalWrite = FileSystemSyncAccessHandle.prototype.write;
      const files = new WeakSet();
      let base, full = false;
      FileSystemFileHandle.prototype.createSyncAccessHandle = async function(...args) {
        const file = await originalOpen.apply(this, args);
        if (this.name === "snapshot" || this.name === "snapshot-2") files.add(file);
        if (this.name === "snapshot") base = file;
        return file;
      };
      FileSystemSyncAccessHandle.prototype.write = function(bytes, options) {
        if (full && files.has(this) && options.at >= ${dataStart}) {
          throw new DOMException("no room for snapshot data", "QuotaExceededError");
        }
        return originalWrite.call(this, bytes, options);
      };
      bus.onmessage = ({data}) => {
        if (data === "damage") {
          const byte = new Uint8Array(1), pos = {at: ${offset}};
          if (base.read(byte, pos) !== 1) throw new Error("short read");
          byte[0] ^= 1;
          base.write(byte, pos);
          base.flush();
        }
        full = true;
        bus.postMessage("armed");
      };
    `;
    const blob = s => URL.createObjectURL(new Blob([s], {type:"text/javascript"}));
    const bus = new BroadcastChannel("quota-test");
    window.arm = mode => new Promise(resolve => {
      bus.onmessage = e => resolve(e.data);
      bus.postMessage(mode);
    });
    const m = await window.start({data: undefined, makeWorker(url, name) {
      const src = name === "kernel" ? blob("import " + JSON.stringify(blob(prelude)) +
        "; import " + JSON.stringify(String(url))) : url;
      return new Worker(src, {type:"module", name});
    }});
    await m.ready;
  }, [DATA + FRAME_HEAD, DATA]);
  assert.equal(await page.evaluate("machine.exec('echo saved >/run/review-quota').then(r => r.exitCode)"), 0);
  await page.evaluate("machine.freeze().then(() => true)");
  assert.equal(await page.evaluate("machine.saveNow(5000)"), true);
  assert.equal(await page.evaluate(m => window.arm(m), mode), "armed");
  const observed = await page.evaluate(async () => {
    machine.goOn();
    await machine.resume();
    const before = (await machine.refresh()).saved;
    const err = await machine.freeze().then(() => "accepted", e => ({code:e.code, detail:e.detail}));
    return {before, err, reported: (await machine.refresh()).saved};
  });
  browser.kill("renderer");
  page = await browser.ctx.newPage();
  await open();
  await page.evaluate("window.start({data: undefined}).then(m => m.ready)");
  const { how, why } = await page.evaluate("machine.report");
  assert.equal(await page.evaluate("machine.refresh().then(s => s.saved)"), mode === "healthy");
  const marker = await page.evaluate("machine.exec('cat /run/review-quota').then(r => r.stdout.trim())");
  console.log(JSON.stringify({mode, ...observed, how, why, marker}));
  assert.equal(observed.before, true);
  assert.match(observed.err.detail, /no room for snapshot data/);
  assert.equal(marker, mode === "healthy" ? "saved" : "");
  assert.equal(observed.reported, how === "resumed");
  assert.equal(observed.err.code, "disk-full");
} finally {
  await browser.close();
  await server.close();
}
