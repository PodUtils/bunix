// SPDX-License-Identifier: 0BSD
// Close after a proved release and before compact starts the replacement worker.
import assert from "node:assert/strict";
import { Browser } from "../browser.ts";
import { serve } from "../serve.ts";

const site = await serve(0, {"/":process.env.OUT, "/img/":process.env.IMG});
const browser = await Browser.launch("close-between-" + process.pid);
try {
  let page = browser.ctx.pages()[0];
  await page.goto(`http://127.0.0.1:${site.port}/index.html?mem=256`);
  await page.waitForFunction("window.machine?.state === 'running'");
  await page.evaluate("machine.ready");
  const crash = process.argv[2] === "crash";
  const result = await page.evaluate(async crash => {
    await machine.exec("echo kept >/run/between-workers");
    let first, second;
    const released = Promise.withResolvers();
    const state = event => {
      if (event.detail !== "suspended") return;
      first = machine.saveNow(0);
      machine.write("echo gap-$((4*9)) | tee /run/gap-input\r");
      second = machine.saveNow(0);
      released.resolve();
    };
    machine.addEventListener("state", state);
    try {
      const compact = machine.compact();
      await Promise.race([released.promise, compact]);
      await new Promise(resolve => setTimeout(resolve, 250));
      const held = machine.state;
      if (crash) return {first, second, held};
      machine.goOn();
      const {boot} = await compact;
      const marker = (await machine.exec("cat /run/between-workers")).stdout.trim();
      return {first, second, held, how:boot.how, marker};
    } finally { machine.removeEventListener("state", state); }
  }, crash);
  if (crash) {
    browser.kill("renderer");
    page = await browser.ctx.newPage();
    await page.goto(`http://127.0.0.1:${site.port}/index.html?mem=256`);
    await page.waitForFunction("window.machine?.state === 'running'");
    const recovered = await page.evaluate(async () => {
      await machine.ready;
      const read = async path => (await machine.exec("cat " + path)).stdout.trim();
      return {how:machine.report.how, marker:await read("/run/between-workers"),
        input:await read("/run/gap-input")};
    });
    console.log(JSON.stringify({...result, ...recovered}));
    assert.equal(result.first, true);
    assert.equal(recovered.how, "resumed");
    assert.equal(recovered.marker, "kept");
    assert.ok(!result.second || recovered.input === "gap-36", "acknowledged input did not survive");
  } else {
    await page.waitForFunction("window.text.includes('gap-36')");
    console.log(JSON.stringify({...result, delivered:true}));
    assert.deepEqual(result, {first:true, second:false, held:"suspended", how:"resumed", marker:"kept"});
  }
} finally {
  await browser.close();
  await site.close();
}
