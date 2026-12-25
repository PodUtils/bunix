// SPDX-License-Identifier: 0BSD
// The step that each user takes at a deployment: a Linux that was made with
// the public version goes on with the new one, with its programs, its files
// and its own kernel, and gets the new kernel at a clean restart.
//
//   OLD_SITE=DIR node test/from-public.ts [whole] [early] [killed]
//   DIR: the files of the public version, as its host has them

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { readSite, Switch } from "./builds.ts";
import { main, type Bench } from "./case.ts";
import { need } from "./chrome.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

const old = need("OLD_SITE"), now = process.env.OUT!;

async function wait(fn: () => Promise<unknown>, what: string, ms = 60_000): Promise<void> {
	for (const end = Date.now() + ms; !(await fn().catch(() => false));) {
		if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
		await sleep(100);
	}
}

/** The new version as a deployment leaves it: the host keeps the content of the version before. */
function deployed(out: string): string {
	rmSync(out, { recursive: true, force: true });
	mkdirSync(join(out, "c"), { recursive: true });
	for (const f of readdirSync(now)) if (f !== "c") cpSync(join(now, f), join(out, f), { recursive: true });
	for (const from of [now, old]) for (const d of readdirSync(join(from, "c"))) if (!existsSync(join(out, "c", d))) symlinkSync(join(from, "c", d), join(out, "c", d), "junction");
	return out;
}

const build = (t: Tab) => t.p.evaluate("globalThis.bunix?.site?.build ?? ''").then(String, () => "");
const kernel = (t: Tab) => t.p.evaluate("bunix.session.system.kernel");
const FILES = "cd /home/user; cat mine; sha256sum <big; id -un; systemctl is-system-running --wait";

/** After a kill only a machine that stood still goes on: what Linux writes after its last save makes that save useless. */
const still = (t: Tab, what: string) => wait(() => t.p.evaluate("bunix.session.machine.state === 'parked'"), what, 120_000);
/** The user closes the tab, and the page has its time for that. */
async function leave(x: Bench, t: Tab): Promise<void> {
	await x.b.ctx.newPage();
	await t.p.close({ runBeforeUnload: true });
	await wait(async () => !x.b.ctx.pages().includes(t.p), "the end of the tab");
}

/** `ready`: the user stays until all of the system is here. `end`: how the old visit ends. */
async function go(x: Bench, ready: boolean, end: (t: Tab) => Promise<unknown>): Promise<void> {
	const site = deployed(`${x.dir}-new`), show = new Switch(x, old), [was, is] = [readSite(old), readSite(site)];
	try {
		await show.to(old);
		let t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must("cd /home/user; echo mine >mine; head -c 20000000 /dev/urandom >big; chown user: mine big; sync");
		const files = await t.must(FILES);
		await t.type("cd /tmp; W=public; echo set");
		await t.waitText(/\nset\n/);
		x.eq(await build(t), was.site.build, "the public version");
		await still(t, "the machine stands still");
		if (ready) await wait(() => t.p.evaluate("document.body.dataset.offline === 'ready'"), "all of the system", 180_000);
		const here = await t.p.evaluate("(({ chunks, total }) => `${chunks} of ${total}`)(bunix.session.machine.stats.image)");
		await end(t);

		await show.to(site);
		// The first visit after the deployment can still show the old page, and gets the new one behind it.
		for (let i = 0; ; i++) {
			t = await x.tab();
			const r = await t.waitRunning();
			x.eq(r.how, "resumed", `visit ${i + 1} after the deployment goes on from the memory`);
			await t.type(`echo $W$PWD ${i}`);
			await t.waitText(new RegExp(`\\npublic/tmp ${i}\\n`));
			if (await build(t) === is.site.build) {
				x.note(`the new page at visit ${i + 1}; ${here} pieces of the image were here${was.system.kernel === is.system.kernel ? "; both sites have the same kernel" : ""}`);
				break;
			}
			x.ok(i < 3, "the new page comes");
			await wait(() => t.p.evaluate("navigator.serviceWorker.getRegistration().then((r) => !!r.waiting)"), "the new version waits");
			await leave(x, t);
		}
		x.eq(await kernel(t), was.system.kernel, "the machine keeps its kernel while it runs");
		x.eq(await t.must(FILES), files, "the files");
		await wait(() => t.p.evaluate("bunix.session.machine.stats?.offline"), "the rest of its own image from the new site", 180_000);
		const started = async () => (await t.sh("cat /proc/sys/kernel/random/boot_id").catch(() => null))?.stdout.trim() || "", before = await started();
		await t.type("sudo reboot");
		await wait(async () => ![before, ""].includes(await started()), "Linux has started again");
		x.eq(await kernel(t), is.system.kernel, "the new kernel at a clean restart");
		await t.mayStartAnew("the user restarted Linux");
		await wait(() => t.p.evaluate("!bunix.record.previous"), "the new kernel is proven");
		x.eq(await t.must(FILES), files, "the files with the new kernel");
		x.eq(await t.must("dmesg | grep -ciE 'i/o error|ext4-fs error|erofs.*(error|corrupt)' || true"), "0", "errors in the kernel's log");
		await still(t, "the machine stands still with the new kernel");
		await x.b.kill("browser");
		await x.browser();
		t = await x.tab();
		x.eq((await t.waitRunning()).how, "resumed", "the next visit with the new kernel");
		x.eq(await t.must(FILES), files, "the files after a kill");
	} finally {
		show.end();
		rmSync(site, { recursive: true, force: true });
	}
}

await main({
	/** The user has all of the old system, and closes the tab. */
	whole: { run: (x) => go(x, true, (t) => leave(x, t)) },
	/** The user closes the tab before the rest of the image is here. */
	early: { run: (x) => go(x, false, (t) => leave(x, t)) },
	/** The browser dies in that moment. */
	killed: { async run(x) {
		await go(x, false, async () => {
			await x.b.kill("browser");
			await x.browser();
		});
	} },
});
