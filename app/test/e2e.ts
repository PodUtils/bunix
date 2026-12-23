// SPDX-License-Identifier: 0BSD
// End-to-end tests of what a user does, in a real Chromium with its profile
// on a disk.   node test/e2e.ts [CASE...]

import { main, type Bench } from "./case.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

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
		x.match(host!, /^web-[0-9a-f]{6}$/);
		x.eq(await t.must("ls /var/log/journal"), id, "the journal has the identity of this machine");
		await whole(x, t);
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
		x.match(await c.p.textContent("#other"), /another tab/);
		x.eq(await state(a), "running", "the first tab goes on");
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

		// A tab whose scripts stand still: it cannot answer, and it loses the machine.
		const cdp = await x.b.ctx.newCDPSession(c.p);
		await cdp.send("Debugger.enable");
		await cdp.send("Debugger.pause");
		void c.p.evaluate("1").catch(() => {});
		await sleep(300);
		await a.p.click("#take");
		const s = await a.waitRunning();
		x.note(`from a tab that stands still: ${s.how} (${s.why?.code})`);
		x.eq(await a.must("cat /home/user/.bash_history >/dev/null 2>&1; systemctl is-system-running --wait"), "running", "systemd");
		await cdp.send("Debugger.resume");
		await c.waitView("other");
	} },

	/** Compactions, saves and sleep while a job runs. */
	job: { async run(x) {
		const t = await x.first(`globalThis.bunixTest = { session: { times: { sleepAfter: 2000, quietHidden: 1000, everyHidden: 4000 } } }; ${HIDE}`);
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must(COUNTER);
		// The job of the user, on the terminal: its result is known.
		await t.type("for i in $(seq 1 24); do seq 1 60000 | gzip -c | gunzip -c | sha256sum; done | sort | uniq -c > /tmp/r; echo job end");
		let n = 0, last = await counter(t);
		for (; n < 8 && !/\njob end\n/.test(await t.text()); n++) {
			await t.p.evaluate(n % 2 ? "bunix.session.keep()" : "bunix.session.machine.compact().then(() => 0)");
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
		x.match(await t.p.textContent("#cover"), /uses no memory/);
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

		// A damaged snapshot: a cold boot from the disk, and no question.
		await t.must("echo on-disk >/home/user/d; sync");
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.close();
		await x.tools.run(x.b, x.s, "damage-snapshot");
		t = await x.tab();
		r = await t.waitRunning();
		x.eq(r.how, "booted", "with a damaged snapshot");
		x.eq(await t.must("cat /home/user/d"), "on-disk", "the file");
		n = await counter(t);
		x.eq(n, -1, "the program is gone");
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
		x.match(await t.p.textContent("#off"), /Your files are on the disk/);
		await t.p.click("#on");
		await t.waitRunning();
		x.eq(await t.must("cat /home/user/p; dmesg | grep -c 'recovery complete' || true"), "here\n0", "a clean disk after the power off");
		await t.waitText(PROMPT);
		await t.type("sudo reboot");
		await wait(async () => /again: Linux starts again/.test(await notice(t)), "the notice of the restart");
		await t.waitRunning();
		await t.waitText(PROMPT);
		x.eq(await t.must("cat /home/user/p"), "here", "the file after the restart");
		void t.sh("echo c >/proc/sysrq-trigger").catch(() => {});
		await wait(async () => /because of a fault/.test(await notice(t)), "the notice of the fault");
		await t.waitRunning();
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
			await wait(async () => ["front", "machine", "problem"].includes(await t.view()), "the page after the cut", 90_000);
			if (await t.view() === "front") await t.p.click("#start");
			r = await t.waitRunning();
			await t.waitText(PROMPT);
			x.eq(await t.must(RUNNING), "running", `systemd after a cut while ${what}`);
			const [id, name] = (await t.must(ID)).split("\n");
			x.match(id!, /^[0-9a-f]{32}$/, `a machine id after a cut while ${what}`);
			x.match(name!, /^web-[0-9a-f]{6}$/, `a name of its own after a cut while ${what}: ${name}`);
			x.note(`a cut while ${what}: then ${r.how}`);
			await x.b.close();
		}
		(x as { dir: string }).dir = dir;
		await x.browser();
	} },

	/** Save to a file, open it in another browser, refuse bad files, erase. */
	files: { async run(x) {
		const { readFileSync, statSync, writeFileSync } = await import("node:fs"), file = `${x.dir}.bunix`;
		// This browser has no file picker, as Brave: the page then gives a download.
		const init = "delete globalThis.showSaveFilePicker;";
		let t = await x.first(init);
		await t.waitRunning();
		const id = (await t.must(ID)).split("\n")[0]!;
		const sum = await t.must("head -c 3000000 /dev/urandom >/home/user/big; sha256sum </home/user/big; sync");
		await t.must(COUNTER);
		const save = async (tab: Tab, kind: "whole" | "small", to: string) => {
			await tab.p.click("#m-save");
			await tab.p.click(`#save-${kind}`);
			const [d] = await Promise.all([tab.p.waitForEvent("download", { timeout: 120_000 }), tab.p.click("#save-ok")]);
			await d.saveAs(to);
			await wait(async () => /^save: Saved/.test(await notice(tab)), "the notice after the save");
			x.note(`the file ${kind}: ${(statSync(to).size / 1e6).toFixed(1)} MB`);
		};
		const small = `${x.dir}-small.bunix`, bad = `${x.dir}-bad.bunix`;
		await t.p.click("#m-save");
		if (await t.p.evaluate("!bunix.session.machine.stats.offline")) x.eq(await t.p.evaluate("document.getElementById('save-whole').disabled"), true, "the whole system before it is here");
		await t.p.evaluate("document.getElementById('d-save').close('')");
		await whole(x, t);
		await save(t, "small", small);
		await save(t, "whole", file);
		x.ok(await counter(t) > 0, "Linux goes on during a save");

		// Bad files change nothing.
		const all = readFileSync(small), big = readFileSync(file);
		const open = async (tab: Tab, f: string) => {
			const pick = tab.p.waitForEvent("filechooser", { timeout: 10_000 });
			if (await tab.view() === "front") await tab.p.click("#open-saved");
			else {
				await tab.p.click("#m-more");
				await tab.p.click("[data-do=open]");
			}
			await (await pick).setFiles(f);
		};
		const asked = (tab: Tab) => tab.p.evaluate("document.getElementById('d-ask').open");
		const count = (tab: Tab) => tab.p.evaluate("bunix.machines.list().then((l) => l.length)");
		const flip = (b: Buffer, at: number) => {
			const c = Buffer.from(b);
			c[at]! ^= 1;
			return c;
		};
		for (const [what, bytes] of [
			["half of the file", all.subarray(0, all.length >> 1)], ["a changed byte in the head", flip(all, 1000)], ["a changed byte in the disk", flip(all, all.length - 9000)],
			["a changed byte in the image", flip(big, big.length >> 1)], ["another file", Buffer.from("hello, this is a text")],
		] as const) {
			writeFileSync(bad, bytes);
			await open(t, bad);
			await wait(async () => await asked(t) || /^open: This file is not/.test(await notice(t)), `an answer to ${what}`);
			// The head was good: the rest is read when the user has said yes.
			if (await asked(t)) await t.p.click("#ask-yes");
			await wait(async () => /^open: This file is not a complete saved Linux/.test(await notice(t)), `the notice for ${what}`, 60_000);
			await t.p.click("#notice button");
			x.eq(await count(t), 1, `machines after ${what}`);
		}
		x.eq(await t.must("sha256sum </home/user/big"), sum, "the file in Linux after bad files");
		x.ok(await counter(t) > 0, "the program still runs");

		// Another browser, and a site that has no part of this release any more.
		await x.b.close();
		const dir = x.dir;
		(x as { dir: string }).dir = `${dir}-2`;
		(await import("node:fs")).rmSync(x.dir, { recursive: true, force: true });
		await x.browser();
		t = await x.tab(init);
		await t.waitView("front");
		x.s.refuse = (path) => path.startsWith("/c/") && !path.endsWith("/release.json");
		await open(t, small);
		await wait(async () => /version of the system that this site does not have/.test(await t.p.textContent("#warnings") ?? ""), "the answer to a small file on a site without the system");
		await open(t, file);
		let r = await t.waitRunning();
		x.eq(r.how, "booted", "the machine of the file");
		x.eq(await t.must("sha256sum </home/user/big"), sum, "the file in the other browser");
		x.eq((await t.must(ID)).split("\n")[0], id, "it is the same machine");
		x.eq(await t.must(RUNNING), "running", "systemd");
		x.s.refuse = () => false;

		// Replace a machine that runs, but only after the question.
		await t.must("echo new >/home/user/new; sync");
		await open(t, small);
		await wait(() => asked(t), "the question");
		await t.p.evaluate("document.querySelector('#d-ask button[value=close]').click()");
		x.eq(await t.must("cat /home/user/new"), "new", "after the answer no");
		await open(t, small);
		await wait(() => asked(t), "the question");
		await t.p.click("#ask-yes");
		await wait(async () => await t.view() !== "machine", "the machine goes away");
		r = await t.waitRunning();
		x.eq(await t.must("ls /home/user"), "big", "after the answer yes");
		await wait(async () => await count(t) === 1, "the old machine is deleted when the new one has started");

		// Erase: a new machine, and nothing of the old one.
		await t.p.evaluate("void bunix.menu.do('erase')");
		await t.p.waitForFunction("document.getElementById('d-ask').open", null, { timeout: 60_000 });
		x.match(await t.p.textContent("#d-ask"), /Nobody can bring them back/);
		x.s.forget();
		await t.p.click("#ask-yes");
		await wait(async () => await t.view() !== "machine", "the machine goes away");
		const e = await t.waitRunning();
		x.eq(e.how, "source", "a new machine after an erase");
		x.ok((await t.must(ID)).split("\n")[0] !== id, "it has a new identity");
		x.eq(await t.must("ls /home/user"), "", "no file of the old machine");
		x.eq(await count(t), 1, "machines after an erase");
		for (const f of [file, small, bad]) (await import("node:fs")).rmSync(f);
	} },
});
