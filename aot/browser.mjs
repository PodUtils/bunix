// SPDX-License-Identifier: 0BSD
// Run ELFs in the kwemu harness in Chromium, each in a new worker.
// UNKERNEL: unkernel sources. PLAYWRIGHT: directory with playwright-core.
// PLAYWRIGHT_BROWSERS_PATH: where its browser is.
// usage: node browser.mjs [--rounds N] [--headed] HARNESS JOBS.json
// JOBS: [{ name, pack: DIR | null, elf, args: [string], n }]. The jobs take
// turns in each round. Prints best and median time, the rate n / best, and
// whether all jobs with the same args gave the same output.
import { createServer } from "node:http";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
const argv = process.argv.slice(2);
let rounds = 3, headless = true;
while (argv[0]?.startsWith("--")) {
  const a = argv.shift();
  if (a === "--rounds") rounds = Number(argv.shift());
  else if (a === "--headed") headless = false;
  else throw new Error(`unknown option ${a}`);
}
const [harness, jobFile] = argv;
const jobs = JSON.parse(readFileSync(jobFile, "utf8"));
const here = new URL(".", import.meta.url).pathname;
const files = {
  "/": ["text/html", "<!doctype html><title>kwemu harness</title>"],
  "/node-fs.mjs": ["text/javascript", "export const writeFileSync = () => {};"],
  "/harness.wasm": ["application/wasm", null, harness],
};
files["/pack.mjs"] = ["text/javascript", stripTypeScriptTypes(readFileSync(`${process.env.UNKERNEL}/js/core/pack.ts`, "utf8"))];
for (const f of ["harness.mjs", "browser-worker.mjs"]) files[`/${f}`] = ["text/javascript", null, here + f];
const jitHost = readFileSync(`${process.env.UNKERNEL}/test/kwemu-jit-host.mjs`, "utf8").replace('"node:fs"', '"./node-fs.mjs"');
files["/jit-host.mjs"] = ["text/javascript", jitHost];
jobs.forEach((j, i) => {
  files[`/${i}/elf`] = ["application/octet-stream", null, j.elf];
  if (j.pack) files[`/${i}/pack.wasm`] = ["application/wasm", null, `${j.pack}/pack.wasm`];
});
const server = createServer(async (req, res) => {
  const f = files[req.url];
  if (!f) return res.writeHead(404).end();
  const headers = { "content-type": f[0], "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
  res.writeHead(200, headers).end(f[1] ?? await readFile(f[2]));
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const { chromium } = createRequire(`${process.env.PLAYWRIGHT}/`)("playwright-core");
const browser = await chromium.launch({ headless, args: process.env.CHROME_ARGS?.split(" ") ?? [] });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/`);
const got = jobs.map(() => ({ ms: [], out: new Set() }));
for (let r = 0; r < rounds; r++) {
  for (const [i, j] of jobs.entries()) {
    const x = await page.evaluate(({ i, name, args, pack }) => new Promise((ok, no) => {
      const w = new Worker("/browser-worker.mjs", { type: "module" });
      w.onmessage = (e) => { w.terminate(); ok(e.data); };
      w.onerror = (e) => no(new Error(e.message));
      w.postMessage({ i, name, args, pack });
    }), { i, name: basename(j.elf), args: j.args, pack: !!j.pack });
    if (x.status !== (j.status ?? 0)) throw new Error(`${j.name}: status ${x.status}: ${x.out}${x.err}`);
    got[i].ms.push(x.ms);
    got[i].out.add(x.out.replace(new RegExp(j.ignore ?? "^$", "gm"), ""));
  }
}
console.log(`Chromium ${browser.version()}, ${rounds} rounds`);
for (const [i, j] of jobs.entries()) {
  const ms = got[i].ms.sort((a, b) => a - b), out = [...got[i].out];
  const same = jobs.every((o, k) => JSON.stringify(o.args) !== JSON.stringify(j.args) || [...got[k].out].every((x) => x === out[0]));
  console.log(`${j.name.padEnd(16)} best ${(ms[0] / 1000).toFixed(3)} s  median ${(ms[ms.length >> 1] / 1000).toFixed(3)} s  ${(j.n / ms[0] * 1000).toFixed(0).padStart(8)} /s  output ${same ? "same" : "DIFFERENT"}`);
}
await browser.close();
server.close();
