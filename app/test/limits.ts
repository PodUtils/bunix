// SPDX-License-Identifier: 0BSD
// Browsers and hosts that lack something, a full drive, and a new version of
// the site.   node test/limits.ts [CASE...]
//   `update` also needs UNKERNEL_WASM and the variables of build.sh

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Release } from "../src/release.ts";
import type { Site } from "../src/site.ts";
import { words } from "../src/words.ts";
import { main, type Bench } from "./case.ts";
import { need } from "./chrome.ts";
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

/** A correct wasm file that is no kernel. */
const NO_KERNEL = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);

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
		x.match(text, /^jspi: Edge is using enhanced security for this site/);
		x.match(text, /Click the lock to the left of the address/);
		x.match(text, /Turn off "Use enhanced security for this site"/);
		x.match(text, /edge:\/\/settings\/privacy\/security/);
		x.eq(await t.p.evaluate("bunix.session"), null, "no machine starts");
		await t.p.screenshot({ path: `${x.dir}.png` });
		await t.p.close();

		// The same page in a browser that is right has no problem: the check can fail and can pass.
		t = await x.tab(EDGE);
		await t.make();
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
		x.match(text, /^jspi: This browser has turned off a feature that Linux needs/);
	} },

	/** A host that cannot send the two headers. */
	headers: { options: { isolation: false }, async run(x) {
		const t = await x.first();
		x.eq(await t.p.evaluate("crossOriginIsolated"), true, "the service worker adds the headers");
		await t.waitRunning();
		await t.waitText(PROMPT);
		x.eq(await t.must("systemctl is-system-running --wait"), "running", "systemd");
	} },

	/** A host that ignores ranges, as most free ones do: each piece is loaded one time. */
	pieces: { options: { ranges: false }, async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		x.eq(await t.must("cd /usr/lib/aarch64-linux-gnu; md5sum libc.so.6 >/dev/null; dpkg -V libc6 bash coreutils perl-base && echo same", "root", 240_000), "same", "files of the image");
		await wait(() => t.p.evaluate("bunix.session.machine.stats?.offline"), "the whole image", 120_000);
		const digest = x.s.main.image, image = x.s.sentOf(digest), { bytes } = x.s.release.parts[digest]!;
		x.note(`the image has ${(bytes / 1e6).toFixed(1)} MB, the host sent ${(image / 1e6).toFixed(1)} MB`);
		x.ok(image < 1.02 * bytes, "pieces are loaded again");
	} },

	/** The drive is full: writes wait and lose nothing. */
	full: { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await wait(() => t.p.evaluate("bunix.session.machine.stats?.offline"), "the whole image", 120_000);
		const cdp = await x.b.ctx.newCDPSession(t.p), origin = new URL(x.s.url).origin;
		const limit = async (more: number | null) => {
			const used = await t.p.evaluate("navigator.storage.estimate().then((e) => e.usage)") as number;
			await cdp.send("Storage.overrideQuotaForOrigin", { origin, ...(more === null ? {} : { quotaSize: used + more }) });
		};
		await limit(60e6);
		const all = t.sh("cd /home/user; for i in $(seq 1 12); do head -c 20000000 /dev/urandom >f$i; sync; sha256sum f$i; done | tee /run/sums; echo end", "root", 400_000);
		await wait(async () => /^space: /.test(await notice(t)), "the notice that the drive is almost full", 90_000);
		x.note(`first: ${await notice(t)}`);
		await wait(async () => (await notice(t)).startsWith(`space: ${words.storage.pcFull}`), "the notice that the drive is full", 90_000).catch(async (e) => {
			const info = await t.p.evaluate(`(async () => { const c = new BroadcastChannel("web-disk:" + bunix.record.id + "/main"), a = new Promise((r) => (c.onmessage = (e) => { if (e.data.answer === 7) r(e.data.value ?? e.data.error); })); c.postMessage({ ask: 7, what: "info" });
				return JSON.stringify([await Promise.race([a, new Promise((r) => setTimeout(r, 3000, "no answer"))]), await navigator.storage.estimate(), bunix.session.state, bunix.session.machine?.state]); })()`);
			throw new Error(`${(e as Error).message}\n${await notice(t)}\n${info}`);
		});
		// Linux knows how much it can still write: a program hears "no space left", and nobody waits.
		const before = await t.p.evaluate("bunix.session.machine.stats.dataBytes") as number;
		await sleep(3000);
		x.eq(await t.p.evaluate("bunix.session.state"), "running", "the machine lives");
		const r = await all;
		await limit(null);
		// Nothing runs in Linux now, so the page itself must find the room.
		await wait(async () => !/^space: /.test(await notice(t)), "the notice goes away by itself", 20_000);
		x.match(r.stdout, /\nend\n$/, "no program hangs on a full drive");
		x.match(r.stderr, /No space left on device/, "the program hears of it");
		x.eq(r.stdout.trim().split("\n").length, 13, "all files");
		x.eq(await t.must("cd /home/user; sync; echo 3 >/proc/sys/vm/drop_caches; sha256sum f*| sort"), await t.must("grep -v end /run/sums | sort"), "the sums from the disk");
		x.eq(await t.must("dmesg | grep -ciE 'i/o error|remounting|ext4-fs error' || true"), "0", "errors in the kernel's log");
		x.note(`the disk had ${(before / 1e6).toFixed(0)} MB when the drive was full`);
		// The page tells Linux of the new room, and that takes a moment.
		const t1 = Date.now();
		await wait(async () => (await t.sh("cd /home/user; head -c 20000000 /dev/urandom >more && sync && stat -c %s more", "root")).stdout.trim() === "20000000", "Linux writes again when the drive has space", 20_000).catch(async (e) => {
			const page = await t.p.evaluate("bunix.storage?.use().then((u) => JSON.stringify([u, bunix.session.machine.stats, bunix.log.slice(-6)]))"), linux = await t.sh("cat /run/podos/guest.log /run/podos/space /sys/fs/ext4/*/reserved_clusters; ps -eo pid,etimes,args | grep podos | grep -v grep; df -B1 / /home/user | tail -n +2; ls /run/podos /sys/fs/ext4 2>/dev/null; head -c 1000000 /dev/zero >/home/user/more; echo exit $?; journalctl -b -n 12 --no-pager -o cat", "root");
			throw new Error(`${(e as Error).message}\npage: ${page}\nLinux: ${linux.stdout}${linux.stderr}`);
		});
		x.note(`Linux writes again ${Date.now() - t1} ms after the notice went away`);
		const [first, second] = (await t.must("cd /home/user; sha256sum <more; echo 3 >/proc/sys/vm/drop_caches; sha256sum <more", "root")).split("\n");
		x.eq(first === second, true, "what it writes is on the disk");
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
		await t.p.evaluate("(() => { const m = document.getElementById('st-memory'); m.value = '1024'; m.dispatchEvent(new Event('change', { bubbles: true })); m.dispatchEvent(new Event('input', { bubbles: true })); })()");
		await t.p.click("#st-ok");
		await wait(async () => await t.view() !== "machine", "the restart");
		await t.waitRunning();
		x.ok(await mib(t) > 950, "Linux has 1024 MB");
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.close();
		t = await x.tab();
		const r = await t.waitRunning();
		x.eq(r.how, "resumed", `the next visit (${r.why?.code})`);
		x.ok(await mib(t) > 950, "the setting stays");
		x.eq(await t.must("cat /home/user/m"), "mem", "the file");
		x.note(`${small} MiB, then ${await mib(t)} MiB`);
	} },

	/**
	 * New versions of the site. The machine stays with its release, also when
	 * the site has it no more. A new kernel comes at a clean restart, and one
	 * that does not start goes away again.
	 */
	update: { async run(x) {
		const now = process.env.OUT!, link = `${x.dir}-site`, file = need("UNKERNEL_WASM"), bytes = readFileSync(file);
		/** A build of the site with another kernel, and with nothing of the old release. */
		const build = (name: string, kernel: Buffer) => {
			const out = `${x.dir}-${name}`, wasm = `${out}.wasm`;
			rmSync(out, { recursive: true, force: true });
			mkdirSync(out);
			writeFileSync(wasm, kernel);
			execFileSync(process.execPath, [join(import.meta.dirname, "../pack.ts")], { env: { ...process.env, OUT: out, UNKERNEL_WASM: wasm, PACKS: "" }, stdio: "pipe" });
			rmSync(wasm);
			return out;
		};
		// A section that no engine reads gives another file and the same program.
		const good = build("good", Buffer.concat([bytes, Buffer.from([0, 5, 4]), Buffer.from("test")])), broken = build("broken", NO_KERNEL);
		const show = (dir: string) => {
			rmSync(link, { force: true });
			symlinkSync(dir, link);
		};
		show(now);
		await x.s.stop();
		(x.s as { dir: string }).dir = link;
		await x.s.start(x.s.port);
		const site = (dir: string) => JSON.parse(readFileSync(join(dir, "site.json"), "utf8")) as Site;
		const visit = async (dir: string): Promise<Tab> => {
			show(dir);
			let t = await x.tab();
			await t.waitRunning();
			await wait(() => t.p.evaluate("navigator.serviceWorker.getRegistration().then((r) => !!r.waiting)"), "the new version waits");
			await t.p.close();
			t = await x.tab();
			await wait(async () => await t.p.evaluate("globalThis.bunix?.site?.build").catch(() => "") === site(dir).build, "the new page");
			await t.waitRunning();
			await wait(() => t.p.evaluate("bunix.record.state === 'ready' && !bunix.record.previous"), "the machine answers");
			return t;
		};
		const kernel = (t: Tab) => t.p.evaluate("bunix.session.system.kernel"), files = "cat /home/user/o; systemctl is-system-running --wait";
		const main = (dir: string) => { const { release } = site(dir), r = JSON.parse(readFileSync(join(dir, `c/${release}/release.json`), "utf8")) as Release; return r.systems[r.system]!; };

		let t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must("echo old >/home/user/o; sync");
		await wait(() => t.p.evaluate("bunix.session.machine.stats?.offline"), "the whole image", 120_000);
		await wait(async () => /the parts for a start without internet are kept/.test((await t.report()).log.join("\n")), "the kept parts");
		await t.p.close();

		t = await visit(good);
		x.eq(await kernel(t), main(now).kernel, "after an update of the site, the machine has its old kernel");
		x.eq(await t.must(files), "old\nrunning", "the files");
		await t.waitText(PROMPT);
		await t.type("sudo reboot");
		await wait(async () => await kernel(t).catch(() => "") === main(good).kernel, "the new kernel at a clean restart");
		await t.waitRunning();
		await wait(() => t.p.evaluate("!bunix.record.previous"), "the new kernel is proven");
		x.eq(await t.must(files), "old\nrunning", "the files with the new kernel");
		await wait(async () => !(await t.p.evaluate("caches.open('bunix-content').then((c) => c.keys()).then((k) => k.map((r) => r.url).join())") as string).includes(main(now).kernel), "the old kernel is deleted");
		await t.p.close();

		t = await visit(broken);
		await t.waitText(PROMPT);
		await t.type("sudo reboot");
		await wait(async () => (await notice(t)).startsWith(`back: ${words.wentBack}`), "the notice after a kernel that does not start");
		await t.waitRunning();
		x.eq(await kernel(t), main(good).kernel, "the kernel that worked is back");
		x.eq(await t.must(files), "old\nrunning", "the files after the broken kernel");
		await t.waitText(PROMPT);
		await t.type("sudo reboot");
		await wait(async () => (await notice(t)).startsWith(`again: ${words.restart}`), "the notice of the restart");
		await t.waitRunning();
		x.eq(await kernel(t), main(good).kernel, "the broken kernel is not tried again");
		for (const d of [link, good, broken]) rmSync(d, { recursive: true, force: true });
	} },
});
