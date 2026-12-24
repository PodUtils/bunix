// SPDX-License-Identifier: 0BSD
// Compare session automation, or the cost of one explicit memory operation.
// Run with OUT, TEST_WORK, NODE_PATH_DIR and CHROME as for app/test/again.ts.
import assert from "node:assert/strict";
import { BUCKET } from "../../app/src/content.ts";
import { ramPath } from "../../app/src/machines.ts";
import { Chrome, profile, PROMPT, sleep, Tab, TestSite } from "../../app/test/site.ts";
import { FILES } from "../src/snapfile.ts";
import { drop } from "../test/leftovers.ts";

async function browserMiB(browser: Chrome): Promise<number> {
	const samples: number[] = [];
	for (let i = 0; i < 5; i++) {
		samples.push(browser.processes().reduce((n, p) => n + p.own, 0));
		await sleep(200);
	}
	return samples.sort((a, b) => a - b)[2]!;
}

async function snapshotFiles(tab: Tab, path: string): Promise<Record<string, number>> {
	return tab.p.evaluate(async ({ bucket, path, names }) => {
		const api = (navigator as unknown as {
			storageBuckets?: { keys(): Promise<string[]>; open(name: string): Promise<{ getDirectory(): Promise<FileSystemDirectoryHandle> }> };
		}).storageBuckets;
		const sizes: Record<string, number> = {};
		if (api && !(await api.keys()).includes(bucket)) return sizes;
		let dir = await (api ? await api.open(bucket) : navigator.storage).getDirectory();
		try {
			for (const part of path.split("/")) dir = await dir.getDirectoryHandle(part);
		} catch (e) {
			if ((e as Error).name === "NotFoundError") return sizes;
			throw e;
		}
		for (const name of names) {
			try {
				const file = await dir.getFileHandle(name);
				sizes[name] = (await file.getFile()).size;
			} catch (e) {
				if ((e as Error).name !== "NotFoundError") throw e;
			}
		}
		return sizes;
	}, { bucket: BUCKET, path, names: FILES });
}

const mode = process.argv[2] ?? "automatic";
if (process.argv.length > 3 || !["automatic", "keep", "park", "renew", "sleep"].includes(mode)) {
	throw new Error("Use automatic, keep, park, renew or sleep.");
}
const site = await new TestSite().start();
try {
	for (const [round, enabled] of [false, true, true, false].entries()) {
		const dir = profile(`${mode}-${round}`), browser = await Chrome.launch(dir);
		try {
			site.forget();
			const blankMiB = await browserMiB(browser), auto = mode === "automatic" && enabled;
			const tab = await Tab.open(browser, site, `globalThis.bunixTest = { session: { auto: ${auto} } };`);
			await tab.waitView("setup");
			const start = performance.now();
			await tab.p.evaluate("void bunix.first()");
			assert.equal((await tab.waitRunning()).how, "source");
			await tab.waitText(PROMPT);
			await tab.type("X=automation; echo observed-$X");
			await tab.waitText(/\nobserved-automation\n/);
			const firstAnswerMs = Math.round(performance.now() - start);
			const path = ramPath(await tab.p.evaluate<Parameters<typeof ramPath>[0], void>("bunix.record.id"));
			await tab.waitFor("bunix.record.visits.started > 0 && bunix.session.machine.stats?.offline", 120_000);
			if (mode !== "automatic") {
				await tab.must("echo kept >/home/user/memory-cost-file; sync");
				if (mode === "renew") {
					// Both profiles touch and free the same number of guest pages.
					await tab.must("f=$(mktemp /dev/shm/renew.XXXXXX) && head -c 67108864 /dev/urandom >\"$f\" && test \"$(wc -c <\"$f\")\" -eq 67108864 && rm -- \"$f\"");
				}
			}
			await sleep(12_000);
			const beforeMiB = await browserMiB(browser), beforeBytes = site.bytes;
			let operationMs: number | null = null, writtenBytes: number | null = null;
			if (mode !== "automatic" && enabled) {
				const at = performance.now();
				if (mode === "sleep") await tab.p.evaluate("bunix.session.sleep()");
				else writtenBytes = await tab.p.evaluate<number, void>(`bunix.session.keep(${JSON.stringify(mode)})`);
				operationMs = Math.round(performance.now() - at);
			}
			const state = await tab.p.evaluate<string, void>("bunix.session.machine.state");
			const saves = await tab.p.evaluate<string[], void>('bunix.log.filter(line => line.includes("saved ("))');
			const compactions = await tab.p.evaluate<number, void>("bunix.session.machine.compactions");
			const afterMiB = await browserMiB(browser), servedBytes = site.bytes, runtimeBytes = site.sentOf(site.main.runtime);
			const responsePaths = site.sent.size;
			assert.equal(state, enabled && mode === "sleep" ? "suspended" : enabled && (mode === "park" || auto) ? "parked" : "running");
			assert.equal(compactions, enabled && mode === "renew" ? 1 : 0);
			if (mode === "automatic") assert.equal(saves.length > 0, auto);
			else {
				if (enabled && mode === "sleep") await tab.p.evaluate("bunix.session.wake()");
				await tab.type('echo retained-"$X"');
				await tab.waitText(/\nretained-automation\n/);
				assert.equal(await tab.must("cat /home/user/memory-cost-file"), "kept");
			}
			// End the session before inspecting the files. A close-time save would change the measurement.
			await tab.p.evaluate("bunix.session.end()");
			const files = await snapshotFiles(tab, path), fileBytes = Object.values(files).reduce((n, bytes) => n + bytes, 0);
			console.log(JSON.stringify({ mode, round: round + 1, enabled, auto, build: site.site.build, firstAnswerMs, state, saves, compactions,
				servedBytes, runtimeBytes, responsePaths, operationMs, writtenBytes, operationNetworkBytes: servedBytes - beforeBytes,
				aboveBlankMiB: afterMiB - blankMiB, operationMiB: afterMiB - beforeMiB, files, fileBytes }));
			assert.equal(fileBytes > 0, enabled);
		} finally {
			await browser.close();
			drop(dir);
		}
	}
} finally { await site.stop(); }
