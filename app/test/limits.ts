// SPDX-License-Identifier: 0BSD
// Browsers and hosts that lack something, a full drive, and a new version of
// the site.   node test/limits.ts [CASE...]
//   SITE_OLD=directory   for `update`: a build of the site with another image

import { cpSync, existsSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { main, type Bench } from "./case.ts";
import { fsck } from "./fsck.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

const EDGE = `Object.defineProperty(navigator, "userAgentData", { value: { brands: [{ brand: "Chromium", version: "161" }, { brand: "Microsoft Edge", version: "161" }], mobile: false } });
Object.defineProperty(navigator, "userAgent", { value: navigator.userAgent + " Edg/161.0.0.0" });`;
const NO_JSPI = "delete WebAssembly.Suspending; delete WebAssembly.promising;";
const problem = (t: Tab) => t.p.evaluate("[...document.querySelectorAll('#problem [data-problem]')].map((e) => e.dataset.problem + ': ' + e.innerText).join('\\n')") as Promise<string>;
const notice = (t: Tab) => t.p.evaluate("document.getElementById('notice').hidden ? '' : document.getElementById('notice').dataset.id + ': ' + document.getElementById('notice-text').textContent") as Promise<string>;
const wait = async (fn: () => Promise<unknown>, what: string, ms = 60_000): Promise<void> => {
	for (const end = Date.now() + ms; !(await fn());) {
		if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
		await sleep(100);
	}
};

/** Another name than localhost, which browsers trust more. */
async function named(x: Bench, js = ""): Promise<void> {
	await x.b.close();
	const origin = `http://linux.example:${x.s.port}`;
	Object.defineProperty(x.s, "url", { value: `${origin}/` });
	await x.browser({ args: ["--host-resolver-rules=MAP linux.example 127.0.0.1", `--unsafely-treat-insecure-origin-as-secure=${origin}`, ...(js ? [`--js-flags=${js}`] : [])] });
}

await main({
	/** Edge with its enhanced security: the page names the setting, and after the change all goes on. */
	edge: { async run(x) {
		await named(x);
		let t = await x.tab(EDGE + NO_JSPI);
		await t.waitView("problem");
		let text = await problem(t);
		x.match(text, /^jspi: Edge has its enhanced security on for this site/);
		x.match(text, /Click the lock at the left of the address/);
		x.match(text, /Turn off "Use enhanced security for this site"/);
		x.match(text, /edge:\/\/settings\/privacy\/security/);
		x.eq(await t.p.evaluate("bunix.session"), null, "no machine starts");
		await t.p.screenshot({ path: `${x.dir}.png` });
		await t.p.close();

		// The same page in a browser that is right has no problem: the check can fail and can pass.
		t = await x.tab(EDGE);
		await t.waitView("front");
		await t.p.click("#start");
		await t.waitRunning();
		await t.must("echo mine >/home/user/m; sync");
		await t.p.close();
		// A machine is there, and the setting is on again: nothing is lost.
		t = await x.tab(EDGE + NO_JSPI);
		await t.waitView("problem");
		await t.p.close();
		t = await x.tab(EDGE);
		await t.waitRunning();
		x.eq(await t.must("cat /home/user/m"), "mine", "the files after the change of the setting");

		// No wasm at all, as with all compilers off.
		await named(x, "--jitless");
		t = await x.tab();
		await t.waitView("problem");
		text = await problem(t);
		x.match(text, /^jspi: This browser has turned off a part of WebAssembly/);
	} },

	/** A host that cannot send the two headers. */
	headers: { options: { isolation: false }, async run(x) {
		const t = await x.first();
		x.eq(await t.p.evaluate("crossOriginIsolated"), true, "the service worker adds the headers");
		await t.waitRunning();
		await t.waitText(PROMPT);
		x.eq(await t.must("systemctl is-system-running --wait"), "running", "systemd");
	} },

	/** A host that ignores ranges: whole parts, each one time. */
	ranges: { options: { ranges: false }, async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		x.eq(await t.must("cd /usr/lib/aarch64-linux-gnu; md5sum libc.so.6 >/dev/null; dpkg -V libc6 bash coreutils perl-base && echo same", "root", 240_000), "same", "files of the image");
		await wait(() => t.p.evaluate("(({ chunks, total }) => chunks === total)(bunix.session.machine.stats?.image ?? { chunks: 0, total: 1 })"), "the whole image", 120_000);
		const image = [...x.s.sent].filter(([p]) => p.startsWith("/i/")).reduce((n, [, b]) => n + b, 0);
		x.note(`the image has ${(x.s.site.image.size / 1e6).toFixed(0)} MB, the host sent ${(image / 1e6).toFixed(0)} MB`);
		x.ok(image < 2.2 * x.s.site.image.size, "parts are fetched again and again");
	} },

	/** The drive is full: writes wait and lose nothing. */
	full: { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await wait(() => t.p.evaluate("(({ chunks, total }) => chunks === total)(bunix.session.machine.stats?.image ?? { chunks: 0, total: 1 })"), "the whole image", 120_000);
		const cdp = await x.b.ctx.newCDPSession(t.p), origin = new URL(x.s.url).origin;
		const limit = async (more: number | null) => {
			const used = await t.p.evaluate("navigator.storage.estimate().then((e) => e.usage)") as number;
			await cdp.send("Storage.overrideQuotaForOrigin", { origin, ...(more === null ? {} : { quotaSize: used + more }) });
		};
		await limit(60e6);
		const all = t.sh("cd /home/user; for i in $(seq 1 12); do head -c 20000000 /dev/urandom >f$i; sync; sha256sum f$i; done | tee /run/sums; echo end", "root", 400_000);
		await wait(async () => /^space: /.test(await notice(t)), "the notice that the drive is almost full", 90_000);
		x.note(`first: ${await notice(t)}`);
		await wait(async () => /^space: The drive of this PC is full/.test(await notice(t)), "the notice that the drive is full", 90_000).catch(async (e) => {
			const info = await t.p.evaluate(`(async () => { const c = new BroadcastChannel("web-disk:bunix/main"), a = new Promise((r) => (c.onmessage = (e) => { if (e.data.answer === 7) r(e.data.value ?? e.data.error); })); c.postMessage({ ask: 7, what: "info" });
				return JSON.stringify([await Promise.race([a, new Promise((r) => setTimeout(r, 3000, "no answer"))]), await navigator.storage.estimate(), bunix.session.state, bunix.session.machine?.state]); })()`);
			throw new Error(`${(e as Error).message}\n${await notice(t)}\n${info}`);
		});
		// The guest waits, and it still answers for what is in its memory.
		const before = await t.p.evaluate("bunix.session.machine.stats.dataBytes") as number;
		await sleep(3000);
		x.eq(await t.p.evaluate("bunix.session.state"), "running", "the machine lives");
		await limit(null);
		await t.p.click("#notice button");
		const r = await all;
		x.match(r.stdout, /\nend\n$/, "the writes go on after the drive has space");
		x.eq(r.stdout.trim().split("\n").length, 13, "all files");
		x.eq(await t.must("cd /home/user; sync; echo 3 >/proc/sys/vm/drop_caches; sha256sum f*| sort"), await t.must("grep -v end /run/sums | sort"), "the sums from the disk");
		x.eq(await t.must("dmesg | grep -ciE 'i/o error|remounting|ext4-fs error' || true"), "0", "errors in the kernel's log");
		x.note(`the disk had ${(before / 1e6).toFixed(0)} MB when the drive was full`);
		await wait(async () => !/^space: /.test(await notice(t)), "the notice goes away");
		await t.p.close();
		x.ok(await fsck(x.b, x.s, x.tools, `${x.dir}.img`), "a clean file system");
		rmSync(`${x.dir}.img`);
	} },

	/** The memory setting takes effect with a restart, and it stays. */
	memory: { async run(x) {
		let t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must("echo mem >/home/user/m; sync");
		const mib = async (y: Tab) => Number(await y.must("awk '/^MemTotal/{print int($2/1024)}' /proc/meminfo"));
		const small = await mib(t);
		await t.p.click("#m-more");
		await t.p.click("[data-do=memory]");
		await t.p.evaluate("document.getElementById('memory').value = '1024'");
		await t.p.click("#memory-ok");
		await wait(async () => await t.view() !== "machine", "the restart");
		await t.waitRunning();
		x.ok(await mib(t) > 950, "Linux has 1024 MB");
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.close();
		t = await x.tab();
		const r = await t.waitRunning();
		x.eq(r.how, "resumed", `the next visit (${r.why})`);
		x.ok(await mib(t) > 950, "the setting stays");
		x.eq(await t.must("cat /home/user/m"), "mem", "the file");
		x.note(`${small} MiB, then ${await mib(t)} MiB`);
	} },

	/** A new version of the site: the page changes, the machine keeps its image and its files. */
	update: { async run(x) {
		const old = process.env.SITE_OLD ?? "", now = process.env.OUT!, link = `${x.dir}-site`, both = `${x.dir}-new`;
		if (!existsSync(join(old, "site.json"))) throw new Error("set SITE_OLD");
		// The new site keeps the image of the old one next to its own.
		rmSync(both, { recursive: true, force: true });
		cpSync(now, both, { recursive: true });
		cpSync(join(old, "i"), join(both, "i"), { recursive: true });
		const show = (dir: string) => {
			rmSync(link, { force: true });
			symlinkSync(dir, link);
		};
		show(old);
		await x.s.stop();
		(x.s as { dir: string }).dir = link;
		await x.s.start(x.s.port);
		const build = (dir: string) => (JSON.parse(readFileSync(join(dir, "site.json"), "utf8")) as { build: string }).build;
		let t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		const image = await t.must("cat /usr/lib/kw-image; echo old >/home/user/o; sync");
		await t.p.close();
		show(both);
		t = await x.tab();
		await t.waitRunning();
		x.eq(await t.p.evaluate("bunix.site.build"), build(old), "the first visit after the change still has the old page");
		await wait(() => t.p.evaluate("navigator.serviceWorker.getRegistration().then((r) => !!r.waiting)"), "the new version waits");
		await t.p.close();
		// The notes of the page are lost too: the disk itself says which image it needs.
		t = await x.tab("localStorage.removeItem('bunix.image')");
		await wait(async () => await t.p.evaluate("globalThis.bunix?.site?.build").catch(() => "") === build(both), "the new page");
		await t.waitRunning();
		x.eq(await t.must("cat /usr/lib/kw-image; cat /home/user/o"), `${image}\nold`, "the machine has its old image and its files");
		x.eq(await t.must("systemctl is-system-running --wait"), "running", "systemd");
		for (const d of [link, both]) rmSync(d, { recursive: true, force: true });
	} },
});
