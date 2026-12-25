// SPDX-License-Identifier: 0BSD
// node mem/test/return-close.ts close|reload|kill PHASE [ROUNDS] [--confirmed-write|--auto-off|--changed-disk|--flushed-byte|--retained-copy|--activated-close]
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Chrome, profile, Tab, TestSite, visit } from "../../app/test/site.ts";
import { OLDER } from "../src/protocol.ts";
import { workerSite } from "./review/checkpoint-site.ts";

const [way, phase, count = "1"] = process.argv.slice(2), rounds = Number(count);
const activatedClose = process.argv[5] === "--activated-close";
if (activatedClose && (phase !== "pending" || !["kill", "close"].includes(way!))) throw new Error("use kill pending or close pending for an activated close");
const retainedCopy = process.argv[5] === "--retained-copy";
if (retainedCopy && (phase !== "sealed" || way !== "reload")) throw new Error("use reload sealed for the retained copy");
const confirmed = retainedCopy || process.argv[5] === "--confirmed-write";
const autoOff = phase === "flushed" && process.argv[5] === "--auto-off";
const atSeal = phase === "sealed" || phase === "published";
const flushedByte = atSeal && process.argv[5] === "--flushed-byte";
const changedDisk = flushedByte || atSeal && process.argv[5] === "--changed-disk";
if (process.argv.length > (confirmed || autoOff || changedDisk || activatedClose ? 6 : 5)) throw new Error("unknown return-close option");
if (!["close", "reload", "kill"].includes(way!) ||
	confirmed && (phase === "pending" || phase === "flushed") ||
	!["pending", "flushed", "sealed", "body-write", "body-flush", "head-write", "head-flush", "published"].includes(phase!) ||
	!Number.isSafeInteger(rounds) || rounds < 1) throw new Error("use close, reload or kill, a save phase and a positive round count");

// Read the layout before sleep. No test command may wake the restored guest.
async function inodeTables(tab: Tab) {
	const block = Number(await tab.must("LC_ALL=C dumpe2fs -h /dev/wdb 2>/dev/null | awk '/^Block size:/ {print $3}'", "root"));
	const list = await tab.must("LC_ALL=C dumpe2fs -g /dev/wdb 2>/dev/null | awk -F: 'NF==7 && $7+0>0 {print $1,$7}'", "root");
	assert.ok(Number.isSafeInteger(block) && block > 0 && list, "the ext4 layout is missing");
	const groups = new Map<number, number>();
	for (const line of list.split("\n")) {
		const [group, start] = line.split(" ").map(Number);
		assert.ok(Number.isSafeInteger(group) && Number.isSafeInteger(start));
		groups.set(start! * block, group!);
	}
	return groups;
}

const worker = "/tools/pair-worker.js";
const options = workerSite("pair-worker.ts", worker);
let gate: ReturnType<typeof Promise.withResolvers<string>> | undefined;
let release: (() => void) | undefined;
let sentAtClose = false;
let check: { disk: number; at: number; oldGen: number; newGen: number } | undefined;
let reopened: { mapsDiffer: boolean; liveMatchesSealed: boolean } | undefined;
// Edge can restore the tab before Playwright can install a document script.
// Serve the byte probe with the test page so it runs before the first disk open.
const reopenProbe = `globalThis.bunixTest ??= {}; bunixTest.machine = { ...bunixTest.machine, vmWorker: "${worker}?reopen" };`;
const probeOnRestart = way === "kill" && flushedByte;
const site: TestSite = await new TestSite({ first(req, res, path) {
	if (probeOnRestart && path === "/pair-return.html") {
		const html = readFileSync(site.dir + "/index.html", "utf8");
		res.writeHead(200, {
			"content-type": "text/html; charset=utf-8", "cache-control": "no-store",
			"cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp",
		}).end(html.replace("<head>", '<head><script src="/tools/pair-probe.js"></script>'));
		return true;
	}
	if (probeOnRestart && path === "/tools/pair-probe.js") {
		res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" }).end(check ? reopenProbe : "");
		return true;
	}
	if (path === "/tools/close-sent" && activatedClose && way === "close") {
		if (release && req.method === "POST") {
			sentAtClose = true;
			release();
			release = undefined;
		}
		res.writeHead(204).end();
		return true;
	}
	if (path === "/tools/flushed-byte") {
		if (req.method === "GET") res.writeHead(200, { "cache-control": "no-store" }).end(JSON.stringify(check ?? null));
		else if (req.method === "POST" && check) {
			reopened = { mapsDiffer: req.headers["x-maps-differ"] === "true", liveMatchesSealed: req.headers["x-live-matches"] === "true" };
			res.writeHead(204).end();
		} else res.writeHead(409).end();
		return true;
	}
	if (path !== "/tools/pair-stop/" + phase) return options.first!(req, res, path);
	if (!gate) { res.writeHead(409).end(); return true; }
	release = () => res.writeHead(200, { "cache-control": "no-store" }).end();
	gate.resolve(String(req.headers["x-pair-generations"]));
	return true;
} }).start();
// The service worker verifies the original index. Keep the diagnostic document separate.
const address = { url: probeOnRestart ? new URL("pair-return.html", site.url).href : site.url };
const dir = profile("pair-" + randomUUID());
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	const keeper = await browser.ctx.newPage();
	await keeper.goto("data:text/plain,Test%20in%20progress");
	const cdp = await browser.ctx.newCDPSession(keeper);
	await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(site.url).origin, quotaSize: 1_500_000_000 });
	let tab = await Tab.open(browser, site);
	await tab.waitView("setup");
	await tab.p.evaluate("void bunix.first()");
	await tab.waitRunning();
	for (let i = 0; i < rounds; i++) {
		check = undefined;
		const tables = process.env.PAIR_EXT4 === "1" ? await inodeTables(tab) : null;
		const oldMarker = randomUUID();
		let marker = oldMarker;
		await tab.must(`echo ${marker} > /home/user/pair-file && echo ${marker} > /dev/shm/pair-ram && sync`);
		await tab.p.evaluate("bunix.session.sleep()");
		await tab.p.close();
		gate = Promise.withResolvers<string>();
		// Only the first document in this tab uses the worker with the stop.
		const query = new URLSearchParams({ phase: phase! });
		if (tables || process.env.PAIR_TRACE === "1") query.set("writes", "");
		if (changedDisk || process.env.PAIR_BLOCKS === "1") query.set("blocks", "");
		if (activatedClose) query.set("activated-close", "");
		if (flushedByte) query.set("durable", "");
		const verify = retainedCopy ? `globalThis.bunixTest ??= {}; bunixTest.machine = { ...bunixTest.machine, vmWorker: "${worker}?retained-copy" };` : flushedByte ? reopenProbe : "";
		const script = `if (!sessionStorage.pairTried) {
			sessionStorage.pairTried = "1";
			globalThis.bunixTest ??= {};
			${confirmed || autoOff || (activatedClose && way === "kill") ? "bunixTest.session = { ...bunixTest.session, auto: false };" : ""}
			bunixTest.machine = { ...bunixTest.machine, vmWorker: "${worker}?${query}" };
		} else { ${verify} }`;
		tab = await Tab.open(browser, address, script);
		if (confirmed) {
			const resumed = await tab.waitRunning();
			assert.equal(resumed.how, "resumed");
			marker = randomUUID();
			await tab.must(`echo ${marker} > /home/user/pair-file && echo ${marker} > /dev/shm/pair-ram && sync`);
			// The first pair predates this acknowledged write. Stop the next publication.
			await tab.p.evaluate("void bunix.session.keep('keep').catch(() => {})");
		}
		const stop = AbortSignal.timeout(45_000);
		const evidence = await Promise.race([gate.promise, new Promise<never>((_, reject) =>
			stop.addEventListener("abort", () => reject(new Error("the guest did not reach " + phase)), { once: true }))]);
		const generations = JSON.parse(evidence);
		if (tables) for (const row of generations.writes.firstRequests) {
			if (row.op === "zero") row.inodeTableGroup = tables.get(row.off) ?? null;
		}
		if (phase === "flushed") {
			assert.ok(generations.after > generations.before);
			assert.ok(generations.writes.flushes.completed > 0);
			// Keep the cut even if the automatic save started first. Check the order after recovery.
			console.log(JSON.stringify({ autoOff, calls: generations.writes.calls, completed: generations.writes.completed }));
		} else if (phase === "pending") {
			assert.equal(generations.how, "resumed");
			assert.equal(generations.pending, true);
			assert.equal(generations.writes.flushes.completed, 0);
			assert.ok(generations.writes.firstRequests.some((r: { held: boolean }) => r.held));
		} else {
			assert.ok(Array.isArray(generations.previous) && generations.previous.length > 0);
			assert.equal(generations.previous.length, generations.sealed.length);
			assert.ok([...generations.previous, ...generations.sealed].every(Number.isSafeInteger));
		}
		// Playwright evaluate grants user activation. Inspect this document without it.
		const observer = await browser.ctx.newCDPSession(tab.p);
		const inspected: { result: { value: { active: boolean; how: string } } } = await observer.send("Runtime.evaluate", {
			expression: "({ active: navigator.userActivation.hasBeenActive, how: bunix.session.how })",
			userGesture: false, returnByValue: true,
		});
		assert.equal(inspected.result.value.how, "resumed");
		if (!confirmed) assert.equal(inspected.result.value.active, false);
		if (confirmed) assert.notDeepEqual(generations.previous, generations.sealed);
		reopened = undefined;
		if (generations.blocks?.guestFlush) {
			const { disk, differentByteAt: at, oldGen, newGen } = generations.blocks;
			check = { disk, at, oldGen, newGen };
		}
		let closeWord: number | undefined;
		sentAtClose = false;
		if (activatedClose) {
			// Let the real close request reach the worker before releasing the held write.
			await tab.p.evaluate((closeTab: boolean) => {
				if (!navigator.userActivation.hasBeenActive) throw Error("missing page activation");
				const send = Worker.prototype.postMessage;
				Worker.prototype.postMessage = function (msg, options?: Transferable[] | StructuredSerializeOptions) {
					Reflect.apply(send, this, [msg, options]);
					if (msg.t === "save-now") {
						Worker.prototype.postMessage = send;
						if (closeTab) navigator.sendBeacon("/tools/close-sent", "");
						else Object.assign(globalThis, { closeWord: msg.done });
					}
				};
			}, way === "close");
		}
		if (activatedClose && way === "kill") {
			await tab.p.evaluate("bunix.session.machine.saveNow(0)");
			release?.();
			release = undefined;
			await tab.waitFor("globalThis.closeWord && [1, 2, 4].includes(Atomics.load(closeWord, 0))", 4500);
			closeWord = await tab.p.evaluate<number, void>("Atomics.load(closeWord, 0)");
		}
		const asked = browser.asked;
		if (way === "reload") await tab.p.reload();
		else if (way === "kill") {
			browser.kill("browser");
			await browser.gone();
			await browser.close();
		} else {
			const closed = tab.p.waitForEvent("close", { timeout: 15_000 });
			await tab.p.close({ runBeforeUnload: true });
			await closed;
		}
		const dialogs: number = browser.asked - asked;
		release?.();
		release = undefined;
		gate = undefined;
		if (way === "kill") {
			browser = await Chrome.launch(dir);
			await (await browser.ctx.newPage()).goto("data:text/plain,Test%20in%20progress");
		}
		if (way === "kill") tab = await visit(browser, address);
		else if (way === "close") tab = await Tab.open(browser, site, verify);
		if (retainedCopy) {
			assert.equal((await tab.waitRunning()).how, "source");
			assert.equal(await tab.must("cat /home/user/pair-file"), oldMarker);
			assert.equal(await tab.must("cat /dev/shm/pair-ram"), oldMarker);
			await tab.must("echo private > /home/user/pair-file && sync");
			console.log("The separate guest recovered the earlier disk and tmpfs.");
			await tab.p.close();
			tab = await Tab.open(browser, site);
		}
		const result = await tab.waitRunning();
		const notice = result.how === "booted" && result.why?.code === "snapshot-old"
			? await tab.p.evaluate<string, void>(`document.querySelector('#notice[data-id="cold"]:not([hidden]) #notice-text')?.innerText ?? ""`)
			: undefined;
		const readMarker = async (path: string) => {
			const r = await tab.sh(`cat ${path}`);
			return r.exitCode === 0 && r.stdout.trim() === marker;
		};
		const file = await readMarker("/home/user/pair-file");
		const ram = await readMarker("/dev/shm/pair-ram");
		console.log(JSON.stringify({ way, phase, confirmed, round: i + 1, closeWord, generations, reopened, how: result.how, why: result.why?.code, notice, file, ram, dialogs }));
		if (activatedClose && way === "close") assert.ok(sentAtClose, "the tab did not send its close request");
		else if (activatedClose) assert.equal(closeWord, OLDER, "the previous pair must still be usable");
		if (notice !== undefined) {
			assert.match(notice, /files on its disk/i);
			assert.match(notice, /programs you had open have stopped/i);
		}
		if (phase === "flushed") {
			assert.equal(generations.writes.calls.freeze, 0, "the freeze started before the cut");
			assert.equal(generations.writes.calls.snapshot, 0, "the snapshot started before the cut");
		}
		if (flushedByte) {
			assert.equal(generations.blocks?.guestFlush, true, "no changed byte traced to a flush acknowledged to Linux");
			assert.deepEqual(reopened, { mapsDiffer: true, liveMatchesSealed: true });
		}
		if (changedDisk) {
			assert.ok(Number.isSafeInteger(generations.blocks?.differentByteAt),
				"the cut did not establish a changed disk byte");
		}
		if (confirmed && result.how === "booted" && phase !== "published") {
			assert.ok(file, "the disk lost a confirmed write");
			assert.equal(result.why?.code, "snapshot-old");
			assert.equal(ram, false);
		} else assert.deepEqual({ file, ram, how: result.how, dialogs }, { file: true, ram: true, how: "resumed", dialogs: activatedClose && way === "close" ? 1 : 0 });
	}
} finally {
	release?.();
	await browser?.close();
	await site.stop();
	rmSync(dir, { force: true, recursive: true });
}
