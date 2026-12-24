// SPDX-License-Identifier: 0BSD
// Measure a package-state change in a job that survives a return. Observe the
// guest console without sending input or running another guest program.
import { main } from "../case.ts";
import { PROMPT } from "../site.ts";

const init = `globalThis.bunixTest = { session: { times: { quietFirst: 60000, quietHidden: 60000 } } };
globalThis.workLines = [];
const NativeWorker = Worker;
globalThis.Worker = class extends NativeWorker {
	constructor(url, options) {
		super(url, options);
		if (options?.name !== "kernel") return;
		let partial = "";
		const decoder = new TextDecoder();
		this.addEventListener("message", e => {
			if (e.data.t !== "out") return;
			const parts = (partial + decoder.decode(e.data.data, { stream: true })).split("\\n");
			partial = parts.pop();
			for (const part of parts) {
				const m = /hold-job ([a-z]+) ([0-9]+)/.exec(part);
				if (m) workLines.push({ what: m[1], n: Number(m[2]), ms: performance.now() });
			}
		});
	}
};`;

const counter = async (x: import("../case.ts").Bench, full: boolean) => {
	const t = await x.first(init);
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.must(`systemd-run -q --unit=hold-counter /bin/sh -c 'n=0; while :; do n=$((n+1)); echo "$n" >/run/hold-count; echo "hold-job count $n" >/dev/hvc0; sleep .2; done'`);
	await t.waitFor("workLines.length >= 3");
	await t.p.evaluate("bunix.session.sleep()");
	await t.p.reload();
	x.eq((await t.waitRunning()).how, "resumed", "the counter resumed");
	await t.waitFor("workLines.length >= 8");
	const result = await t.p.evaluate((full: boolean) => {
		const page = globalThis as unknown as {
			workLines: { n: number }[];
			bunix: { session: { machine: { use(): void; saveNow(ms: number): boolean } } };
		};
		const m = page.bunix.session.machine;
		if (full) m.use();
		const last = page.workLines.at(-1)!.n, begin = performance.now();
		return { last, saved: m.saveNow(2000), ms: Math.round(performance.now() - begin) };
	}, full);
	x.ok(result.saved, "the trial needs a confirmed close");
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
	x.ok(next > result.last, "the returned process repeated output it had already delivered");
	x.ok(ram >= result.last, "the counter in guest RAM went backward");
};

await main({
	transactions: { async run(x) {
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
			await t.p.evaluate("bunix.session.sleep()");
			const old = await t.p.evaluate<number, undefined>(`workLines.filter(x => x.n === ${n}).length`);
			x.eq(old, 0, "the job starts after the saved moment");
			await t.p.reload();
			const r = await t.waitRunning();
			x.eq(r.how, "resumed", "the job returned from its save");
			if (release) await t.p.evaluate("bunix.session.machine.use()");
			await t.waitFor(`workLines.some(x => x.what === "done" && x.n === ${n})`, 30000);
			const lines = await t.p.evaluate<{ what: string; ms: number }[], undefined>(`workLines.filter(x => x.n === ${n})`);
			x.eq(lines.map(l => l.what), ["begin", "done"], "guest reports the completed transaction");
			x.note(`apt-mark and sync, ${release ? "immediate use" : "natural release"}, trial ${n}: ${Math.round(lines[1]!.ms - lines[0]!.ms)} ms`);
		}
	} },

	progress: { run: x => counter(x, false) },
	full: { run: x => counter(x, true) },

	sqlite: { async run(x) {
		let t = await x.first(init);
		await t.waitRunning();
		await t.waitText(PROMPT);
		const db = "/home/user/hold.sqlite";
		await t.must(`cat >/run/hold-sql.py <<'PY'
import sqlite3, sys, time
n = int(sys.argv[1])
db = sqlite3.connect("${db}")
db.execute("PRAGMA synchronous=FULL")
db.execute("CREATE TABLE IF NOT EXISTS result(n INTEGER PRIMARY KEY)")
db.commit()
with open("/dev/hvc0", "w", buffering=1) as out:
    print("hold-job armed", n, file=out)
    time.sleep(2.5)
    print("hold-job begin", n, file=out)
    db.execute("INSERT INTO result VALUES (?)", (n,))
    db.commit()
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
			x.note(`SQLite FULL commit, ${release ? "immediate use" : "natural release"}, trial ${n}: ${Math.round(ms)} ms`);
		}
		x.b.kill("browser");
		await x.b.gone();
		await x.b.close();
		await x.browser();
		t = await x.tab(init);
		await t.waitRunning();
		const check = await t.must(`python3 - <<'PY'
import sqlite3
db = sqlite3.connect("${db}")
print(db.execute("PRAGMA integrity_check").fetchone()[0])
print(*[row[0] for row in db.execute("SELECT n FROM result ORDER BY n")])
PY`);
		x.eq(check, "ok\\n1 2 3 4".replace("\\n", "\n"), "acknowledged SQLite rows after the kill");
	} },
});
