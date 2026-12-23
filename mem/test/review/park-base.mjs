// SPDX-License-Identifier: 0BSD
// Check the work in RAM after an acknowledged freeze and renderer exit.
import assert from "node:assert/strict";
import { Browser } from "../browser.ts";
import { serve } from "../serve.ts";
import { DATA } from "../../src/snaphead.ts";
import { FRAME_HEAD } from "../../src/codec.ts";

const mode = process.argv[2];
assert.ok(["healthy", "damage"].includes(mode), "select healthy or damage");
const damage = mode === "damage";
const server = await serve(0, { "/": process.env.OUT, "/img/": process.env.IMG });
const browser = await Browser.launch("park-base-" + process.pid);
try {
  const url = `http://127.0.0.1:${server.port}/index.html?manual&mem=256`;
  let page = browser.ctx.pages()[0];
  await page.goto(url);
  await page.waitForFunction("typeof window.start === 'function'");
  await page.evaluate(async offset => {
    const bus = new BroadcastChannel("storage-test");
    window.storageRequest = action => new Promise(resolve => {
      bus.onmessage = event => resolve(event.data);
      bus.postMessage(action);
    });
    const prelude = `
      const bus = new BroadcastChannel("storage-test");
      const open = FileSystemFileHandle.prototype.createSyncAccessHandle;
      const files = new WeakSet();
      const read = FileSystemSyncAccessHandle.prototype.read;
      let snapshot, bytes = 0, readMs = 0;
      FileSystemSyncAccessHandle.prototype.read = function(...args) {
        if (!files.has(this)) return read.apply(this, args);
        const start = performance.now();
        const n = read.apply(this, args);
        readMs += performance.now() - start;
        bytes += n;
        return n;
      };
      FileSystemFileHandle.prototype.createSyncAccessHandle = async function(...args) {
        const file = await open.apply(this, args);
        if (this.name === "snapshot" || this.name === "snapshot-2") files.add(file);
        if (this.name === "snapshot") snapshot = file;
        return file;
      };
      bus.onmessage = ({ data }) => {
        if (data === "reset") {
          bytes = readMs = 0;
          return bus.postMessage("ready");
        }
        if (data === "measure") return bus.postMessage({ bytes, readMs });
        const byte = new Uint8Array(1), pos = { at: ${offset} };
        if (snapshot.read(byte, pos) !== 1) throw new Error("short read");
        byte[0] ^= 1;
        if (snapshot.write(byte, pos) !== 1) throw new Error("short write");
        snapshot.flush();
        bus.postMessage("written");
      };
    `;
    const blob = source => URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const m = await window.start({ makeWorker(url, name) {
      const src = name === "kernel" ? blob("import " + JSON.stringify(blob(prelude)) +
        "; import " + JSON.stringify(String(url))) : url;
      return new Worker(src, { type: "module", name });
    } });
    await m.ready;
  }, DATA + FRAME_HEAD);
  await page.evaluate("machine.freeze().then(() => true)");
  assert.equal(await page.evaluate("machine.saveNow(4000)"), true);
  await page.evaluate("machine.goOn(); machine.resume()");
  const marker = await page.evaluate("machine.exec('echo revised >/run/review-work; cat /run/review-work')");
  assert.equal(marker.stdout.trim(), "revised");
  if (damage) assert.equal(await page.evaluate("storageRequest('flip')"), "written");
  await page.evaluate("storageRequest('reset')");
  const saved = await page.evaluate("machine.freeze()");
  const reads = await page.evaluate("storageRequest('measure')");
  browser.kill("renderer");
  page = await browser.ctx.newPage();
  await page.goto(url);
  await page.waitForFunction("typeof window.start === 'function'");
  await page.evaluate("window.start().then(m => m.ready)");
  const how = await page.evaluate("machine.report.how");
  const work = await page.evaluate("machine.exec('cat /run/review-work')");
  console.log(JSON.stringify({ damage, named: saved.named, how, work: work.stdout.trim(), reads, saveMs: saved.ms, pages: saved.pages }));
  assert.equal(how, "resumed");
  assert.equal(work.stdout.trim(), "revised");
} finally {
  await browser.close();
  await server.close();
}
