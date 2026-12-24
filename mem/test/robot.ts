// SPDX-License-Identifier: 0BSD
// Run one part of the browser endurance test. See mem/README.md.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { killAfter } from "./kill-deadline.ts";
import { listen } from "../../app/serve.ts";
import { Chrome, profile, PROMPT, sleep, Tab, TestSite, visit } from "../../app/test/site.ts";

const [part, seconds = "7200"] = process.argv.slice(2);
const duration = Number(seconds) * 1000;
if (!part || !["steady", "tab", "kill", "mixed"].includes(part) ||
	!Number.isSafeInteger(duration) || duration <= 0) throw Error("Use steady, tab, kill or mixed and positive seconds");

const dir = profile("robot-" + part);
const site = await new TestSite().start();
// A separate origin keeps the product service worker out of the preview.
let article = "";
const preview = createServer((req, res) => {
	res.setHeader("Content-Type", "text/html");
	res.setHeader("Cache-Control", "no-store");
	res.end(req.url === "/" ? '<a href="/post">Read</a>' : article);
});
const url = "http://127.0.0.1:" + await listen(preview) + "/";
let b = await Chrome.launch(dir);
let t = await Tab.open(b, site);
let ledger = "";
const source = `from pathlib import Path
p = Path("edits")
text = p.read_text()
Path("index.html").write_text("<pre>" + text + "</pre>")
`;
const build = `cat >build.py <<'PY'
${source}PY
python3 -m py_compile build.py && python3 __pycache__/build.*.pyc`;

async function work(n: number) {
	const edit = part + "-" + n;
	await t.type(`X=${edit}; echo "$X" >>edits && echo "$X" >/dev/shm/edit && echo typed-$X`);
	await t.waitText(new RegExp(`\\ntyped-${edit}\\n`));
	ledger += edit + "\n";
	await t.must(build, "user");
	article = await t.must("cat index.html", "user");
	assert.equal(article, "<pre>" + ledger + "</pre>");
	const reader = await b.ctx.newPage();
	try {
		await reader.goto(url);
		await reader.click("a");
		assert.equal(await reader.textContent("pre"), ledger);
	} finally {
		await reader.close();
		await t.p.bringToFront();
	}
	// The last acknowledged edit is after the build and preview.
	await t.type(`echo done-$X >>edits && echo saved-$X`);
	await t.waitText(new RegExp(`\\nsaved-${edit}\\n`));
	ledger += "done-" + edit + "\n";
}

async function traceClose() {
	await t.p.evaluate(`(() => {
		const m = bunix.session.machine, save = m.saveNow.bind(m);
		m.saveNow = ms => {
			const start = performance.now(), ok = save(ms);
			console.log("close-save", ms, Math.round(performance.now() - start),
				m.state, ok ? "proved" : m.written ? "written" : "incomplete");
			return ok;
		};
	})()`);
}

async function interrupt(way: string) {
	if (way === "steady") return;
	if (way === "tab") {
		await b.ctx.newPage();
		await t.p.close({ runBeforeUnload: true });
		for (const end = performance.now() + 10000; b.ctx.pages().includes(t.p); await sleep(25)) {
			assert.ok(performance.now() < end, "tab did not close");
		}
		console.log(JSON.stringify({ close: b.console.filter(line => line.includes("close-save")) }));
		t = await Tab.open(b, site);
		assert.equal(b.ctx.pages().length, 1, "extra tab after return");
	} else {
		const start = performance.now();
		const changes: [number, string][] = [];
		const sample = `(() => {
			const m = bunix.session.machine, s = m.stats;
			return [m.state, s?.jobs?.length ?? "?", s?.sessions, s?.quietSince != null, s?.saved].join("/");
		})()`;
		await killAfter(8000, () => t.p.evaluate<string, void>(sample), state => {
			if (changes.at(-1)?.[1] !== state) changes.push([Math.round(performance.now() - start), state]);
		}, () => b.kill("browser"));
		console.log(JSON.stringify({ beforeKill: changes.at(-1)?.[1], changes }));
		await b.gone();
		await b.close();
		assert.equal(b.processes().length, 0);
		b = await Chrome.launch(dir);
		t = await visit(b, site);
	}
}

async function verify(n: number) {
	const edit = part + "-" + n;
	const r = await t.waitRunning();
	console.log(JSON.stringify({ n, how: r.how, why: r.why, dialogs: b.asked }));
	const expected = { edits: ledger, "/dev/shm/edit": edit + "\n", "build.py": source, "index.html": article };
	const changed = [];
	for (const [path, bytes] of Object.entries(expected)) {
		const check = await t.sh("cat " + path, "user");
		if (check.exitCode !== 0 || check.stdout !== bytes) changed.push(path);
	}
	assert.deepEqual(changed, [], "changed or missing files: " + changed.join(", "));
	if (part !== "steady") assert.equal(r.how, "resumed");
	const screen = await t.waitText(/user@[\w-]+:~\$/);
	assert.ok(screen.split("\n").some(line => line.trimEnd() === "saved-" + edit), "lost terminal text");
	await t.type("echo live-$X");
	await t.waitText(new RegExp(`\\nlive-${edit}\\n`), 10000);
}

// Compare the same point in the cycle. Include all processes of this browser.
async function memory() {
	const values = [];
	for (let i = 0; i < 5; i++) {
		await sleep(250);
		assert.equal(await t.p.evaluate("bunix.session.machine.state"), "parked");
		const ps = b.processes();
		assert.ok(ps.some(p => !p.type) && ps.some(p => p.type === "renderer"));
		assert.ok(ps.every(p => p.own > 0), "missing process memory");
		values.push(ps.reduce((sum, p) => sum + p.own, 0));
	}
	console.log(JSON.stringify({ browserAnonMiB: values }));
	return values.sort((a, b) => a - b)[2]!;
}

try {
	console.log(part, duration, b.ctx.browser()?.version(), site.site.build);
	await t.make();
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.waitFor("bunix.record.state === 'ready' && bunix.record.visits.started > 0");
	const start = performance.now();
	let baseline = 0;
	for (let n = 1; ; n++) {
		const way = part === "mixed" ? n % 2 ? "tab" : "kill" : part;
		if (way === "tab") await traceClose();
		await work(n);
		await interrupt(way);
		await verify(n);
		await t.waitFor("bunix.session.machine.state === 'parked'", 120000);
		const elapsed = Math.floor(performance.now() - start);
		console.log(JSON.stringify({ part, way, n, elapsed }));
		if (part === "mixed" && way !== "kill") continue;
		if (!baseline && elapsed >= Math.min(3600000, duration / 2)) {
			baseline = await memory();
			console.log(JSON.stringify({ baseline, elapsed }));
		} else if (elapsed >= duration && n >= 2) {
			const end = await memory();
			console.log(JSON.stringify({ part, n, elapsed, baseline, end, ratio: end / baseline }));
			assert.ok(end <= baseline * 1.1, "browser memory grew more than ten percent");
			console.log(duration >= 7200000 ? "PASS " + part : "Short test only");
			break;
		}
		site.forget();
		b.console.length = 0;
	}
} catch (e) {
	console.error((await t.report().catch(() => null))?.log.slice(-10));
	throw e;
} finally {
	await b.close();
	preview.closeAllConnections();
	preview.close();
	await site.stop();
}
