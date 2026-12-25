// SPDX-License-Identifier: 0BSD
// Run the layer loader and setup retry policy with a virtual clock. The disk worker reports the bytes it receives.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { PartsFile } from "../src/parts.ts";
import { LayerFault, loadParts } from "../src/setup/load.ts";
import { patiently } from "../src/setup/patient.ts";

for (const seconds of [10, 900]) test(`resume an optional layer after Retry-After: ${seconds}`, async t => {
	const start = Date.UTC(2026, 0, 1), digest = "ab".repeat(32), origin = `https://pause-${seconds}.test/`;
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start });
	const answer = Promise.withResolvers(), part = { role: "layer", bytes: 1, piece: 2 ** 20, of: ["tools"] };
	let asked = 0, done = false, requests = 0, withheld = 0;
	const server = async () => {
		requests++;
		if (Date.now() >= start + seconds * 1000) return new Response("x");
		withheld++;
		return new Response(null, { status: 429, headers: { "retry-after": String(seconds) } });
	};
	function makeWorker() {
		const stop = new AbortController();
		return {
			terminate() { stop.abort(); },
			async postMessage({ look }) {
				this.onmessage({ data: { t: "bytes", done: 0 } });
				if (!look) {
					const file = new PartsFile({ ...part, digest }, [origin], server);
					try {
						assert.equal(await new Response(await file.pieces(0, 1, { signal: stop.signal })).text(), "x");
					} catch (e) {
						if (stop.signal.aborted) return;
						throw e;
					}
					this.onmessage({ data: { t: "bytes", done: 1 } });
				}
				this.onmessage({ data: { t: "done" } });
			},
		};
	}
	const stop = new AbortController(), options = {
		release: { parts: { [digest]: part } }, parts: [digest], codec: async () => new ArrayBuffer(0),
		content: { places: [origin] }, makeWorker, stop: stop.signal, on() {},
	};
	const run = patiently({
		view: { waits() {}, log() {}, ask() { asked = (Date.now() - start) / 1000; return answer.promise; } },
		stop: stop.signal, what: "loading", pause: ms => new Promise(resolve => setTimeout(resolve, ms)),
	}, () => loadParts(options), e => e instanceof LayerFault ? "tools" : null).then(() => { done = true; });
	for (let second = 0; second <= seconds + 10 && !done; second++) {
		await setImmediate();
		t.mock.timers.tick(1000);
	}
	await setImmediate();
	const automatic = done;
	console.log(`Pause ${seconds}s. Refusals ${withheld}. Requests ${requests}. Question at ${asked}s. Automatic completion ${automatic}.`);
	if (asked) answer.resolve("again");
	await run;
	assert.equal(done, true, "the same layer was available after the deadline");
	assert.equal(automatic, true, "setup must resume when the published pause ends");
});
