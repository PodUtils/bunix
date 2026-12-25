// SPDX-License-Identifier: 0BSD
// Linux with e2fsck and debugfs. Use the same guest inputs and CPU quota for both sites.
// node app/test/review/drive-run.mjs MODE MB_PER_SECOND DELAYS_MS [REPEATS]
// kill cuts the browser. close activates the page and accepts Leave at once.
// untouched closes without activation. close-kill cuts during a close started
// at 200 ms. measure times a close save. park waits for the first completed park.
// freezing closes DELAY ms into the first automatic freeze. full closes after that save failed for lack of space.
// job-close observes a live counter.
// Every return starts from its own checkpoint. Export the disk before booting.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { observeDrive, serveDriveObserver } from "./drive-observer.mjs";
import { Bench } from "../case.ts";
import { PROMPT, sleep, Tab } from "../site.ts";
import { check, readFile } from "../fsck.ts";

const [mode, speed, times, repeats = "1"] = process.argv.slice(2);
assert.ok(["kill", "close-kill", "job-close", "close", "untouched", "freezing", "full", "measure", "park", "freezing-save"].includes(mode));
const rate = Number(speed);
assert.ok(Number.isFinite(rate) && rate > 0, "write rate in decimal MB/s");
assert.ok(Number.isSafeInteger(Number(repeats)) && Number(repeats) > 0, "positive trial count");
assert.ok(times?.split(",").every(t => /^\d+$/.test(t)), "delays in milliseconds");
const label = process.env.LABEL ?? `drive-${mode}-${rate}-${process.pid}`;
const dir = process.env.RESULTS ?? process.env.TEST_WORK;
assert.match(label, /^[A-Za-z0-9_-]+$/);
assert.ok(label && dir);
const x = new Bench(label, { first: serveDriveObserver(rate, ["measure", "park", "close-kill", "kill", "freezing", "freezing-save", "full"].includes(mode), mode === "full") });
const bytes = Buffer.alloc(65536);
for (let i = 0; i < bytes.length; i++) bytes[i] = i & 255;
const expected = createHash("sha256").update(bytes).digest("hex");
await x.s.start();
try {
	await x.browser();
	x.b.thinks = 0;
	let t = await x.first(observeDrive(false));
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.must(`python3 -c 'open("/home/user/review-data","wb").write(bytes(range(256))*256)'; sync`);
	if (mode === "job-close") {
		await t.must("systemd-run -q --unit=review-count /bin/sh -c 'n=0; while :; do n=$((n+1)); echo $n >/run/review-count; echo review-count $n >/dev/hvc0; echo $n >>/home/user/review-count-log; sync -f /home/user/review-count-log; sleep .12; done'");
		await t.waitFor("reviewCounts.length >= 3");
	}
	await x.b.ctx.newPage();
	for (let round = 1; round <= Number(repeats); round++) for (const target of times.split(",").map(Number)) {
		const id = `${round}_${target}`;
		await t.type(`REVIEW=${id}; printf %s "$REVIEW" > /home/user/review-turn; sync; echo ready-$REVIEW`);
		await t.waitText(new RegExp(`\\nready-${id}\\n`));
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.close();
		// Playwright evaluate() grants a user gesture. The measured document
		// reports to the console on its own and receives no evaluation.
		const page = await x.b.ctx.newPage();
		const opened = Promise.withResolvers(), sampled = Promise.withResolvers(), parked = Promise.withResolvers(), closed = Promise.withResolvers();
		page.on("console", message => {
			const text = message.text();
			if (text.startsWith("review-freeze ")) {
				const f = JSON.parse(text.slice(14));
				if (f.park && !f.error) parked.resolve(f);
			}
			if (text.startsWith("review-close ")) closed.resolve(JSON.parse(text.slice(13)));
			if (text.startsWith("review-boot ")) opened.resolve(JSON.parse(text.slice(12)));
			if (text.startsWith("review-sample ")) sampled.resolve(JSON.parse(text.slice(14)));
		});
		await page.addInitScript(observeDrive(true, mode === "close-kill" ? 200 : target, mode === "full" ? "failed" : ["freezing", "freezing-save"].includes(mode)));
		if (mode === "freezing-save") await page.addInitScript("globalThis.reviewCloses = true");
		await page.goto(x.s.url, {waitUntil:"commit"});
		t = new Tab(page, x.s);
		if (["close", "close-kill", "measure"].includes(mode)) {
			await page.locator("body").waitFor({state:"attached"});
			await page.keyboard.press("Shift");
		}
		const timer = setTimeout(() => { opened.reject(Error("no boot report")); sampled.resolve(null); }, 120000);
		let boot, info, ids;
		try {
			boot = await opened.promise;
			assert.equal(boot.how, "resumed");
			ids = ["kill","close-kill","park"].includes(mode) ? x.b.processes().map(p => p.pid) : [];
			info = await sampled.promise;
			assert.ok(info, "the document sent its timed sample");
		} finally { clearTimeout(timer); }
		assert.equal(info.active, ["close", "close-kill", "measure"].includes(mode));
		if (mode === "freezing" || mode === "full") assert.equal(info.freezes.length, 1, "observed the first automatic save");
		if (mode === "full") {
			assert.ok(info.io[12] > 0, "a real snapshot payload write reached the quota");
			assert.equal(info.freezes[0].error, "disk-full");
			assert.equal(info.state, "running", "the failed save has already ended");
		}
		assert.equal(info.io[3], 1, "write delay installed in the returned worker");
		const base = {label, build:x.s.site.build, mode, rate, target, round, startMs:boot.ms, ...info};
		console.log("BEGIN", JSON.stringify(base));
		const before = x.b.asked;
		x.b.console.length = 0;
		let cutAge = Math.round(Date.now() - boot.at), closeAge = null, closedBeforeCut = false;
		const ended = x.b;
		if (mode === "freezing-save") {
			console.log("CLOSE", JSON.stringify({...base, ...await closed.promise}));
			await t.p.evaluate("drive[0]=0; bunix.session.machine.goOn()");
			continue;
		}
		if (mode === "measure") {
			const result = await t.p.evaluate(`(() => {
				const m=bunix.session.machine, started=performance.now(), confirmed=m.saveNow(4500);
				return {confirmed,written:m.written,elapsed:Math.round(performance.now()-started),io:Array.from(drive)};
			})()`);
			console.log("SAVE", JSON.stringify({...base, ...result}));
			await t.p.evaluate("drive[0]=0; bunix.session.machine.goOn()");
			continue;
		}
		if (mode === "close-kill") {
			closeAge = cutAge;
			x.b.thinks = 15000;
			void t.p.close({runBeforeUnload:true}).catch(() => {});
			await sleep(Math.max(0, boot.at + target - Date.now()));
			closedBeforeCut = !x.b.ctx.pages().includes(t.p);
			cutAge = Math.round(Date.now() - boot.at);
		}
		if (mode === "park") {
			let timer;
			try {
				const f = await Promise.race([parked.promise, new Promise((_, reject) => {
					timer=setTimeout(() => reject(Error("no completed first park in 30 seconds")),30000);
				})]);
				console.log("PARK", JSON.stringify({...base, ...f}));
			} finally { clearTimeout(timer); }
			cutAge = Math.round(Date.now() - boot.at);
		}
		if (["kill","close-kill","park"].includes(mode)) {
			assert.ok(ids.length);
			for (const id of ids) try { process.kill(id, "SIGKILL"); } catch(e) { if(e.code !== "ESRCH") throw e; }
			await x.b.gone();
			await x.b.close();
			await x.browser();
		} else {
			await t.p.close({runBeforeUnload:true});
			for (const until = Date.now()+20000; x.b.ctx.pages().includes(t.p);) {
				if (Date.now()>until) throw new Error("page still open");
				await sleep(15);
			}
		}
		const asked = ended.asked-before;
		const ends = ended.console.filter(l => l.includes("review-end"));
		// Export before Linux can replay the journal or change the evidence.
		x.tools.parts = [];
		const disk = await x.tools.run(x.b, x.s, "disk");
		assert.ok(disk);
		console.log("DISK", JSON.stringify(disk));
		const pack = Buffer.concat(x.tools.parts);
		x.tools.parts = [];
		t = await x.tab(observeDrive(false));
		const back = await t.mayStartAnew("the runner counts the losses");
		let next = null, ram = null;
		if (mode === "job-close" && back.how === "resumed") {
			await t.waitFor("reviewCounts.length > 0", 15000);
			next = await t.p.evaluate("reviewCounts[0]");
			ram = Number(await t.must("cat /run/review-count"));
		}
		const hash = (await t.must("sha256sum /home/user/review-data")).split(" ")[0];
		const shell = await (async () => {
			await t.type(`echo round-${id}-value-\${REVIEW:-empty}`);
			const value = new RegExp(`\\nround-${id}-value-(\\d+_\\d+|empty)\\n`);
			return value.exec(await t.waitText(value))[1];
		})();
		const turn = await t.must("cat /home/user/review-turn");
		const row = {...base, next, ram, turn, cutAge, closeAge, closedBeforeCut, asked, ends, back:back.how, why:back.why?.code, file:hash===expected, shell, expectedShell:id};
		console.log("RETURN", JSON.stringify(row));
		if (back.how !== "resumed" || hash !== expected || shell !== id || turn !== id) {
			const name = `${dir}/${label}-${id}`;
			// The offline check needs Linux. Elsewhere only the running guest compares its files.
			if (process.platform !== "linux") console.log("COLD", JSON.stringify({file: hash === expected, turn: turn === id}));
			else {
			writeFileSync(`${name}.pack`, pack);
			const checked = await check(pack, `${name}.img`);
			const offline = createHash("sha256").update(readFile(checked.image, "/home/user/review-data")).digest("hex");
			assert.equal(offline, expected);
			assert.equal(readFile(checked.image, "/home/user/review-turn").toString(), id);
			console.log("FSCK", JSON.stringify({...checked, sha256:offline, turn:id}));
			rmSync(checked.image);
			rmSync(`${name}.pack`);
			}
		}
		assert.equal(hash, expected);
		assert.equal(turn, id);
	}
} finally {
	await x.b?.close();
	await x.s.stop();
	rmSync(x.dir, {recursive:true, force:true, maxRetries:10, retryDelay:300});
}
