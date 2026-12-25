// SPDX-License-Identifier: 0BSD
// Measure a package-state change in a job that survives a return. Observe the
// guest console without sending input or running another guest program.
import { main, type Bench } from "../case.ts";
import { PROMPT } from "../site.ts";
import { recordCloseResult } from "./close-result.ts";

const init = `globalThis.bunixTest = { session: { times: { quietFirst: 60000, quietHidden: 60000 } } };
globalThis.workLines = [];
globalThis.workWorkers = 0;
const NativeWorker = Worker;
globalThis.Worker = class extends NativeWorker {
	constructor(url, options) {
		super(url, options);
		if (options?.name !== "kernel") return;
		let partial = "";
		const worker = ++globalThis.workWorkers, decoder = new TextDecoder();
		this.addEventListener("message", e => {
			if (e.data.t !== "out") return;
			const parts = (partial + decoder.decode(e.data.data, { stream: true })).split("\\n");
			partial = parts.pop();
			for (const part of parts) {
				const m = /hold-job ([a-z]+) ([0-9]+)/.exec(part);
				if (m) workLines.push({ what: m[1], n: Number(m[2]), ms: performance.now(), worker });
			}
		});
	}
};`;

const counter = async (x: Bench, full: boolean, renew = false) => {
	const t = await x.first(init + recordCloseResult);
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.must(`systemd-run -q --unit=hold-counter /bin/sh -c 'n=0; while :; do n=$((n+1)); echo "$n" >/run/hold-count; echo "hold-job count $n" >/dev/hvc0; sleep .2; done'`);
	await t.waitFor("workLines.length >= 3");
	if (renew) {
		const how = await t.p.evaluate(`(async () => {
			bunix.session.touched();
			const c = await bunix.session.machine.compact();
			workLines.length = 0;
			return c.boot.how;
		})()`);
		x.eq(how, "resumed", "the active counter changed worker");
	} else {
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.reload();
		x.eq((await t.waitRunning()).how, "resumed", "the counter resumed");
	}
	await t.waitFor("workLines.length >= 8");
	const budget = Number(process.env.HOLD_CLOSE_MS ?? 2000);
	x.ok(Number.isFinite(budget) && budget > 0 && budget < 5000, "finish the close check before automatic go-on");
	const result = await t.p.evaluate(({ full, budget }: { full: boolean; budget: number }) => {
		const page = globalThis as unknown as {
			workLines: { n: number }[];
			reviewCloseResult: Int32Array;
			bunix: { session: { machine: { use(): void; saveNow(ms: number): boolean; readonly written: boolean } } };
		};
		const m = page.bunix.session.machine;
		if (full) m.use();
		const last = page.workLines.at(-1)!.n, begin = performance.now();
		const saved = m.saveNow(budget), code = Atomics.load(page.reviewCloseResult, 0);
		return { last, saved, code, written: m.written, ms: Math.round(performance.now() - begin) };
	}, { full, budget });
	x.note(`close budget ${budget} ms, confirmed ${result.saved}, status ${result.code} in ${result.ms} ms`);
	const fallback = !full && !renew && !result.saved && !result.written && result.code === 4;
	x.ok(result.saved || fallback, "expected a confirmed save or an explicitly proved earlier checkpoint");
	x.b.kill("browser");
	await x.b.gone();
	await x.b.close();
	await x.browser();
	const again = await x.tab(init);
	x.eq((await again.waitRunning()).how, "resumed", "return after the confirmed close");
	await again.waitFor("workLines.length > 0");
	const next = await again.p.evaluate<number, undefined>("workLines[0].n");
	const ram = Number(await again.must("cat /run/hold-count"));
	x.note(`last visible count ${result.last}, close ${result.ms} ms, first new count ${next}, guest RAM ${ram}`);
	if (fallback) return;
	x.ok(next > result.last, "the returned process repeated output it had already delivered");
	x.ok(ram >= result.last, "the counter in guest RAM went backward");
};

async function syncFile(x: Bench, use: boolean) {
	let t = await x.first(init);
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.must(`python3 - <<'PY'
import os
with open("/home/user/hold-blocks", "wb") as f:
    f.write(bytes([11]) * 8192)
os.sync()
PY
cat >/run/hold-write.py <<'PY'
import os, time
with open("/dev/hvc0", "w", buffering=1) as out:
    fd = os.open("/home/user/hold-blocks", os.O_RDWR)
    print("hold-job armed 1", file=out)
    time.sleep(2.5)
    print("hold-job begin 1", file=out)
    assert os.pwrite(fd, bytes([46]) * 4096, 0) == 4096
    assert os.pwrite(fd, bytes([79]) * 512, 4608) == 512
    os.fsync(fd)
    print("hold-job done 1", file=out)
PY
systemd-run -q --unit=hold-fsync /usr/bin/python3 /run/hold-write.py`);
	await t.waitFor('workLines.some(x => x.what === "armed")');
	await t.p.evaluate("bunix.session.sleep()");
	x.eq(await t.p.evaluate('workLines.some(x => x.what === "begin")'), false, "writes start after the save");
	await t.p.reload();
	x.eq((await t.waitRunning()).how, "resumed", "return to the open file");
	if (use) await t.p.evaluate("bunix.session.machine.use()");
	await t.waitFor('workLines.some(x => x.what === "done")');
	const ms = await t.p.evaluate<number, undefined>('workLines.find(x => x.what === "done").ms - workLines.find(x => x.what === "begin").ms');
	x.b.kill("browser");
	await x.b.gone();
	await x.b.close();
	await x.browser();
	t = await x.tab(init);
	const boot = await t.waitRunning();
	x.note(`pwrite and fsync ${Math.round(ms)} ms, after kill ${boot.how} ${boot.why?.code ?? ""}`);
	await t.must(`python3 - <<'PY'
with open("/home/user/hold-blocks", "rb") as f:
    assert f.read() == bytes([46])*4096 + bytes([11])*512 + bytes([79])*512 + bytes([11])*3072
PY`);
}

await main({
	fsync: { run: x => syncFile(x, false) },
	used: { run: x => syncFile(x, true) },
	transactions: { async run(x) {
		const renew = process.env.HOLD_APT_RENEW === "1";
		const t = await x.first(init);
		await t.waitRunning();
		await t.waitText(PROMPT);
		const marks = "/home/user/hold-extended-states";
		await t.must(`touch ${marks}; apt-mark -f=${marks} auto bash; grep -qx 'Package: bash' ${marks}`);
		for (const [i, release] of [false, true, true, false].entries()) {
			const n = i + 1;
			const job = `set -e
sleep 2
echo "hold-job begin ${n}" >/dev/hvc0
apt-mark -f=${marks} manual bash
apt-mark -f=${marks} auto bash
sync -f ${marks}
grep -qx "Package: bash" ${marks}
echo "hold-job done ${n}" >/dev/hvc0`;
			await t.must(`systemd-run -q --unit=hold-apt-${n} /bin/sh -c '${job}'`);
			const previous = await t.p.evaluate<number, undefined>("workWorkers");
			if (renew) {
				await t.p.evaluate("bunix.session.touched()");
				x.eq(await t.p.evaluate("bunix.session.machine.compact().then(c => c.boot.how)"), "resumed", "package-manager worker renewal");
			} else {
				await t.p.evaluate("bunix.session.sleep()");
				const old = await t.p.evaluate<number, undefined>(`workLines.filter(x => x.n === ${n}).length`);
				x.eq(old, 0, "the job starts after the saved moment");
				await t.p.reload();
				x.eq((await t.waitRunning()).how, "resumed", "the job returned from its save");
			}
			if (release) await t.p.evaluate("bunix.session.machine.use()");
			await t.waitFor(`workLines.some(x => x.what === "done" && x.n === ${n})`, 30000);
			const lines = await t.p.evaluate<{ what: string; ms: number; worker: number }[], undefined>(`workLines.filter(x => x.n === ${n})`);
			x.eq(lines.map(l => l.what), ["begin", "done"], "guest reports the completed transaction");
			if (renew) x.ok(lines.every(l => l.worker > previous), "the package change ran in the replacement worker");
			x.note(`apt-mark and sync, ${release ? "immediate use" : "natural release"}, trial ${n}: ${Math.round(lines[1]!.ms - lines[0]!.ms)} ms`);
		}
	} },

	progress: { run: x => counter(x, false) },
	renew: { run: x => counter(x, false, true) },
	full: { run: x => counter(x, true) },

	sqlite: { async run(x) {
		const control = process.env.HOLD_SQL_CASE ?? "default";
		const cases = ["default", "direct", "extra", "extra-direct", "wal", "wal-direct", "dirsync", "dirsync-direct"];
		x.ok(cases.includes(control), `unknown SQLite case ${control}`);
		const direct = control.endsWith("direct"), journal = control.startsWith("wal") ? "WAL" : "DELETE";
		const synchronous = control.startsWith("extra") ? "EXTRA" : "FULL";
		const before = direct ? `const Parent = Worker;
			globalThis.Worker = class extends Parent {
				constructor(url, options) {
					super(url, options);
					if (options?.name === "kernel") this.addEventListener("message", e => {
						if (e.data.t === "boot" && e.data.ok && e.data.report.how === "resumed")
							globalThis.bunix.session.machine.use();
					});
				}
			};` : "";
		let t = await x.first(init + before);
		await t.waitRunning();
		await t.waitText(PROMPT);
		const db = "/home/user/hold.sqlite";
		await t.must(`cat >/run/hold-sql.py <<'PY'
import os, sqlite3, sys, time
n = int(sys.argv[1])
db = sqlite3.connect("${db}")
assert db.execute("PRAGMA journal_mode=${journal}").fetchone()[0].upper() == "${journal}"
db.execute("PRAGMA synchronous=${synchronous}")
db.execute("CREATE TABLE IF NOT EXISTS result(n INTEGER PRIMARY KEY)")
db.commit()
with open("/dev/hvc0", "w", buffering=1) as out:
    print("hold-job armed", n, file=out)
    time.sleep(2.5)
    print("hold-job begin", n, file=out)
    db.execute("INSERT INTO result VALUES (?)", (n,))
    db.commit()
    assert db.execute("SELECT count(*) FROM result WHERE n=?", (n,)).fetchone()[0] == 1
    if ${control.startsWith("dirsync") ? "True" : "False"}:
        fd = os.open("/home/user", os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    print("hold-job done", n, file=out)
PY`);
		for (const [i, release] of [false, true, true, false].entries()) {
			const n = i + 1;
			await t.must(`systemd-run -q --unit=hold-sql-${n} /usr/bin/python3 /run/hold-sql.py ${n}`);
			await t.waitFor(`workLines.some(x => x.what === "armed" && x.n === ${n})`);
			await t.p.evaluate("bunix.session.sleep()");
			x.eq(await t.p.evaluate(`workLines.some(x => x.what === "begin" && x.n === ${n})`), false, "SQL starts after the save");
			await t.p.reload();
			x.eq((await t.waitRunning()).how, "resumed", "return to the open connection");
			if (release) await t.p.evaluate("bunix.session.machine.use()");
			await t.waitFor(`workLines.some(x => x.what === "done" && x.n === ${n})`, 30000);
			const ms = await t.p.evaluate(`workLines.find(x => x.what === "done" && x.n === ${n}).ms - workLines.find(x => x.what === "begin" && x.n === ${n}).ms`) as number;
			x.note(`SQLite ${journal}/${synchronous}, ${direct ? "use on boot reply" : release ? "immediate use" : "natural release"}, trial ${n}: ${Math.round(ms)} ms`);
		}
		x.b.kill("browser");
		await x.b.gone();
		await x.b.close();
		await x.browser();
		t = await x.tab(init + before);
		const boot = await t.waitRunning();
		x.note(`after kill: ${boot.how}, ${boot.why?.code ?? "matched"}`);
		await t.waitText(PROMPT);
		const query = `import sqlite3; d=sqlite3.connect("${db}"); print("sql-check", d.execute("PRAGMA integrity_check").fetchone()[0], *[r[0] for r in d.execute("SELECT n FROM result ORDER BY n")], "end")`;
		await t.type(`sudo python3 -c '${query}'`);
		const pattern = /\nsql-check ([^\n]+) end\n/;
		const text = await t.waitText(pattern);
		x.eq(pattern.exec(text)![1], "ok 1 2 3 4", "acknowledged SQLite rows after the kill");
	} },
});
