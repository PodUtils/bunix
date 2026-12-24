// SPDX-License-Identifier: 0BSD
// "Use my own Linux" in a real browser. OWN is a directory with
//   guest-import/, guest-plain, guest-jobs   the maker of podos, for an image that does not have it
//   alpine.tar.gz   the root of an Alpine for arm64, and alpine-x86.tar.gz one for x86-64
//
//   OWN=DIR node app/test/own.ts [CASE...]
//
//   offer    the way is on the first page only when the release has it on. This case needs no OWN
//   file     a tar becomes a machine: its first start, a later visit, a start from the disk
//   image    the same from a registry, by its name
//   docker   the same from a file of `docker save` (docker-save.tar)
//   fedora   a whole system with systemd (fedora.tar.xz, the root of linuxcontainers.org)
//   wrong    another processor, a file that is no Linux, and a name that is none: each has its words
//   cut      the browser is killed while the helper works: nothing of it is left, and the page begins again

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CATALOG } from "../src/setup/choices.ts";
import { main, type Bench } from "./case.ts";
import { leave, open, page, picture } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

const own = process.env.OWN ?? "", PODOS = "/usr/lib/podos";

/** A release can leave this way out (features/catalog.json). The tests of it switch it on. */
const offer = (t: Tab) => t.p.evaluate("bunix.setup.ways['own-linux'] = true, bunix.setup.open(bunix.newest, [], null)");

/** The page "Use my own Linux", with a release and an image that can do it. */
async function bring(x: Bench, after: "kill" | "" = ""): Promise<Tab> {
	const t = await open(x, after), dir = join(own, "guest-import");
	await offer(t);
	if (!await t.p.evaluate("Object.values(bunix.newest.systems).some((s) => s.agent.limits.import)")) {
		const files = [...readdirSync(dir).filter((f) => f.endsWith(".py")).map((f) => `guest-import/${f}`), "guest-plain", "guest-jobs"].map((f) => [f, readFileSync(join(own, f)).toString("base64")]);
		await t.p.evaluate(`(async () => {
			for (const s of Object.values(bunix.newest.systems)) s.agent.limits.import = 600;
			bunix.setup.prepare = async (w) => { for (const [f, b] of ${JSON.stringify(files)}) {
				const r = await w.session.machine.exec({ file: "/bin/sh", args: ["-c", 'mkdir -p ${PODOS}/guest-import && printf %s "$1" | base64 -d >${PODOS}/' + f, "sh", b] });
				if (r.exitCode) throw new Error(r.stderr);
			} };
			await bunix.setup.open(bunix.newest, [], null);
		})()`);
	}
	await t.p.click("#setup-bring");
	await picture(t, "own-choice");
	return t;
}

const said = (t: Tab) => t.p.evaluate("document.getElementById('setup-no')?.hidden === false ? document.getElementById('setup-no').innerText : ''") as Promise<string>;

async function choose(t: Tab, file: string): Promise<void> {
	const [picker] = await Promise.all([t.p.waitForEvent("filechooser"), t.p.click("#own-choose")]);
	await picker.setFiles(file);
}

async function made(x: Bench, t: Tab): Promise<void> {
	const t0 = Date.now(), steps: string[] = [];
	for (let now = "", told = t0; await page(t) !== "ready"; await sleep(200)) {
		const s = await t.p.evaluate("document.querySelector('#setup .setup-steps [data-s=now]')?.dataset.step ?? ''") as string, no = await said(t);
		if (s === "read" && now !== s) await picture(t, "own-read");
		if (s && s !== now) steps.push(`${now = s} at ${((Date.now() - t0) / 1000).toFixed(1)} s`);
		if (no || Date.now() - t0 > 15 * 60_000) throw new Error(`${no || "15 minutes"}\n${await t.p.evaluate("(document.querySelector('#setup-say pre')?.textContent ?? '').slice(-2500) + '\\n' + bunix.log.slice(-25).join('\\n')")}`);
		// An unknown Linux can stand still anywhere, so the log says at once how far it is.
		if (Date.now() - told > 20_000) {
			told = Date.now();
			console.log(`${((told - t0) / 1000).toFixed(0)} s: ${steps.at(-1)}; ${await t.p.evaluate("bunix.log.at(-1) + ' | ' + (document.querySelector('#setup-say pre')?.textContent ?? '').trim().split('\\n').at(-1) + ' | ' + (document.querySelector('.trouble:not([hidden])')?.innerText ?? '')")}\n   ${(await t.text().catch(String)).trim().split("\n").slice(-4).join(" / ")}`);
		}
	}
	await picture(t, "own-ready");
	x.note(`${steps.join(", ")}; ready at ${((Date.now() - t0) / 1000).toFixed(1)} s`);
	const r = await t.p.evaluate("bunix.record") as { name: string; own: string; title: string };
	x.note(`${r.name}: ${r.title}`);
	x.eq(await t.p.evaluate("Promise.all([bunix.machines.list(), bunix.machines.unfinished()]).then((l) => l.flat().length)"), 1, "machines: the helper is gone");
	await t.p.click("#setup button.main");
	await t.waitRunning();
}

/** A hidden tab must not put a program to sleep that waits for the network. */
async function jobs(x: Bench, t: Tab): Promise<void> {
	const now = async (want: RegExp) => {
		for (const end = Date.now() + 40_000; ; await sleep(500)) {
			const l = await t.p.evaluate("bunix.session.machine.stats?.jobs ?? null") as string[] | null;
			if (l && want.test(l.join())) return;
			if (Date.now() > end) throw new Error(`the work of the user is ${JSON.stringify(l)}, and not ${want}`);
		}
	};
	await now(/^$/);
	await t.type("mkfifo ~/p; nc dl-cdn.alpinelinux.org 80 <>~/p &");
	await now(/^nc\[\d+\] network$/);
	await t.type("kill $!; rm ~/p");
	await now(/^$/);
	x.note("a program that waits for the network counts as work");
}

async function works(x: Bench, t: Tab, id: string): Promise<void> {
	x.match(await t.must("cat /etc/os-release"), new RegExp(`^ID="?${id}"?$`, "m"));
	// The person at the console is the user of this Linux, and not root.
	await t.type("id -u; echo mine >~/file; sync; echo w$((40+2))");
	x.match(await t.waitText(/\nw42\s/), /\n1000\n/, "the account at the console");
	await leave(x, t);
	await x.browser();
	const next = await open(x), t0 = Date.now();
	await next.waitRunning();
	x.note(`the next visit: ${Date.now() - t0} ms from the address to Linux`);
	x.eq(await next.must("cat /home/user/file"), "mine", "the file at the next visit");
	// And from the disk, after a power off.
	await next.p.evaluate("bunix.session.powerOff()");
	for (const end = Date.now() + 60_000; !await next.p.evaluate("['off', 'gone'].includes(bunix.session?.state)"); await sleep(200)) if (Date.now() > end) throw new Error("Linux did not turn off in 60 s");
	await next.p.reload();
	const cold = await next.mayStartAnew("it was turned off before");
	x.eq([cold.how, await next.must("cat /home/user/file")], ["booted", "mine"], "a start from the disk");
}

await main({
	offer: { async run(x) {
		const t = await open(x), there = () => t.p.evaluate("!!document.getElementById('setup-bring')"), machines = () => t.p.evaluate("bunix.machines.unfinished().then((l) => l.length)");
		x.eq(await there(), CATALOG.ways["own-linux"], "the first page is as the catalogue says");
		const asked = x.s.asked.length;
		await offer(t);
		x.ok(await there(), "switched on");
		await t.p.click("#setup-bring");
		x.ok(await t.p.evaluate("!!document.getElementById('own-choose')"), "its page");
		await t.p.evaluate("bunix.setup.ways['own-linux'] = false, bunix.setup.open(bunix.newest, [], null)");
		x.eq([await there(), await page(t), await machines()], [false, "welcome", 0], "switched off again");
		x.note(`${x.s.asked.length - asked} requests for it: ${x.s.asked.slice(asked).join(" ")}`);
	} },
	file: { async run(x) {
		const t = await bring(x);
		await choose(t, join(own, "alpine.tar.gz"));
		await made(x, t);
		await jobs(x, t);
		await works(x, t, "alpine");
	} },
	image: { async run(x) {
		const t = await bring(x);
		await t.p.fill("#own-name", "alpine:3");
		await t.p.click("#own-get");
		await made(x, t);
		await works(x, t, "alpine");
	} },
	docker: { async run(x) {
		const t = await bring(x);
		await choose(t, join(own, "docker-save.tar"));
		await made(x, t);
		await works(x, t, "alpine");
	} },
	fedora: { async run(x) {
		const t = await bring(x);
		await choose(t, join(own, "fedora.tar.xz"));
		await made(x, t);
		x.note(`systemd: ${await t.must("systemctl is-system-running --wait; systemctl --failed --no-legend --plain")}`);
		await works(x, t, "fedora");
	} },
	wrong: { async run(x) {
		const t = await bring(x), junk = join(x.dir, "holiday.tar");
		await t.p.fill("#own-name", "not a name");
		await t.p.click("#own-get");
		x.match(await said(t), /isn't the name of a container image/);
		writeFileSync(junk, "a letter, and no Linux\n".repeat(5000));
		for (const [file, words] of [[join(own, "alpine-x86.tar.gz"), /another kind of processor/], [junk, /doesn't look like a whole Linux/]] as const) {
			await choose(t, file);
			for (const end = Date.now() + 10 * 60_000; !(await said(t)); await sleep(300)) if (Date.now() > end) throw new Error(`no words about ${file}`);
			x.match(await said(t), words);
			await picture(t, `own-no-${file === junk ? "junk" : "x86"}`);
		}
		x.eq(await t.p.evaluate("Promise.all([bunix.machines.list(), bunix.machines.unfinished()]).then((l) => l.flat().length)"), 0, "machines after three refusals");
	} },
	cut: { async run(x) {
		let t = await bring(x);
		await choose(t, join(own, "alpine.tar.gz"));
		await t.waitFor("document.querySelector('#setup .setup-steps [data-s=now]')?.dataset.step === 'read'", 300_000);
		x.b.kill("browser");
		await x.b.gone();
		await x.browser();
		t = await open(x, "kill");
		x.eq(await page(t), "welcome", "the page begins again");
		const left = "(async () => { const d = await (await navigator.storageBuckets.open('web-disk')).getDirectory(), n = async (p) => { const l = []; try { for await (const k of (await d.getDirectoryHandle(p)).keys()) l.push(k); } catch {} return l.length; }; return [await n('imports'), await n('machines-2')]; })()";
		await sleep(3000);
		x.eq(await t.p.evaluate(left), [0, 0], "what the cut import left");
	} },
});
