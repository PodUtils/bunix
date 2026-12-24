// SPDX-License-Identifier: 0BSD
// The work of one Windows machine in edge.yml: it does the steps in STEPS one
// after the other, also after one that failed, and writes what happened.
//
//   STEPS=... CHROME=... node tools/edge-job.mjs     (in the checkout under test)
//
// STEPS is commands for bash, one in each line, or a JSON list of steps for
// tools/edge-page.mjs. The commands find the site in OUT, the browser in
// CHROME, an empty directory in TEST_WORK, and they leave pictures and other
// results in PICTURES. All of it comes back: .work/edge/log.txt, result.json
// and the files in PICTURES.
// Exit codes: 0 each step is good, 1 one is not, 64 no steps.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { join, resolve } from "node:path";

const root = resolve("."), out = join(root, ".work/edge"), here = import.meta.dirname, text = (process.env.STEPS ?? "").replaceAll("\r", "").trim(), slash = (p) => p.replaceAll("\\", "/");
if (!text) {
	console.error("edge-job: STEPS is empty");
	process.exit(64);
}
mkdirSync(out, { recursive: true });
mkdirSync(join(root, ".work/test"), { recursive: true });
const env = {
	...process.env, OUT: slash(join(root, "app/dist")), WORK: slash(join(root, "app/.work")), TEST_WORK: slash(join(root, ".work/test")), PICTURES: slash(out), SHOT: slash(out),
	NODE_PATH_DIR: slash(join(root, "node_modules")), PLAYWRIGHT: slash(join(root, "node_modules/playwright-core")), NODE_NO_WARNINGS: "1",
};
delete env.STEPS;
const log = createWriteStream(join(out, "log.txt")), say = (s) => { process.stdout.write(s); log.write(s); };

/** Run a program, its output to the screen and into the log. A step ends after 60 minutes at the latest. */
const run = (cmd, args) => new Promise((done) => {
	const p = spawn(cmd, args, { env, cwd: root, stdio: ["ignore", "pipe", "pipe"] }), limit = setTimeout(() => { say("edge-job: no end after 60 minutes\n"); spawnSync("taskkill", ["/pid", String(p.pid), "/t", "/f"]); }, 3_600_000);
	p.stdout.on("data", say);
	p.stderr.on("data", say);
	p.on("error", (e) => say(`edge-job: ${e.message}\n`));
	p.on("close", (code) => { clearTimeout(limit); done(code ?? 255); });
});
const version = () => existsSync(env.CHROME ?? "") ? spawnSync("powershell", ["-NoProfile", "-Command", "(Get-Item $env:CHROME).VersionInfo.ProductVersion"], { env, encoding: "utf8" }).stdout?.trim() : "";
const commit = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim();
const hashed = existsSync(join(env.OUT, "site.json")) ? spawnSync(process.execPath, [join(here, "site-hash.mjs"), env.OUT], { encoding: "utf8" }).stdout?.trim() : "";
const result = { branch: process.env.BRANCH ?? "", commit, site: hashed, machine: Number(process.env.MACHINE ?? 1), edge: version(), cpus: cpus().length, gib: Math.round(totalmem() / 2 ** 30), steps: [] };
say(`edge-job: ${result.branch} ${commit?.slice(0, 7)}, Edge ${result.edge}, ${result.cpus} CPUs, ${result.gib} GiB\n`);

let steps;
if (text.startsWith("[")) {
	const file = join(out, "steps.json");
	writeFileSync(file, text);
	steps = [{ show: "the steps on the page", cmd: process.execPath, args: [join(here, "edge-page.mjs"), env.OUT, file] }];
} else steps = text.split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#")).map((s) => ({ show: s, cmd: "bash", args: ["-c", s] }));
for (const s of steps) {
	say(`\n--- ${s.show}\n`);
	const t0 = Date.now(), code = await run(s.cmd, s.args);
	result.steps.push({ step: s.show, code, seconds: Math.round((Date.now() - t0) / 100) / 10 });
	say(`--- exit ${code} after ${result.steps.at(-1).seconds} s\n`);
	writeFileSync(join(out, "result.json"), `${JSON.stringify(result, null, "\t")}\n`);
}
await new Promise((r) => log.end(r));
process.exitCode = result.steps.every((s) => s.code === 0) ? 0 : 1;
