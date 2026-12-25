// SPDX-License-Identifier: 0BSD
// Put back one former behavior per process. A fixture error cannot count
// as detection: require the intended recovery or ordering assertion.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const cases = [
	{ name: "early written", file: "./close-written.mjs", match: "current RAM was still outside the save file",
		edits: [["if (old) stop();", "if (old) { stop(); Atomics.store(m.done, 0, WRITTEN); }"]] },
	{ name: "reuse after input", file: "./close-orders.mjs", match: "the second close certified a save missing the delivered key",
		edits: [["if (late && forEnd && vm.frozen) vm.thaw();", "/* reuse the earlier capture */"]] },
	{ name: "late order gate", file: "../../../app/test/review/hold-base.mjs", match: "a registered base replacement invalidated a confirmed close",
		edits: [["going ??= Promise.withResolvers<void>();\n\t\t\t\tconst stop = () => (ending = vm!.ending = true);",
			"const stop = () => { ending = vm!.ending = true; going ??= Promise.withResolvers<void>(); };"]] },
	{ name: "early renewal flag", file: "./renew-flag.mjs", match: "a close that began during restore missed the hold",
		edits: [["}, { ...hooks, holds: () => true });", "}, { ...hooks, holds: () => !renews || !!closing && Atomics.load(closing, 0) === 1 });"],
			["if (used || renews && !(closing && Atomics.load(closing, 0) === 1)) vm.use();", "if (used) vm.use();"]] },
];
if (import.meta.main) {
	for (const [index, fault] of cases.entries()) {
		const file = fileURLToPath(new URL(fault.file, import.meta.url));
		const r = spawnSync(process.execPath, ["--import", import.meta.url, "--test", "--test-reporter=spec", file],
			{ encoding: "utf8", timeout: 18000, env: { ...process.env, BUNIX_CLOSE_PLANT: String(index) } });
		if (r.error) throw r.error;
		const out = r.stdout + r.stderr;
		assert.equal(r.status, 1, out);
		assert.ok(out.includes(`AssertionError [ERR_ASSERTION]: ${fault.match}`), out);
		console.log(`found ${fault.name}`);
	}
} else {
	const fault = cases[Number(process.env.BUNIX_CLOSE_PLANT)], target = new URL("../../src/serve-vm.ts", import.meta.url).href;
	registerHooks({ load(url, context, next) {
		const result = next(url, context);
		if (url !== target) return result;
		let source = Buffer.from(result.source).toString("utf8");
		for (const [from, to] of fault.edits) {
			assert.equal(source.split(from).length, 2, `cannot plant ${fault.name}`);
			source = source.replace(from, to);
		}
		return { ...result, source };
	} });
}
