// SPDX-License-Identifier: 0BSD
// A close cannot certify bytes that still wait on the page.
import assert from "node:assert/strict";
import { Browser } from "../browser.ts";
import { serve } from "../serve.ts";

const server = await serve(0, { "/": process.env.OUT, "/img/": process.env.IMG });
const browser = await Browser.launch("input-at-close-" + process.pid);
try {
  const page = browser.ctx.pages()[0];
  await page.goto(`http://127.0.0.1:${server.port}/index.html?mem=256`);
  await page.waitForFunction(() => {
    const output = window.text?.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
    return window.machine?.state === "running" && /[$#] $/.test(output);
  }, null, { timeout: 90000 });
  const saved = await page.evaluate(async () => {
    await machine.freeze();
    machine.write("echo queued-$((6*7))\r");
    const result = machine.saveNow(900);
    machine.goOn();
    return result;
  });
  await page.waitForFunction("window.text.includes('queued-42')", null, { timeout: 30000 });
  const repeat = await page.evaluate(() => {
    // The page is running. The worker holds the guest for the first close.
    const first = machine.saveNow(5000);
    machine.write("echo later-$((6*9))\r");
    const second = machine.saveNow(900);
    machine.goOn();
    return { first, second };
  });
  await page.waitForFunction("window.text.includes('later-54')", null, { timeout: 30000 });
  console.log(JSON.stringify({ saved, ...repeat, delivered: true }));
  assert.equal(saved, false, "a successful close omitted queued console input");
  assert.equal(repeat.first, true, "the first close must have a proved save");
  assert.equal(repeat.second, false, "a second close used the save from before the input");
} finally {
  await browser.close();
  await server.close();
}
