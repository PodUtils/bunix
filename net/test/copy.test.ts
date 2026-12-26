// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const helper = path.resolve(import.meta.dirname, "../share/copy.py");
const sum = (data: Buffer) => createHash("sha256").update(data).digest("hex");

test("the copy stops if it cannot hide the share code", { skip: process.platform === "win32" }, () => {
	const result = spawnSync("python3", ["-c",
		"import os, sys; os.setsid(); os.execv(sys.executable, [sys.executable, *sys.argv[1:]])",
		helper, "get", "source", "target",
	], { env: { ...process.env, BUNIX_CODE: "" }, input: "", encoding: "utf8", timeout: 5000 });
	assert.ifError(result.error);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Open a terminal with hidden input/);
});

test("a published download can finish cleanup after a cut", () => {
	const result = spawnSync("python3", ["-B", path.join(import.meta.dirname, "copy-cleanup-review.py")], { encoding: "utf8", timeout: 10_000 });
	assert.equal(result.error, undefined);
	assert.equal(result.status, 0, result.stderr);
});

for (const direction of ["get", "put"]) {
	test(`a verified ${direction} resumes a cut and publishes the complete file once`, (t) => {
		const dir = mkdtempSync(path.join(tmpdir(), "bunix-copy-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const pc = path.join(dir, "pc"), guest = path.join(dir, "guest");
		for (const d of [pc, guest]) mkdirSync(d);
		const script = path.join(dir, "copy.py");
		copyFileSync(helper, script);
		// The login executes in the guest directory. The SFTP double cuts a real file write.
		writeFileSync(path.join(dir, "ssh.sh"), `#!/bin/sh
if [ "$1" = --sftp ]; then exec python3 "$DOUBLE" "$2"; fi
cd "$GUEST" || exit 1
case "$1" in
	"rm -- "*) sh -c "$1" || exit 1; [ -z "$LOSE_CLEANUP" ] || exit 69; exit 0 ;;
esac
exec sh -c "$1"
`, { mode: 0o700 });
		const double = path.join(dir, "transfer.py");
		writeFileSync(double, `import os, pathlib, shlex, sys
for line in pathlib.Path(sys.argv[1]).read_text(encoding="utf-8").splitlines():
	cmd, src, dst = shlex.split(line)
	get = cmd in ("get", "reget")
	assert get or cmd in ("put", "reput")
	remote = pathlib.Path(os.environ["GUEST"])
	source = remote / src if get else pathlib.Path(src)
	target = pathlib.Path(dst) if get else remote / dst
	resume = cmd in ("reget", "reput") and target.exists()
	offset = target.stat().st_size if resume else 0
	with open(os.environ["TRACE"], "a", encoding="utf-8") as trace:
		print(offset, file=trace)
	with source.open("rb") as inp, target.open("ab" if resume else "wb") as out:
		inp.seek(offset)
		if os.environ["CUT"] == "1":
			out.write(inp.read(98317))
			sys.exit(69)
		while chunk := inp.read(32768):
			out.write(chunk)
		if os.environ.get("BAD_COPY"):
			out.write(b"x")
		if os.environ.get("LOSE_REPLY"):
			sys.exit(69)
`);
		writeFileSync(path.join(dir, "sync"), `#!/bin/sh
for file do
	if [ "$FAIL_DIR_SYNC" = 1 ] && [ -d "$file" ]; then exit 1; fi
done
exec /bin/sync "$@"
`, { mode: 0o700 });
		const trace = path.join(dir, "offsets");
		const run = (args: string[], fault: "none" | "cut" | "cleanup" | "damage" | "reply" | "flush" = "none") => spawnSync("python3", [script, ...args], {
			cwd: pc, encoding: "utf8", timeout: 10_000,
			env: { ...process.env, BUNIX_CODE: "test", GUEST: guest, DOUBLE: double, TRACE: trace,
				PATH: `${dir}:${process.env.PATH}`, FAIL_DIR_SYNC: fault === "flush" ? "1" : "0",
				CUT: fault === "cut" ? "1" : "0", LOSE_CLEANUP: fault === "cleanup" ? "1" : "",
				BAD_COPY: fault === "damage" ? "1" : "", LOSE_REPLY: fault === "reply" ? "1" : "" },
		});
		const src = "input set's bytes", dst = "finished copy";
		const source = path.join(direction === "get" ? guest : pc, src);
		const target = path.join(direction === "get" ? pc : guest, dst);
		const data = randomBytes(2 * 1024 * 1024 + 1);
		writeFileSync(source, data);
		const cut = run([direction, src, dst], "cut");
		assert.equal(cut.error, undefined);
		assert.ok(cut.status !== null && cut.status !== 0);
		assert.equal(existsSync(target), false);
		const states = readdirSync(pc).filter((s) => s.startsWith(".bunix-copy-"));
		assert.equal(states.length, 1, cut.stderr);
		// The saved prefix still matches when only the tail changed during the outage.
		const changed = Buffer.from(data);
		changed.writeUInt8(255 - data.readUInt8(data.length - 1), data.length - 1);
		writeFileSync(source, changed);
		const before = readFileSync(trace, "utf8");
		const stale = run(["resume", states[0]!]);
		assert.equal(stale.status, 1, stale.stderr);
		assert.match(stale.stderr, /source changed/i);
		assert.equal(readFileSync(trace, "utf8"), before);
		assert.equal(existsSync(target), false);
		assert.deepEqual(readFileSync(source), changed);
		writeFileSync(source, data);
		const resume = run(["resume", states[0]!]);
		assert.equal(resume.status, 0, resume.stderr);
		assert.equal(sum(readFileSync(target)), sum(data));
		assert.deepEqual(readFileSync(trace, "utf8").trim().split("\n"), ["0", "98317"]);
		assert.equal(existsSync(path.join(pc, states[0]!)), false);
		writeFileSync(target, "work already here");
		const occupied = run([direction, src, dst]);
		assert.ok(occupied.status !== null && occupied.status !== 0);
		assert.equal(readFileSync(target, "utf8"), "work already here");
		if (direction === "put") {
			const failedSync = run(["put", src, "flush check"], "flush");
			assert.equal(failedSync.status, 1, "an upload succeeded after its directory flush failed");
			assert.doesNotMatch(failedSync.stdout, /Verified SHA-256/);
			const pending = readdirSync(pc).find((s) => s.startsWith(".bunix-copy-"))!;
			assert.equal(run(["resume", pending], "flush").status, 1);
			const written = readFileSync(trace, "utf8");
			assert.equal(run(["resume", pending]).status, 0);
			assert.equal(readFileSync(trace, "utf8"), written);
			assert.equal(sum(readFileSync(path.join(guest, "flush check"))), sum(data));
			const late = run(["put", src, "second copy"], "cleanup");
			assert.ok(late.status !== null && late.status !== 0);
			assert.equal(sum(readFileSync(path.join(guest, "second copy"))), sum(data));
			const state = readdirSync(pc).find((s) => s.startsWith(".bunix-copy-"))!;
			const earlier = readFileSync(trace, "utf8");
			const again = run(["resume", state]);
			assert.equal(again.status, 0, again.stderr);
			assert.equal(readFileSync(trace, "utf8"), earlier, "an uploaded file was sent twice");
		}
		const badTarget = path.join(direction === "get" ? pc : guest, "checked");
		const bad = run([direction, src, "checked"], "damage");
		assert.ok(bad.status !== null && bad.status !== 0);
		assert.equal(existsSync(badTarget), false, "the receiver published a corrupt copy");
		const state = readdirSync(pc).find((s) => s.startsWith(".bunix-copy-"))!;
		const repaired = run(["resume", state]);
		assert.equal(repaired.status, 0, repaired.stderr);
		assert.equal(sum(readFileSync(badTarget)), sum(data));
		const noReply = run([direction, src, "last reply lost"], "reply");
		assert.ok(noReply.status !== null && noReply.status !== 0);
		const beforeRetry = readFileSync(trace, "utf8");
		const full = readdirSync(pc).find((s) => s.startsWith(".bunix-copy-"))!;
		assert.equal(run(["resume", full]).status, 0);
		assert.equal(readFileSync(trace, "utf8"), beforeRetry, "a complete staged file needs no SFTP request");
		assert.equal(sum(readFileSync(path.join(direction === "get" ? pc : guest, "last reply lost"))), sum(data));
	});
}
