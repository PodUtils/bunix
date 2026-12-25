// SPDX-License-Identifier: 0BSD
// End-to-end tests of what a user does, in a real Chromium with its profile
// on a disk.   node test/e2e.ts [CASE...]

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, type Bench } from "./case.ts";
import { PROMPT, sleep, visit, type Tab } from "./site.ts";
import { words } from "../src/words.ts";

const RUNNING = "systemctl is-system-running --wait";
const ID = "cat /etc/machine-id; cat /etc/hostname; cat /proc/sys/kernel/random/boot_id";
/** The page is hidden: a browser without a window does not do it by itself. */
export const HIDE = `(() => { let v = "visible"; Object.defineProperty(document, "visibilityState", { get: () => v }); Object.defineProperty(document, "hidden", { get: () => v === "hidden" });
	globalThis.setHidden = (h) => { v = h ? "hidden" : "visible"; document.dispatchEvent(new Event("visibilitychange")); }; })();`;

const wait = async (fn: () => Promise<unknown>, what: string, ms = 30_000): Promise<void> => {
	for (const end = Date.now() + ms; !(await fn());) {
		if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
		await sleep(100);
	}
};
const state = (t: Tab) => t.p.evaluate("bunix.session?.state");
const notice = (t: Tab) => t.p.evaluate("document.getElementById('notice').hidden ? '' : document.getElementById('notice').dataset.id + ': ' + document.getElementById('notice-text').textContent") as Promise<string>;

/** A program that only RAM knows: it counts, and its number shows if it went on or started again. */
const COUNTER = "systemd-run -q --unit=counter sh -c 'i=0; while :; do i=$((i+1)); echo $i >/run/count; sleep 0.1; done'";
const counter = async (t: Tab) => Number(await t.must("cat /run/count 2>/dev/null || echo -1"));

async function whole(x: Bench, t: Tab): Promise<void> {
	await wait(async () => (await t.p.evaluate("(({ chunks, total }) => chunks === total)(bunix.session.machine.stats?.image ?? { chunks: 0, total: 1 })")), "the whole image is on the disk", 90_000);
	x.note(`the background fetch is complete: ${(x.s.bytes / 1e6).toFixed(0)} MB in all`);
}

/** It ends with its input, so also when the test dies. */
const LOAD = `const fs = require("fs"), f = process.argv[1], b = require("crypto").randomBytes(8 << 20), fd = fs.openSync(f, "w");
process.stdin.resume().on("end", () => { fs.closeSync(fd); fs.rmSync(f); process.exit(); });
(function go() { fs.writeSync(fd, b, 0, b.length, 0); fs.fsyncSync(fd); for (const e = Date.now() + 40; Date.now() < e;); setImmediate(go); })();`;

await main({
	/** First visit to a login; a second one with no network; two users are two machines. */
	first: { async run(x) {
		let t = await x.first();
		const click = Date.now(), r = await t.waitRunning();
		x.eq(r.how, "source", "the first start uses the golden machine");
		await t.waitText(PROMPT);
		x.note(`click to prompt: ${Date.now() - click} ms, ${(x.s.bytes / 1e6).toFixed(1)} MB from the server`);
		x.eq(await t.must(RUNNING), "running", "systemd");
		await t.type("id -un; echo $((6*7)) >made; sudo id -u");
		await t.waitText(/\nuser\n0\n/);
		const [id, host] = (await t.must(ID)).split("\n");
		x.match(id!, /^[0-9a-f]{32}$/);
		x.match(host!, /^[a-z]+-[0-9a-f]{6}$/);
		x.eq(await t.must("ls /var/log/journal"), id, "the journal has the identity of this machine");
		await whole(x, t);
		await t.parked();
		await x.b.close();

		// No network at all: the server is down, and the browser says that it is offline.
		x.s.forget();
		x.s.down = true;
		await x.browser();
		await x.b.ctx.setOffline(true);
		const t0 = Date.now();
		t = await x.tab();
		await t.waitRunning();
		await t.waitText(PROMPT);
		x.note(`second visit without a network: ${Date.now() - t0} ms to the prompt`);
		x.eq(await t.must("cat /home/user/made"), "42", "the file of the first visit");
		x.eq((await t.must(ID)).split("\n")[0], id, "the same machine");
		x.eq(await t.must(RUNNING), "running", "systemd");
		x.match((await t.report()).bar, /Internet: off/);
		// Programs that no start has read come from the disk too.
		await t.must("for f in $(find /usr/bin /usr/lib/aarch64-linux-gnu -type f | head -400); do cat $f; done >/dev/null", "root", 200_000);
		x.eq(x.s.asked, [], "requests");
		x.s.down = false;
		await x.b.close();

		const y = x.dir;
		(x as { dir: string }).dir = `${y}-b`;
		await x.browser();
		t = await x.first();
		await t.waitRunning();
		const [id2, host2] = (await t.must(ID)).split("\n");
		x.ok(id2 !== id && host2 !== host, `a second user has the same machine: ${id2} ${host2}`);
	} },

	/** The other tab, the move of the machine, and a tab that does not answer. */
	tabs: { async run(x) {
		const a = await x.first();
		await a.waitRunning();
		await a.waitText(PROMPT);
		await a.must(COUNTER);
		await a.type("echo first tab");
		await a.waitText(/\nfirst tab\n/);
		const c = await x.tab();
		await c.waitView("other");
		x.ok((await c.p.textContent("#other"))?.includes(words.elsewhere.title), "the words about the other tab");
		x.eq(await state(a), "running", "the first tab goes on");
		// One tab writes the record of its machine again and again, and the other one always sees the machine.
		const writes = a.p.evaluate("(async () => { let n = 0; for (const end = Date.now() + 4000; Date.now() < end; n++) await bunix.machines.change(bunix.record, { used: Date.now() }); return n; })()") as Promise<number>;
		const looks = await c.p.evaluate("(async () => { const seen = {}; for (const end = Date.now() + 3500; Date.now() < end;) { const k = await bunix.machines.list().then((l) => l.length, (e) => e.name + ' ' + (e.code ?? '')); seen[k] = (seen[k] ?? 0) + 1; } return seen; })()") as Record<string, number>;
		x.note(`${await writes} writes of the record, and what the other tab saw: ${JSON.stringify(looks)}`);
		x.eq(Object.keys(looks), ["1"], "a machine whose record is written now is there for the other tab");
		const n = await counter(a), t0 = Date.now();
		await c.p.click("#take");
		const r = await c.waitRunning();
		x.note(`the machine moved in ${Date.now() - t0} ms`);
		x.eq(r.how, "resumed", "the machine in the second tab");
		await a.waitView("other");
		const m = await counter(c);
		x.ok(m >= n && m < n + 600, `the program went on: ${n}, then ${m}`);
		await c.waitText(/first tab/);
		await c.type("echo second tab");
		await c.waitText(/\nsecond tab\n/);

		// A tab whose scripts stand still: it cannot answer, and it loses the machine only if the user says so.
		const cdp = await x.b.ctx.newCDPSession(c.p);
		await cdp.send("Debugger.enable");
		await cdp.send("Debugger.pause");
		void c.p.evaluate("1").catch(() => {});
		await sleep(300);
		await a.p.click("#take");
		await a.p.waitForFunction("!document.getElementById('take-lose').hidden", null, { timeout: 60_000, polling: 50 });
		x.ok((await a.p.textContent("#other-why"))?.includes(words.noAnswer), "the other tab does not answer");
		await a.p.click("#take-lose");
		const s = await a.mayStartAnew("the user takes it from a tab that does not answer, without its programs");
		x.note(`from a tab that stands still: ${s.how} (${s.why?.code})`);
		x.eq(await a.must("cat /home/user/.bash_history >/dev/null 2>&1; systemctl is-system-running --wait"), "running", "systemd");
		await cdp.send("Debugger.resume");
		await c.waitView("other");
	} },

	/** A machine that cannot be saved stays in its tab, until the user takes it without its programs. */
	refuse: { async run(x) {
		const a = await x.first();
		await a.waitRunning();
		await a.waitText(PROMPT);
		await a.must(`${COUNTER}; echo kept >/home/user/f; sync`);
		await a.p.evaluate("(() => { const m = bunix.session.machine; m.suspend = () => Promise.reject(new DOMException('full', 'QuotaExceededError')); })()");
		const n = await counter(a), c = await x.tab();
		await c.waitView("other");
		await c.p.click("#take");
		await c.p.waitForFunction("!document.getElementById('take-lose').hidden", null, { timeout: 60_000, polling: 50 });
		x.ok((await c.p.textContent("#other-why"))?.includes(`${words.staysThere} ${words.codes["disk-full"]}`), "why the other tab keeps it");
		x.ok((await a.p.textContent("#notice"))?.includes(words.staysHere), "the tab that keeps it says so");
		x.eq(await state(a), "running", "the first tab goes on");
		x.ok(await counter(a) > n, "the program of the first tab goes on");
		await a.type("echo first tab");
		await a.waitText(/\nfirst tab\n/);
		await c.p.click("#take-lose");
		const r = await c.mayStartAnew("no save was possible, and the user takes it without its programs");
		await a.waitView("other");
		x.eq([r.how, await c.must("cat /home/user/f"), await counter(c)], ["booted", "kept", -1], "a start from the disk");
	} },

	/** A quiet machine stands still, and goes on for the user, for a job and for the network. */
	park: { async run(x) {
		const t = await x.first(HIDE);
		await t.waitRunning();
		await t.waitText(PROMPT);
		// From here on the site is slow with the image, until the machine stands still. It does not refuse: a program that waits for its own file for
		// ever has work, and Linux does not stand still then.
		const { readFileSync } = await import("node:fs"), head = { "content-type": "application/octet-stream", "cross-origin-resource-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
		x.s.options.first = (_, res, path) => path.startsWith(`/c/${x.s.main.image}/`) && !!setTimeout(() => res.writeHead(200, head).end(readFileSync(`${x.s.dir}${path}`)), 1500);
		const parked = async (ms = 60_000) => {
			const t0 = Date.now();
			await wait(async () => await t.p.evaluate("bunix.session.machine.state") === "parked", "the machine stands still", ms);
			return Date.now() - t0;
		};
		x.note(`parked ${await parked()} ms after the prompt`);
		const here = () => t.p.evaluate("(({ chunks, total }) => [bunix.session.machine.state, chunks === total])(bunix.session.machine.stats.image)") as Promise<[string, boolean]>;
		x.eq((await here())[1], false, "the image is not complete yet");
		x.s.options.first = undefined;
		await wait(async () => (await here())[1], "all of the image arrives while the machine stands still", 40_000);
		// A read of Linux itself can have waited for one of these pieces. Then Linux goes on with it, and stands still again.
		await parked();
		await sleep(8000);
		x.eq(await t.p.evaluate("[bunix.session.machine.state, bunix.session.machine.stats.saved]"), ["parked", true], "nothing wakes it");
		const times: number[] = [];
		for (let i = 0; i < 5; i++) {
			await parked();
			const t0 = Date.now();
			await t.type(`echo key$((${i}+10))`);
			await t.waitText(new RegExp(`\nkey${i + 10}\n`));
			times.push(Date.now() - t0);
		}
		x.note(`from the first key to the answer: ${times.join(", ")} ms`);
		// A program that only waits is a job, too.
		await parked();
		await t.type("sleep 25; echo sle''pt; date +%s >/tmp/now");
		const t0 = Date.now();
		await t.waitText(/\nslept\n/, 60_000);
		x.ok(Date.now() - t0 < 32_000, `a sleep of 25 s took ${Date.now() - t0} ms`);
		// The clock is right after it stood still.
		await parked();
		await sleep(5000);
		const now = Number(await t.must("date +%s"));
		x.ok(Math.abs(now - Date.now() / 1000) < 3, `the clock is ${now - Date.now() / 1000} s wrong`);
	} },

	/** Compactions, saves and sleep while a job runs. */
	job: { async run(x) {
		const t = await x.first(`globalThis.bunixTest = { session: { times: { sleepAfter: 2000, quietHidden: 1000 } } }; ${HIDE}`);
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must(COUNTER);
		// The job of the user, on the terminal: its result is known.
		await t.type("for i in $(seq 1 24); do seq 1 60000 | gzip -c | gunzip -c | sha256sum; done | sort | uniq -c > /tmp/r; echo job end");
		let n = 0, last = await counter(t);
		for (; n < 8 && !/\njob end\n/.test(await t.text()); n++) {
			await t.p.evaluate(n % 2 ? "bunix.session.keep('keep')" : "bunix.session.machine.compact().then(() => 0)");
			const c = await counter(t);
			x.ok(c > last, `the program goes on: ${last}, then ${c}`);
			last = c;
			await sleep(300);
		}
		await t.waitText(/\njob end\n/, 120_000);
		const want = (await import("node:crypto")).createHash("sha256").update(Array.from({ length: 60000 }, (_, i) => `${i + 1}\n`).join("")).digest("hex");
		x.eq((await t.must("cat /tmp/r")).trim(), `24 ${want}  -`, "the result of the job");
		x.note(`${n} compactions and saves during the job, all ${last} steps of the other program`);

		// Hidden: the machine works, so it runs on; then it is quiet and sleeps.
		await t.must("systemctl stop counter");
		await t.type("for i in $(seq 1 40); do seq 1 30000 | gzip -c >/dev/null; done; echo busy end");
		await t.p.evaluate("setHidden(true)");
		await sleep(3000);
		x.eq(await state(t), "running", "a machine that works does not sleep");
		await wait(async () => await state(t) === "asleep", "the machine sleeps", 90_000);
		x.eq(await t.p.textContent("#cover-text"), words.asleep, "the words over a Linux that is asleep");
		x.match(await t.text(), /busy end/);
		const pss = () => x.b.processes().reduce((n, p) => n + p.own, 0), asleep = pss();
		await t.p.evaluate("setHidden(false)");
		await t.waitRunning();
		await t.type("echo awake");
		await t.waitText(/\nawake\n/);
		x.eq(await t.must(RUNNING), "running", "systemd");
		x.note(`all processes of the browser: ${asleep.toFixed(0)} MiB while the machine sleeps, ${pss().toFixed(0)} MiB after`);
		// A click also wakes it.
		await t.p.evaluate("bunix.session.sleep()");
		await t.type("echo key");
		await t.waitText(/\nkey\n/);
	} },

	/** The tab ends while the machine sleeps, or after a save: the programs go on. */
	resume: { async run(x) {
		let t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must(COUNTER);
		await t.type("cd /etc; X=kept; echo ready");
		await t.waitText(/\nready\n/);
		let n = await counter(t);
		await t.p.evaluate("bunix.session.sleep()");
		x.b.kill("browser");
		await x.b.gone();
		await x.b.close();
		await x.browser();
		const t0 = Date.now();
		t = await x.tab();
		let r = await t.waitRunning();
		x.eq(r.how, "resumed", `after sleep and a killed browser (${r.why?.code})`);
		x.note(`resumed: ${Math.round(r.readyMs)} ms to the machine, ${Date.now() - t0} ms from the address`);
		await t.waitText(/ready/);
		await t.type("echo $X $PWD");
		await t.waitText(/\nkept \/etc\n/);
		x.ok(await counter(t) >= n, "the program went on");
		x.eq(await t.must(RUNNING), "running", "systemd");

		// A save that needs more time than a page gets: the browser asks, and the save comes to its end meanwhile.
		x.eq(x.b.asked, 0, "questions of the browser before");
		await t.type("Y=late; echo typed");
		await t.waitText(/\ntyped\n/);
		await t.p.evaluate("(() => { const m = bunix.session.machine, now = m.saveNow.bind(m); let n = 0; m.saveNow = (ms) => (n++ ? now(ms) : (now(0), false)); })()");
		await t.p.reload();
		r = await t.waitRunning();
		x.eq([x.b.asked, r.how], [1, "resumed"], "after one question");
		await t.type("echo $Y");
		await t.waitText(/\nlate\n/);

		// A damaged snapshot: a cold boot from the disk, and no question.
		await t.must("echo on-disk >/home/user/d; sync");
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.close();
		await x.tools.run(x.b, x.s, "damage-snapshot");
		t = await x.tab();
		r = await t.mayStartAnew("the saved memory is damaged on purpose");
		x.eq(r.how, "booted", "with a damaged snapshot");
		x.eq(await t.must("cat /home/user/d"), "on-disk", "the file");
		n = await counter(t);
		x.eq(n, -1, "the program is gone");
	} },

	/** The user closes the page and then stays, and closes it in each moment of a change to a new worker. */
	leave: { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.type("Z=0; echo stay");
		await t.waitText(/\nstay\n/);
		x.b.stays = true;
		await t.p.evaluate("(() => { const m = bunix.session.machine, now = m.saveNow.bind(m); m.saveNow = (ms) => (now(0), m.saveNow = now, false); setTimeout(() => location.reload(), 0); })()");
		for (const end = Date.now() + 10_000; !x.b.asked && Date.now() < end;) await sleep(20);
		x.eq(x.b.asked, 1, "the question of the browser");
		const t0 = Date.now();
		await t.type("echo back $Z");
		await t.waitText(/\nback 0\n/, 10_000);
		x.note(`the user stays: Linux answers after ${Date.now() - t0} ms`);
		x.ok(Date.now() - t0 < 4000, "Linux goes on soon when the user stays");
		x.b.stays = false;
		// Between two workers the machine is saved already, and the next worker waits until the page goes on.
		const between = await t.p.evaluate(`(async () => {
			const m = bunix.session.machine, at = (s) => new Promise((go) => { const look = () => m.state === s && (m.removeEventListener("state", look), go()); m.addEventListener("state", look); look(); });
			const renew = bunix.session.keep("renew");
			await at("suspended");
			const saved = m.saveNow(900);
			await new Promise((go) => setTimeout(go, 1500));
			const state = m.state;
			// The user stays, types a command, and closes again before the next worker has it.
			m.goOn();
			bunix.session.write("Q=late\\n");
			const again = m.saveNow(900);
			m.goOn();
			await renew;
			return [saved, state, again, m.state];
		})()`);
		x.eq(between, [true, "suspended", false, "running"], "the end of the page between two workers");
		await t.type("echo q$Q");
		await t.waitText(/\nqlate\n/);
		// It writes to the disk all the time. So a guest that runs for a moment after the last save makes that save useless.
		await t.type("(while :; do date >>~/beat; sync; done) & sleep 1; echo beats");
		await t.waitText(/\nbeats\n/);

		// The next address answers slowly, and until then the page is still there: shorter and longer than the page waits for its own end.
		x.s.options.first = (_, res, path) => path.startsWith("/gone") && !!setTimeout(() => res.writeHead(200, { "content-type": "text/html" }).end("gone"), Number(path.slice(5)));
		const how: string[] = [], moments = ["freezing 0", "freezing 150", "frozen 0", "suspended 0", "suspended 1", "starting 0", "starting 150", "running 0"].flatMap((m) => [`${m} 0`, `${m} 1200`, `${m} 2500`]);
		// LEAVE=N: only the first N moments, for a search. LEAVE_AT="freezing 0 0,freezing 0 1200": these, again and again, N closes.
		// SLOW=N: a PC with N other programs that calculate, write and flush all the time.
		const load = Array.from({ length: Number(process.env.SLOW ?? 0) }, (_, i) => spawn(process.execPath, ["-e", LOAD, join(process.env.TEST_WORK ?? tmpdir(), `slow-${process.pid}-${i}`)], { stdio: ["pipe", "ignore", "ignore"] }));
		const chosen = process.env.LEAVE_AT ? Array.from({ length: Number(process.env.LEAVE ?? 12) }, (_, i) => process.env.LEAVE_AT!.split(",")[i % process.env.LEAVE_AT!.split(",").length]!) : moments.slice(0, Number(process.env.LEAVE ?? moments.length));
		// The save goes on behind the question of the browser, and no person answers in less than a second.
		x.b.thinks = Number(process.env.THINKS ?? 1000);
		for (const [i, moment] of chosen.entries()) {
			const [state, ms, slow] = moment.split(" "), before = x.b.asked;
			await t.type(`Z=${i + 1}; echo $Z >>~/leaves; echo is ${i + 1}`);
			await t.waitText(new RegExp(`\\nis ${i + 1}\\n`));
			await t.p.evaluate(`(() => {
				const m = bunix.session.machine, t0 = performance.now(), say = (...a) => console.log("leave " + Math.round(performance.now() - t0) + " " + a.join(" ")), now = m.saveNow.bind(m), on = m.goOn.bind(m);
				m.addEventListener("state", () => say("state", m.state));
				m.addEventListener("log", (e) => say("log", e.detail));
				m.saveNow = (ms) => { const a = performance.now(), ok = now(ms); say("saveNow", ms, ok, "written", m.written, "after", Math.round(performance.now() - a)); return ok; };
				m.goOn = () => { say("goOn", m.ending); on(); };
				const at = (e) => { if (m.state === ${JSON.stringify(state)}) { m.removeEventListener("state", at); setTimeout(() => location.assign("http://127.0.0.1:${x.s.port}/gone${slow}"), ${ms}); } };
				m.addEventListener("state", at);
				m.addEventListener("state", () => bunix.note("leave: " + m.state));
				bunix.session.keep("renew").then((v) => bunix.note("leave: renewed " + v), (e) => bunix.note("leave: " + e.code + " " + e.message));
			})()`);
			await wait(async () => await t.p.evaluate("document.readyState === 'complete' && location.pathname.startsWith('/gone')").catch(() => false), `the other address, ${moment}`);
			await t.p.goto(x.s.url);
			const r = await t.mayStartAnew("all closes are counted first, and none may start anew");
			how.push(`${moment}: ${r.how}${r.why?.code ? ` ${r.why.code}` : ""}${x.b.asked > before ? ", asked" : ""}`);
			if (r.how !== "resumed") {
				await t.waitText(PROMPT);
				x.note(`${moment}: ${x.b.console.filter((l) => l.startsWith("log: leave ")).slice(-60).map((l) => l.slice(11)).join(" | ")}`);
			}
			x.b.console.length = 0;
			// Not the bare prompt in the other case: the kernel can write a line after it.
			await t.type(`echo now $Z $(tail -1 ~/leaves)`);
			await t.waitText(new RegExp(`\\nnow ${r.how === "resumed" ? i + 1 : ""} ?${i + 1}\\n`), 15_000);
		}
		// Who says "Leave" in the same moment was warned, and the save may need longer than that. After a second nothing may be lost.
		const lost = how.filter((h) => !h.includes("resumed") && !(x.b.thinks < 1000 && h.endsWith("asked")));
		x.note(`${how.length} closes, with a question of the browser: ${how.filter((h) => h.endsWith("asked")).length}, started from the disk: ${how.filter((h) => !h.includes("resumed")).join("; ") || "none"}`);
		// The save can need more time than a page has. Then the browser asks, and this user says "leave" after a moment.
		x.eq(lost, [], "a page that closes while the machine changes its worker");
		for (const l of load) l.stdin!.end();
	} },

	/** The page ends in the first moments after a return, and nobody has typed: no question can come, and the programs of the visits before stay. */
	soon: { async run(x) {
		let t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		// It writes to the disk by itself, as the log of a system does.
		await t.must("systemd-run -q --unit=beat sh -c 'while :; do date >>/home/user/beat; sync; sleep 0.3; done'");
		await t.type("P=stays; echo $P >~/p; echo set");
		await t.waitText(/\nset\n/);
		await wait(() => t.p.evaluate("bunix.session.sleep().then(() => bunix.session.state === 'asleep')"), "a save, and Linux sleeps");
		const how: string[] = [];
		for (const end of ["reload", "tab", "kill"]) for (const ms of [0, 50, 200, 500, 1000, 1800]) {
			if (end === "kill") {
				x.b.kill("browser");
				await x.b.gone();
				await x.browser({ restores: true });
			} else if (end === "tab") {
				await x.b.ctx.newPage();
				await t.p.close({ runBeforeUnload: true });
				await wait(async () => !x.b.ctx.pages().includes(t.p), "the end of the tab");
			}
			const before = x.b.asked;
			if (end === "reload") await t.p.reload();
			else t = end === "kill" ? await visit(x.b, x.s) : await x.tab();
			// Not waitForFunction(): in a tab that Edge opened by itself, the rule for scripts of the page counts for it too.
			for (const late = Date.now() + 60_000; !(await t.p.evaluate("globalThis.bunix?.session?.state === 'running'").catch(() => false)); await sleep(10)) x.ok(Date.now() < late, "Linux runs");
			const r = await t.report();
			how.push(`${end} ${ms}: ${r.how}${r.why?.code ? ` ${r.why.code}` : ""}${x.b.asked > before ? ", asked" : ""}`);
			await sleep(ms);
		}
		x.note(`${how.length} ends in the first 2 s of a visit, with a question: ${how.filter((h) => h.endsWith("asked")).length}`);
		// The program works all the time, so the browser can ask. But the programs are there again after each end.
		x.eq(how.filter((h) => !/: resumed(, asked)?$/.test(h)), [], "a page that ends soon after its return");
		await t.type("echo it $P");
		await t.waitText(/\nit stays\n/);
		// With a user the writes go on at once.
		const lines = async () => Number(await t.must("wc -l </home/user/beat")), n = await lines();
		await sleep(2000);
		x.ok(await lines() > n + 2, "the program writes again");
	} },

	/** Turn off, start, restart, and a fault of the kernel. */
	power: { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must("echo here >/home/user/p; sync");
		await t.p.click("#m-off");
		await t.p.click("#ask-yes");
		await t.waitView("off", 60_000);
		x.eq(await t.p.textContent("#off-text"), words.off, "the words after the end");
		await t.p.click("#on");
		const on = await t.mayStartAnew("the user turned it off");
		x.eq([on.how, on.why?.code], ["booted", "snapshot-none"], "the saved memory went with the end of Linux");
		x.eq(await t.must("cat /home/user/p; dmesg | grep -c 'recovery complete' || true"), "here\n0", "a clean disk after the power off");
		await t.waitText(PROMPT);
		await t.type("sudo reboot");
		await wait(async () => (await notice(t)).includes(`again: ${words.restart}`), "the notice of the restart");
		await t.mayStartAnew("the user restarted it");
		await t.waitText(PROMPT);
		x.eq(await t.must("cat /home/user/p"), "here", "the file after the restart");
		void t.sh("echo c >/proc/sysrq-trigger").catch(() => {});
		await wait(async () => (await notice(t)).includes(words.fault), "the notice of the fault");
		await t.mayStartAnew("its kernel had a fault");
		x.eq(await t.must(`cat /home/user/p; ${RUNNING}`), "here\nrunning", "after a fault of the kernel");
	} },

	/** The first visit is cut: during the download, during the first start, and in the change of the identity. */
	broken: { async run(x) {
		const golden = x.s.main.golden!;
		x.s.refuse = (path) => path.startsWith(`/c/${golden}/`);
		let t = await x.first();
		let r = await t.waitRunning();
		x.eq(r.how, "booted", "with no golden machine, a cold boot");
		await t.waitText(PROMPT);
		x.eq(await t.must(RUNNING), "running", "systemd");
		x.note(`cold first visit: ${Math.round(r.readyMs)} ms to the machine`);
		await x.b.close();
		x.s.refuse = () => false;

		// Kills at chosen moments of the first start, each in a new profile.
		const moments: [string, string][] = [
			["the memory is on its way", "document.querySelector('[data-step=memory][data-s=now]')"],
			["the machine gets its name", "document.querySelector('[data-step=name][data-s=now]')"],
			["a moment later", "document.querySelector('[data-step=name][data-s=now]')"],
		];
		const dir = x.dir;
		for (const [i, [what, when]] of moments.entries()) {
			(x as { dir: string }).dir = `${dir}-${i}`;
			(await import("node:fs")).rmSync(x.dir, { recursive: true, force: true });
			await x.browser();
			t = await x.first();
			await t.p.waitForFunction(when, null, { timeout: 60_000, polling: 5 });
			await sleep(i * 150);
			x.b.kill("browser");
			await x.b.gone();
			await x.b.close();
			await x.browser();
			t = await x.tab();
			await wait(async () => ["setup", "machine", "problem"].includes(await t.view()), "the page after the cut", 90_000);
			if (await t.view() === "setup") await t.p.evaluate("void bunix.first()");
			r = await t.waitRunning();
			await t.waitText(PROMPT);
			x.eq(await t.must(RUNNING), "running", `systemd after a cut while ${what}`);
			const [id, name] = (await t.must(ID)).split("\n");
			x.match(id!, /^[0-9a-f]{32}$/, `a machine id after a cut while ${what}`);
			x.match(name!, /^[a-z]+-[0-9a-f]{6}$/, `a name of its own after a cut while ${what}: ${name}`);
			x.note(`a cut while ${what}: then ${r.how}`);
			await x.b.close();
		}
		(x as { dir: string }).dir = dir;
		await x.browser();
	} },
});
