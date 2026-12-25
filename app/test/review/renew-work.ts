// SPDX-License-Identifier: 0BSD
// Keep a database connection and log descriptor through three worker
// renewals. The client has a one-second deadline for its first reply.
import { main } from "../case.ts";
import { PROMPT } from "../site.ts";
import { returnedTab } from "./returned-tab.ts";

const init = `globalThis.bunixTest = { session: { times: { quietFirst: 60000, quietVisible: 60000, quietHidden: 60000 } } };
globalThis.renewLines = [];
let workers = 0;
const Native = Worker;
globalThis.Worker = class extends Native {
	constructor(url, options) {
		super(url, options);
		if (options?.name !== "kernel") return;
		const worker = ++workers, decode = new TextDecoder();
		let pending = "";
		this.addEventListener("message", e => {
			if (e.data.t === "boot" && e.data.ok && globalThis.useRenewal && worker > 1)
				globalThis.bunix.session.machine.use();
			if (e.data.t !== "out") return;
			const lines = (pending + decode.decode(e.data.data, {stream:true})).split("\\n");
			pending = lines.pop();
			for (const line of lines) {
				const found = /renew (armed|begin|late|done) (\\d+)/.exec(line);
				if (found) renewLines.push({ what: found[1], n: Number(found[2]), worker, at: performance.now() });
			}
		});
	}
};`;

const program = `import os, select, sqlite3, sys, time
n = int(sys.argv[1])
out = open("/dev/hvc0", "w", buffering=1)
def mark(s):
    print("renew", s, n, file=out)
log = os.open("/home/user/renew-log", os.O_CREAT | os.O_WRONLY | os.O_APPEND, 0o600)
rd, wr = os.pipe()
start_rd, start_wr = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(rd)
    os.close(start_rd)
    db = sqlite3.connect("/home/user/renew.db")
    db.execute("PRAGMA synchronous=EXTRA")
    db.execute("CREATE TABLE IF NOT EXISTS commits(n INTEGER PRIMARY KEY)")
    db.commit()
    mark("armed")
    time.sleep(2.5)
    mark("begin")
    os.write(start_wr, b"s")
    os.close(start_wr)
    db.execute("INSERT INTO commits VALUES (?)", (n,))
    db.commit()
    for i in range(4):
        os.write(log, f"{n}.{i}\\n".encode())
        os.fsync(log)
    os.write(wr, b"y")
    os._exit(0)
os.close(wr)
os.close(start_wr)
# The client starts its deadline only when the transaction actually begins.
assert os.read(start_rd, 1) == b"s"
os.close(start_rd)
if not select.select([rd], [], [], 1)[0]:
    mark("late")
assert os.read(rd, 1) == b"y"
assert os.waitpid(pid, 0)[1] == 0
mark("done")`;

interface Line { what: string; n: number; worker: number; at: number }

async function run(x: import("../case.ts").Bench, immediate: boolean) {
	const t = await x.first(init);
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.must(`cat >/run/renew.py <<'PY'\n${program}\nPY`);
	await t.p.evaluate(`bunix.session.touched(); globalThis.useRenewal = ${immediate}`);
	const waits: number[] = [];
	let late = 0;
	for (let n = 1; n <= 3; n++) {
		await t.must(`systemd-run -q --unit=renew-${n} /usr/bin/python3 /run/renew.py ${n}`);
		await t.waitFor(`renewLines.some(x => x.what === "armed" && x.n === ${n})`);
		const c = await t.p.evaluate<{ how: string; ms: number }, undefined>("bunix.session.machine.compact().then(c => ({how: c.boot.how, ms: Math.round(c.ms)}))");
		x.eq(c.how, "resumed", "worker renewal");
		await t.waitFor(`renewLines.some(x => x.what === "done" && x.n === ${n})`, 30000);
		const lines = await t.p.evaluate<Line[], undefined>(`renewLines.filter(x => x.n === ${n})`);
		const get = (s: string) => lines.find(l => l.what === s)!;
		x.ok(get("armed").worker < get("begin").worker, "the transaction began in the new worker");
		x.eq(get("begin").worker, get("done").worker, "the transaction stayed in that worker");
		const ms = Math.round(get("done").at - get("begin").at);
		waits.push(ms);
		if (get("late")) late++;
		x.note(`renewal ${n}: compact ${c.ms} ms, transaction and four log fsyncs ${ms} ms, deadline ${get("late") ? "expired" : "met"}`);
	}
	x.note(`total transaction time ${waits.reduce((a, b) => a + b, 0)} ms, ${late}/3 deadlines expired`);
	x.b.kill("browser");
	await x.b.gone();
	await x.b.close();
	await x.browser();
	const again = await returnedTab(x, init);
	await again.mayStartAnew("the browser was killed just after a write, and the files are what counts");
	await again.waitText(PROMPT);
	// Use the console so this check does not depend on the host exec service.
	const query = `import sqlite3; d=sqlite3.connect("/home/user/renew.db"); print(d.execute("PRAGMA integrity_check").fetchone()[0], *[r[0] for r in d.execute("SELECT n FROM commits ORDER BY n")])`;
	await again.type(`sudo python3 -c '${query}'; sudo cat /home/user/renew-log; echo check-$((9*8))`);
	await again.waitText(/\nok 1 2 3\n1\.0\n1\.1\n1\.2\n1\.3\n2\.0\n2\.1\n2\.2\n2\.3\n3\.0\n3\.1\n3\.2\n3\.3\ncheck-72\n/, 60000);
}

await main({ natural: { run: x => run(x, false) }, immediate: { run: x => run(x, true) } });
