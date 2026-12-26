// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { runImport } from "../../src/import-run.ts";

// Use a private work directory in place of the maker's guest data disk.
const program = `
import json, os, runpy, sys
from pathlib import Path
maker = runpy.run_path(str(Path(os.environ["OWN"]) / "guest-import" / "__main__.py"))
try:
	result = maker["run"]("-", Path(sys.argv[1]) / "maker")
except maker["Fault"] as error:
	result = dict(ok=False, code=error.code, detail=str(error))
print(json.dumps(result), file=sys.stderr, flush=True)
sys.exit(0 if result["ok"] else 1)
`;

async function run(cut) {
	const work = await mkdtemp(join(tmpdir(), "own-input-"));
	try {
		const tar = gunzipSync(await readFile(join(process.env.OWN, "alpine.tar.gz")));
		const full = Buffer.concat([tar, Buffer.alloc(256 * 1024)]);
		const limit = cut === "member" ? 8192 : cut === "padding" ? full.length - 512 : full.length;
		let at = 0, failed = false;
		const source = { size: full.length, stream: () => new ReadableStream({
			pull(c) {
				if (at < limit) {
					const end = Math.min(at + 16384, limit);
					c.enqueue(full.subarray(at, end));
					at = end;
				} else if (cut) {
					failed = true;
					c.error(new DOMException("selected file read failed", "NotReadableError"));
				} else c.close();
			},
		}) };
		const kernel = { async spawn() {
			const p = spawn("python3", ["-IB", "-c", program, work]);
			const ended = once(p, "close");
			return {
				stdin: Writable.toWeb(p.stdin), stdout: Readable.toWeb(p.stdout), stderr: Readable.toWeb(p.stderr),
				get exitCode() { return p.exitCode; },
				ended, kill: signal => p.kill(signal), close: () => ended,
			};
		} };
		const vm = { kernel, session: f => f() };
		let bytes = 0;
		const result = await runImport(vm, { source, silence: 60_000 },
			async () => ({ write: b => { bytes += b.length; }, end() {} }), () => {}, () => {}).catch(e => {
			if (!failed) throw e;
			assert.ok(e instanceof Error);
			return { ok: false, detail: e.message };
		});
		assert.equal(failed, Boolean(cut));
		assert.equal(at, limit);
		return { result, bytes };
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

test("the native maker and page accept the complete padded Alpine tar", async () => {
	const { result, bytes } = await run("");
	assert.equal(result.ok, true);
	assert.equal(result.id, "alpine");
	assert.equal(result.volumes.length, 3);
	assert.ok(bytes > 0);
});

test("a read error early in the same tar cannot publish a machine", async () => {
	const { result } = await run("member");
	assert.equal(result.ok, false);
});

test("the final 512 unread padding bytes still count as a source read failure", async () => {
	const { result } = await run("padding");
	assert.equal(result.ok, false, "a failed source read reached a successful native import");
});
