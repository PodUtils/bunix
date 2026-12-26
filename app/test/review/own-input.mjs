// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { runImport } from "../../src/import-run.ts";

const volume = "a small volume";
const ok = {
	ok: true, arch: "arm64", id: "alpine", version: "3", title: "Alpine",
	layers: [{
		bytes: volume.length,
		sha256: createHash("sha256").update(volume).digest("hex"),
	}],
};

function source(fails, size) {
	let sent = false;
	return {
		size,
		stream: () => new ReadableStream({
			pull(c) {
				if (!sent) {
					sent = true;
					c.enqueue(new Uint8Array([1, 2, 3]));
				} else if (fails) {
					c.error(new DOMException("The selected file became unreadable", "NotReadableError"));
				} else {
					c.close();
				}
			},
		}),
	};
}

async function importFile(fails, result, size = 3) {
	const input = Promise.withResolvers();
	const received = [];
	const stdin = new WritableStream({
		write(bytes) { received.push(...bytes); },
		close() { input.resolve("closed"); },
		abort() { input.resolve("aborted"); },
	});
	// The maker reports only after the pipe ends. The file reader can
	// distinguish a failed read from EOF even if the maker accepts the prefix.
	const stream = text => new ReadableStream({
		async start(c) {
			await input.promise;
			c.enqueue(new TextEncoder().encode(text));
			c.close();
		},
	});
	const process = {
		stdin,
		stdout: stream(result.ok ? `${volume.length}\n${volume}` : ""),
		stderr: stream(`${JSON.stringify(result)}\n`),
		ended: input.promise,
		exitCode: result.ok ? 0 : 1,
		kill() {},
		async close() {},
	};
	const vm = { session: run => run(), kernel: { spawn: async () => process } };
	const answer = runImport(vm, { source: source(fails, size), silence: 10_000 },
		async () => ({ write() {}, end() {} }), () => {}, () => {});
	try {
		return await answer;
	} finally {
		assert.equal(await input.promise, fails ? "aborted" : "closed");
		assert.deepEqual(received, [1, 2, 3]);
	}
}

test("a complete file and matching maker result succeed", async () => {
	assert.equal((await importFile(false, ok)).ok, true);
});

test("a complete read preserves the maker's reason for refusing the file", async () => {
	const refusal = { ok: false, code: "archive", detail: "missing system files" };
	assert.deepEqual(await importFile(false, refusal), refusal);
});

for (const [failure, fails, size] of [["read error", true, 3], ["early EOF", false, 4]]) {
	test(`a selected file with ${failure} tells the user to select it again`, async () => {
		const result = await importFile(fails, ok, size);
		assert.equal(result.ok, false);
		assert.equal(result.code, "file-read");
		assert.match(result.detail, /choose the file again/i);
	});
}

test("a maker refusal still explains a short file", async () => {
	const refusal = { ok: false, code: "archive", detail: "incomplete archive" };
	assert.deepEqual(await importFile(false, refusal, 4), refusal);
});
