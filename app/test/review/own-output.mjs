// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { runImport } from "../../src/import-run.ts";

const bytes = Buffer.from("one volume");
const result = {
	ok: true, arch: "arm64", id: "alpine", version: "3", title: "Alpine",
	layers: [{ bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }],
};

function maker(lines, exitCode = 0) {
	const process = {
		stdin: new WritableStream(),
		stdout: new Blob([`${bytes.length}\n`, bytes]).stream(),
		stderr: new Blob([lines.join("\n") + "\n"]).stream(),
		ended: Promise.resolve(), exitCode,
	};
	const vm = { session: (run) => run(), kernel: { spawn: async () => process } };
	return runImport(vm, { source: new Blob(), silence: 10_000 },
		async () => ({ write() {}, end() {} }), () => {}, () => {});
}

test("accept a single result after ordinary progress", async () => {
	assert.deepEqual(await maker(["Read layer 1 of 1.", JSON.stringify({ step: "read" }), JSON.stringify(result)]),
		{ ok: true, id: "alpine", version: "3", title: "Alpine", volumes: result.layers });
});

test("refuse a result describing different bytes", async () => {
	const wrong = { ...result, layers: [{ ...result.layers[0], bytes: bytes.length + 1 }] };
	await assert.rejects(maker([JSON.stringify(wrong)]), { code: "content-damaged" });
});

test("refuse a missing volume description", async () => {
	const wrong = { ...result, layers: [null] };
	await assert.rejects(maker([JSON.stringify(wrong)]), { code: "content-damaged" });
});

test("two final results cannot commit an import", async () => {
	const lines = [JSON.stringify({ ok: false, code: "archive", detail: "read failed" }), JSON.stringify(result)];
	await assert.rejects(maker(lines), "the maker reported failure before reporting success");
});

test("whitespace before a terminal refusal still counts as a result", async () => {
	const refusal = JSON.stringify({ ok: false, code: "archive", detail: "read failed" });
	await assert.rejects(maker(["  " + refusal, JSON.stringify(result)]), { code: "content-damaged" });
});

test("an incomplete terminal refusal cannot be replaced by success", async () => {
	const refusal = JSON.stringify({ ok: false, code: "archive" });
	await assert.rejects(maker([refusal, JSON.stringify(result)]), { code: "content-damaged" });
});
