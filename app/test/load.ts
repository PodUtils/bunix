// SPDX-License-Identifier: 0BSD
// A site with faults, in a real Chromium: one bad part never stops the load
// of the others, a later visit completes it, the page says the truth about a
// start without internet, and a spare place helps at once.
//   node app/test/load.ts [CASE...]     `newer` also needs the variables of build.sh

import { rmSync } from "node:fs";
import type { OfflineState } from "../src/offline.ts";
import { size, words } from "../src/words.ts";
import { otherKernel, readSite, Switch } from "./builds.ts";
import { main, type Bench } from "./case.ts";
import { Chrome, profile, sleep, Tab, TestSite } from "./site.ts";

async function wait(fn: () => Promise<unknown>, what: string, ms = 60_000): Promise<void> {
	for (const end = Date.now() + ms; !(await fn());) {
		if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
		await sleep(100);
	}
}
const state = (t: Tab): Promise<string> => t.p.evaluate("bunix.session?.state ?? 'no session'");
const offline = (t: Tab): Promise<string> => t.p.evaluate("document.body.dataset.offline ?? ''");
const line = (t: Tab): Promise<string> => t.p.evaluate("(({ hidden, textContent }) => hidden ? '' : textContent)(document.getElementById('s-rest'))");
const chunks = (t: Tab): Promise<number[]> => t.p.evaluate("(({ chunks, total }) => [chunks, total])(bunix.session?.machine?.stats?.image ?? { chunks: 0, total: 1 })");
const missingLine = async (t: Tab): Promise<boolean> => {
	const { have, all, waits } = await t.p.evaluate("bunix.offline.state") as OfflineState;
	return waits && await line(t) === words.rest(size(have), size(all), true);
};
const about = async (t: Tab): Promise<string> => {
	await t.p.click("#m-more");
	const text = await t.p.textContent("#more-about");
	await t.p.click("#d-more button[value=close]");
	return text ?? "";
};
const piece = (x: Bench, i: number): string => {
	const { system, release } = readSite(x.s.dir);
	return `/c/${system.image}/${release.parts[system.image]!.files.at(i)}`;
};
/** The path of a piece of the image that the guest does not read in these cases: a whole visit without a fault tells it. */
async function unread(x: Bench): Promise<string> {
	const { system, release } = readSite(x.s.dir), { files, bytes } = release.parts[system.image]!, size = Math.ceil(bytes / files.length / 1048576) * 1048576;
	const t = await x.first("globalThis.bunixTest = { session: { trace: true } }");
	await t.waitRunning();
	await t.must("echo mine >/home/user/m; sync; cat /home/user/m");
	const reads = await t.p.evaluate("bunix.session.machine.ask('trace')") as [number, number][], used = new Set(reads.flatMap(([at, n]) => [Math.floor(at / size), Math.floor((at + n - 1) / size)]));
	const free = files.map((_, i) => i).filter((i) => !used.has(i));
	x.ok(free.length, `a piece that nobody reads: ${files.length} pieces, ${reads.length} reads`);
	await x.b.close();
	rmSync(x.dir, { recursive: true });
	await x.browser();
	x.s.forget();
	return piece(x, free.at(-1)!);
}

/** The first visit to a site that has a fault for one piece. */
async function broken(x: Bench, init = ""): Promise<Tab> {
	const bad = await unread(x);
	x.s.refuse = (path) => path === bad;
	const t = await x.first(init);
	await t.waitRunning();
	await t.must("echo mine >/home/user/m; sync");
	await wait(async () => (([have, all]) => have! < all! && have! >= all! - 4)(await chunks(t)), "all other pieces", 120_000);
	await wait(() => missingLine(t), "the state line says what is missing");
	x.eq(await offline(t), "not-yet", "the state");
	x.match(await about(t), /\.$/);
	x.ok(!/without internet/.test(await about(t)), "no promise of a start without internet");
	x.note(await line(t));
	return t;
}

/** The site is good again: a visit completes the rest, and the next one needs no site. `anew`: why the first of them may be a new start. */
async function complete(x: Bench, anew = ""): Promise<void> {
	x.s.refuse = () => false;
	x.s.forget();
	let t = await x.tab();
	await t.waitRunning(undefined, anew);
	await wait(async () => await offline(t) === "ready", "the rest arrives", 90_000);
	x.eq(await line(t), "", "the state line goes");
	x.ok((await about(t)).includes(words.offlineReady), "More confirms the complete offline copy");
	await t.parked();
	await x.b.close();
	x.s.down = true;
	await x.browser();
	await x.b.ctx.setOffline(true);
	t = await x.tab();
	await t.waitRunning();
	x.eq(await t.must("cat /home/user/m"), "mine", "the machine without internet");
	await wait(async () => await offline(t) === "ready", "the state without internet", 20_000);
}

/** One sum over all files of the system, read from the image and not from the memory of Linux. */
const ALL_FILES = "sync; echo 3 >/proc/sys/vm/drop_caches; find /usr -xdev -type f ! -path '*/__pycache__/*' -print0 | LC_ALL=C sort -z | xargs -0 cat | sha256sum | cut -d' ' -f1";
/** The same sum of a new machine in a browser of its own, on a site without a fault. A case that has its own sum gives it for the message. */
async function pure(x: Bench, seen: string): Promise<string> {
	const s = await new TestSite().start(), dir = profile("load-pure"), b = await Chrome.launch(dir);
	try {
		const t = await Tab.open(b, s);
		await t.waitView("setup");
		await t.p.evaluate("void bunix.first()");
		await t.waitRunning();
		const sum = await t.must(ALL_FILES, "root");
		x.note(`all files of the system: ${sum.slice(0, 12)}${sum === seen ? "" : `, and the other machine has ${seen.slice(0, 12)}`}`);
		return sum;
	} finally {
		await b.close();
		await s.stop();
	}
}

await main({
	/** HTTP 500 for one piece during the whole first visit. */
	bad: { async run(x) {
		const t = await broken(x);
		// Within the same visit it comes too, when the site is good again.
		x.s.refuse = () => false;
		await wait(async () => await offline(t) === "ready", "the load comes back to the piece", 90_000);
		await t.parked();
		await t.p.close();
		await complete(x);
	} },

	/** Two running machines share the stored pieces. The survivor finishes the image after the writer leaves. */
	shared: { async run(x) {
		const init = "globalThis.bunixTest = { session: { auto: false } }", writer = await broken(x, init);
		const first = await writer.p.evaluate("bunix.record.id"), { system } = readSite(x.s.dir);
		const prefix = `/c/${system.image}/`, missing = x.s.asked.find(path => path.startsWith(prefix) && x.s.refuse(path));
		x.ok(missing, "the writer still needs one piece");
		x.s.forget();
		const reader = await x.tab(init);
		await reader.waitView("other");
		await reader.p.evaluate("void bunix.first()");
		await reader.waitRunning();
		x.ok(await reader.p.evaluate("bunix.record.id") !== first, "the tabs run distinct machines");
		await reader.must("echo survivor >/home/user/shared-check; sync");
		await wait(async () => await offline(reader) !== "", "the first numbers of the machine");
		x.eq(await offline(reader), "not-yet", "the survivor still needs the missing piece");
		await writer.p.close();
		x.s.refuse = () => false;
		await reader.p.evaluate("bunix.retry()");
		await wait(async () => await offline(reader) === "ready", "the surviving machine finishes the shared image", 120_000);
		x.eq([...new Set(x.s.asked.filter(path => path.startsWith(prefix)))], [missing], "the survivor fetched only the missing piece");
		x.s.down = true;
		await x.b.ctx.setOffline(true);
		await reader.p.reload();
		await reader.mayStartAnew("this session makes no save by itself");
		x.eq(await reader.must("cat /home/user/shared-check"), "survivor", "the surviving machine's disk after an offline restart");
	} },

	/** The user leaves before the piece comes. Then the site has a newer release, and the machine still gets the rest of its own. */
	newer: { async run(x) {
		const now = process.env.OUT!, next = otherKernel(`${x.dir}-next`), show = new Switch(x, now), old = readSite(now);
		await show.to(now);
		const t = await broken(x);
		await t.p.close();
		await show.to(next);
		const { readFileSync, existsSync } = await import("node:fs");
		// The host keeps the content of the older release (deploy/).
		x.s.options.first = (_, res, path) => {
			if (!path.startsWith("/c/") || show.has(path.slice(1)) || !existsSync(`${now}${path}`)) return false;
			return !!res.writeHead(200, { "content-type": path.endsWith(".js") ? "text/javascript" : path.endsWith(".wasm") ? "application/wasm" : "application/octet-stream", "cross-origin-resource-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }).end(readFileSync(`${now}${path}`));
		};
		await complete(x, "a program of Linux waited for the missing piece, and such a Linux cannot be saved");
		x.ok(old.site.release !== readSite(next).site.release, "the site has another release");
		show.end();
		rmSync(next, { recursive: true });
	} },

	/** A fault of the site for one piece of the image and for the kernel: the spare place has them, and the user sees nothing. */
	spare: { async run(x) {
		const { system } = readSite(x.s.dir), bad = [piece(x, -1), `/c/${system.kernel}/unkernel.wasm`];
		x.s.refuse = (path) => bad.includes(path);
		const { readFileSync } = await import("node:fs");
		let spare = 0;
		x.s.options.first = (_, res, path) => {
			if (path === "/config.json") return !!res.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" }).end('{"spare":["r/"]}');
			if (!path.startsWith("/r/")) return false;
			spare++;
			return !!res.writeHead(200, { "content-type": path.endsWith(".wasm") ? "application/wasm" : "application/octet-stream", "cross-origin-resource-policy": "same-origin" }).end(readFileSync(`${x.s.dir}/${path.slice(3)}`));
		};
		const t = await x.first(), t0 = Date.now();
		await t.waitRunning();
		x.note(`the prompt after ${Date.now() - t0} ms, with a kernel from the spare place`);
		await wait(async () => await offline(t) === "ready", "all is here", 120_000);
		x.ok(spare >= 2, "the spare place was asked");
	} },

	/** The guest itself needs the bad piece: it waits, all others load, the page says it, and "Try again" goes on. */
	needed: { async run(x) {
		const bad = piece(x, -1), last = readSite(x.s.dir).release.parts[readSite(x.s.dir).system.image]!.files.length - 1;
		x.s.refuse = (path) => path === bad;
		const t = await x.first();
		await t.waitView("machine");
		await wait(async () => (([have, all]) => have! < all! && have! >= all! - 4)(await chunks(t)), "all others load", 120_000);
		await wait(() => missingLine(t), "the state line says what is missing");
		// Each golden machine has read others at its start, so a program reads this one now, from the disk of the image itself.
		const read = t.sh(`dd if=/dev/wda bs=1M skip=${last} count=1 iflag=direct of=/dev/null`);
		await wait(async () => (await t.p.textContent("#notice") ?? "").includes(words.silent), "the sentence", 40_000);
		await sleep(15_000);
		x.eq(await t.view(), "machine", "it still waits");
		const silence = () => t.p.evaluate<number, never>("bunix.session.machine.ask('stats').then(s => s.image.stuckMs)");
		x.ok(await silence() >= 20_000, "the guest is still waiting for the refused piece");
		// Keep the piece unavailable through the click. Automatic recovery would remove the button.
		await t.p.click("#notice-buttons button");
		await wait(async () => await silence() < 5000, "the retry reaches the waiting image", 5000);
		x.s.refuse = () => false;
		x.eq((await read).exitCode, 0, "the program that waited goes on");
		await wait(async () => await offline(t) === "ready", "all is here", 90_000);
		x.eq(await t.p.evaluate("document.getElementById('notice').hidden"), true, "the sentence goes");
	} },

	/** An online restart repairs a damaged kept kernel before the next offline start. */
	recovered: { async run(x) {
		const { system } = readSite(x.s.dir), key = `/c/${system.kernel}/unkernel.wasm`;
		let t = await x.first();
		await t.waitRunning();
		await t.must("echo kept >/home/user/recovered; sync");
		await wait(async () => await offline(t) === "ready", "the complete first copy", 180_000);
		await t.p.evaluate(async (key) => {
			const cache = await caches.open("bunix-parts");
			await cache.put(new URL(key, location.href), new Response(new Uint8Array(0), { headers: { "content-type": "application/wasm" } }));
		}, key);
		const reopen = async (disconnected: boolean) => {
			await t.parked();
			await x.b.close();
			await x.browser();
			const p = await x.b.ctx.newPage(), cdp = await x.b.ctx.newCDPSession(p);
			await cdp.send("Network.enable");
			await cdp.send("Network.clearBrowserCache");
			await x.b.ctx.setOffline(disconnected);
			x.s.down = disconnected;
			t = await x.tab();
			await t.waitRunning();
			await wait(async () => await offline(t) === "ready", "offline readiness after restart", 60_000);
		};
		await reopen(false);
		await reopen(true);
		x.eq(await t.must("cat /home/user/recovered"), "kept", "the machine runs with the repaired kernel");
	} },

	/** An already-running guest can hide a missing codec until the next cold start. */
	runtime: { async run(x) {
		let t = await x.first();
		await t.waitRunning();
		await t.must("echo restored >/home/user/runtime-check; sync");
		await wait(async () => await offline(t) === "ready", "the first offline copy", 180_000);
		const { system } = readSite(x.s.dir), key = new URL(`c/${system.runtime}/codec.wasm`, x.s.url).href;
		const original = await t.p.evaluate(async (key) => {
			const cache = await caches.open("bunix-parts"), r = await cache.match(key);
			if (!r) throw new Error("the codec was not kept");
			const bytes = Array.from(new Uint8Array(await r.arrayBuffer()));
			await cache.put(key, new Response(new Uint8Array(0), { headers: { "content-type": "application/wasm" } }));
			return bytes;
		}, key);
		const cdp = await t.p.context().newCDPSession(t.p);
		await cdp.send("Network.enable");
		await cdp.send("Network.clearBrowserCache");
		await x.b.ctx.setOffline(true);
		x.s.down = true;
		const check = `(() => {
			const s = bunix.session, kept = bunix.offline.keep(bunix.content, s.release, s.system);
			bunix.offline.stats(s.machine.stats);
			return kept;
		})()`;
		await t.p.evaluate(`void ${check}`);
		await wait(() => t.p.evaluate("bunix.offline.state.waits || bunix.offline.state.ready"), "the fresh runtime check");
		x.eq(await t.p.evaluate("bunix.offline.state.ready"), false, "an empty codec prevents an offline promise");
		await t.p.evaluate(async ({ key, bytes }) => {
			const cache = await caches.open("bunix-parts");
			await cache.put(key, new Response(Uint8Array.from(bytes), { headers: { "content-type": "application/wasm" } }));
		}, { key, bytes: original });
		x.eq(await t.p.evaluate(check), true, "the original bytes pass the offline check");
		x.eq(await t.p.evaluate("bunix.offline.state.ready"), true, "the complete copy is ready");
		await t.p.evaluate("bunix.session.powerOff()");
		await wait(() => t.p.evaluate("bunix.session.state === 'off'"), "a clean shutdown");
		await x.b.close();
		await x.browser();
		await x.b.ctx.addInitScript("globalThis.bunixTest = { session: { cold: true, machine: { fresh: true, noSource: true } } }");
		await x.b.ctx.setOffline(true);
		t = await x.tab();
		x.eq((await t.mayStartAnew("this start wants no saved memory")).how, "booted", "cold start without HTTP or a memory save");
		x.eq(await t.must("cat /home/user/runtime-check"), "restored", "the guest file after a cold offline start");
	} },

	/** A later visit has the kernel in site storage even after the HTTP cache is cleared. */
	kept: { async run(x) {
		const { system } = readSite(x.s.dir), kernel = `/c/${system.kernel}/unkernel.wasm`;
		const part = `({...bunix.newest.parts["${system.kernel}"], digest:"${system.kernel}"})`;
		let t = await x.tab();
		await t.waitView("setup");
		await t.p.evaluate(`bunix.content.keep(${part})`);
		await x.b.close();
		await x.browser();
		t = await x.tab();
		await t.waitView("setup");
		const cdp = await t.p.context().newCDPSession(t.p);
		await cdp.send("Network.enable");
		await cdp.send("Network.clearBrowserCache");
		let asked = 0;
		const first = x.s.options.first;
		x.s.options.first = (req, res, path) => {
			if (path !== kernel) return first?.(req, res, path) ?? false;
			asked++;
			return true;
		};
		const start = performance.now();
		const compiled = await Promise.race([t.p.evaluate(`bunix.content.wasm(${part}).then(m => m instanceof WebAssembly.Module)`), sleep(2000).then(() => false)]);
		x.eq(compiled, true, "the kept kernel compiles within two seconds");
		x.eq(asked, 0, "the returning visit needs no kernel from the site");
		x.note(`kept kernel ready in ${Math.round(performance.now() - start)} ms with an empty HTTP cache`);
	} },

	/** The site takes the request and sends nothing: after 20 s there is a sentence with a button, and it goes when the bytes come. */
	silent: { async run(x) {
		const { system } = readSite(x.s.dir), kernel = `/c/${system.kernel}/unkernel.wasm`;
		let silent = true;
		x.s.options.first = (_, _res, path) => path === kernel && silent;
		const t = await x.first(), t0 = Date.now(), hidden = () => t.p.evaluate("document.getElementById('step-silent').hidden") as Promise<boolean>;
		await sleep(15_000);
		x.eq(await hidden(), true, "no sentence before 20 s");
		await wait(async () => !(await hidden()), "the sentence", 15_000);
		x.eq(await t.p.textContent("#step-silent-text"), words.silent, "the silence notice");
		x.eq(await t.p.textContent("#step-silent button"), words.tryAgain, "the retry button");
		x.note(`the sentence after ${Date.now() - t0} ms`);
		// The current request stays silent. Only a new request can finish.
		const before = x.s.asked.filter((path) => path === kernel).length;
		silent = false;
		await t.p.click("#step-silent button");
		await wait(async () => x.s.asked.filter((path) => path === kernel).length > before, "Try again sends a new kernel request", 3000);
		await t.waitRunning();
	} },

	/** The browser dies in the middle of the load, and the next visit has no internet. It never says that all is here, and nothing is wrong later. */
	killed: { async run(x) {
		const image = `/c/${readSite(x.s.dir).system.image}/`, { readFileSync } = await import("node:fs"), head = { "content-type": "application/octet-stream", "cross-origin-resource-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
		let want = "";
		for (const part of [0.3, 0.6, 0.95]) {
			x.s.options.first = (_, res, path) => path.startsWith(image) && !!setTimeout(() => res.writeHead(200, head).end(readFileSync(`${x.s.dir}${path}`)), 250);
			let t = await x.first();
			await t.waitRunning();
			await t.must("echo mine >/home/user/m; sync");
			await wait(async () => (([have, all]) => have! >= all! * part)(await chunks(t)), `${part} of the image`, 120_000);
			const there = await chunks(t);
			x.b.kill("browser");
			await x.b.gone();
			await x.b.close();
			x.s.down = true;
			await x.browser();
			await x.b.ctx.setOffline(true);
			t = await x.tab();
			const how = await Promise.race([t.mayStartAnew("the browser died before the first save", 30_000).then((r) => r.how, () => "waits"), wait(async () => await t.view().catch(() => "") === "problem", "", 30_000).then(() => "a problem", () => "waits")]);
			// A program can be missing: then its answer comes later, but never a wrong one.
			const file = how === "resumed" || how === "booted" ? await Promise.race([t.must("cat /home/user/m").catch(() => "no answer"), sleep(20_000).then(() => "no answer")]) : "no answer";
			x.ok(["mine", "no answer"].includes(file), `the file without internet: ${file}`);
			await sleep(4000);
			// The last pieces can come while the browser dies. Then the promise is true.
			const [kept, whole] = await chunks(t) as [number, number], says = await offline(t);
			x.ok(says !== "ready" || kept === whole, `no promise while pieces are missing: ${kept} of ${whole}`);
			if (part < 0.9) x.ok(kept < whole, "this round has missing pieces");
			x.s.down = false;
			x.s.options.first = undefined;
			await x.b.ctx.setOffline(false);
			await t.p.close();
			t = await x.tab();
			await t.mayStartAnew("the start before it lacked pieces and could not save");
			await wait(async () => await offline(t) === "ready", "the rest arrives", 90_000);
			const sum = await t.must(ALL_FILES, "root");
			want ||= await pure(x, sum);
			x.eq([sum, await t.must("cat /home/user/m")], [want, "mine"], `all files of the system after a kill at ${part}`);
			x.note(`killed at ${there.join(" of ")}, without internet: ${kept} pieces, ${says}, ${how}, the file: ${file}`);
			await x.b.close();
			rmSync(x.dir, { recursive: true, force: true });
			await x.browser();
			x.s.forget();
		}
	} },

	/** Wrong bytes in the kept image: Linux never gets them. The page gets the pieces again, and without the site it waits for them. */
	damaged: { async run(x) {
		let t = await x.first();
		await t.waitRunning();
		await t.must("echo mine >/home/user/m; sync");
		await wait(async () => await offline(t) === "ready", "all of the image", 90_000);
		const want = await t.must(ALL_FILES, "root");
		for (const site of [true, false]) {
			await t.p.evaluate("bunix.session.sleep()");
			await t.p.close();
			const hit = await x.tools.run<[string, number][]>(x.b, x.s, "damage-image");
			x.ok(hit.length === 1 && hit[0]![1] > 1e8, `one image is damaged: ${JSON.stringify(hit)}`);
			x.s.down = !site;
			await x.b.ctx.setOffline(!site);
			t = await x.tab();
			// Without the site a start can need one of the damaged pieces: then it waits, and it goes on when the site is back.
			const up = t.waitRunning();
			let sum: string | null = null;
			const reads = up.then(() => t.must(ALL_FILES, "root")).then((v) => (sum = v));
			reads.catch(() => {});
			if (!site) {
				await sleep(25_000);
				x.ok(sum === null || sum === want, "no wrong bytes without the site");
				x.note(`without the site: ${await state(t)}, ${sum === null ? "the reads wait" : "the memory had all files"}`);
				x.s.down = false;
				await x.b.ctx.setOffline(false);
				await t.p.evaluate("bunix.retry()");
			}
			await up;
			x.eq(await t.must("cat /home/user/m"), "mine", "the machine goes on");
			await reads;
			x.eq(sum, want, `all files of the system, ${site ? "with" : "without"} the site at first`);
			x.eq(await t.must("dmesg | grep -ciE 'erofs.*(corrupt|error)|i/o error' || true"), "0", "errors in the kernel's log");
		}
	} },

	/** Two machines in two tabs use one kept image. The one that loads it goes away, the drive gets full, and both have the right files. */
	two: { async run(x) {
		const image = `/c/${readSite(x.s.dir).system.image}/`, { readFileSync } = await import("node:fs"), head = { "content-type": "application/octet-stream", "cross-origin-resource-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
		x.s.options.first = (_, res, path) => path.startsWith(image) && !!setTimeout(() => res.writeHead(200, head).end(readFileSync(`${x.s.dir}${path}`)), 250);
		const a = await x.tab(), b = await x.tab();
		for (const t of [a, b]) await t.waitView("setup");
		await a.p.evaluate("void bunix.first()");
		await a.waitRunning();
		await b.p.evaluate("void bunix.first()");
		await b.waitRunning();
		x.ok(await a.p.evaluate("bunix.record.id") !== await b.p.evaluate("bunix.record.id"), "two machines");
		await a.must("echo a >/home/user/m; sync");
		await b.must("echo b >/home/user/m; sync");
		// The drive has no room for the rest.
		const cdp = await x.b.ctx.newCDPSession(b.p), origin = new URL(x.s.url).origin, used = await b.p.evaluate("navigator.storage.estimate().then((e) => e.usage)") as number;
		await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: used + 5e6 });
		await sleep(5000);
		x.eq([await a.must("cat /home/user/m"), await b.must("cat /home/user/m")], ["a", "b"], "both machines answer on a full drive");
		x.eq([await offline(a), await offline(b)], ["not-yet", "not-yet"], "no promise on a full drive");
		await cdp.send("Storage.overrideQuotaForOrigin", { origin });
		x.s.options.first = undefined;
		// The tab that loads the image goes away.
		await a.p.close();
		await wait(async () => await offline(b) === "ready", "the other tab loads the rest", 120_000);
		const sum = await b.must(ALL_FILES, "root"), id = await b.p.evaluate("bunix.record.id");
		const other = await b.p.evaluate("bunix.machines.list().then((l) => l.map((r) => r.id))") as string[], c = await x.tab();
		await c.p.goto(`${x.s.url}?m=${other.find((i) => i !== id)}`);
		await c.mayStartAnew("the drive was full until its tab went, so nothing could be saved");
		x.eq([await c.must("cat /home/user/m"), await c.must(ALL_FILES, "root")], ["a", sum], "the first machine again, and all its files");
		x.eq(sum, await pure(x, sum), "the files of a machine without a fault");
	} },
});
