// SPDX-License-Identifier: 0BSD
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { main } from "../case.ts";
import { PROMPT } from "../site.ts";

const path = "/review-hold-worker.js";
const { buildSync } = createRequire(import.meta.url)(join(process.env.NODE_PATH_DIR!, "esbuild")) as typeof import("esbuild");
const js = buildSync({
	entryPoints: [join(import.meta.dirname, "observe-worker.ts")], bundle: true, write: false,
	format: "esm", platform: "browser", target: "chrome137", external: ["node:*"],
	alias: { "unkernel-sdk": resolve(process.env.WORK!, "sdk/js") },
}).outputFiles[0]!.contents;
const init = `globalThis.bunixTest = {
	machine: { vmWorker: new URL("${path}", location.href).href },
	session: { times: { quietFirst: 60000, quietHidden: 60000, quietVisible: 60000 } }
};
globalThis.renewMessages = [];
const original = Worker.prototype.postMessage;
Worker.prototype.postMessage = function(m, ...rest) {
	const result = original.call(this, m, ...rest);
	if (["boot", "use", "write"].includes(m?.t)) renewMessages.push(m.t);
	if (m?.t === "boot" && globalThis.atRenewBoot) atRenewBoot(m);
	return result;
};`;

const options: import("../../serve.ts").Options = { first: (_req, res, file) => {
	if (file !== path) return false;
	res.writeHead(200, {
		"content-type": "text/javascript", "cross-origin-resource-policy": "same-origin",
		"cross-origin-embedder-policy": "require-corp", "cross-origin-opener-policy": "same-origin",
	}).end(js);
	return true;
} };

await main({
	flag: { options, async run(x) {
		const t = await x.first(init);
		await t.waitRunning();
		await t.waitText(PROMPT);
		for (const twice of [false, true]) {
			const r = await t.p.evaluate(`(async () => {
				const m = bunix.session.machine, seq = [], cells = [];
				const orig = Worker.prototype.postMessage;
				Worker.prototype.postMessage = function(msg, ...rest) {
					if (msg.t === "save-now") cells.push(msg.done);
					return orig.call(this, msg, ...rest);
				};
				globalThis.atRenewBoot = msg => {
					if (!msg.renews) throw new Error("expected a renewal");
					const f = msg.closing;
					seq.push(Atomics.load(f, 0));
					m.saveNow(0); seq.push(Atomics.load(f, 0));
					m.goOn(); seq.push(Atomics.load(f, 0));
					if (${twice}) {
						m.saveNow(0); seq.push(Atomics.load(f, 0));
						setTimeout(() => { m.goOn(); seq.push(Atomics.load(f, 0)); }, 100);
					}
				};
				try {
					const c = await m.compact();
					await new Promise(r => setTimeout(r, 150));
					return { seq, answers: cells.map(c => Atomics.load(c, 0)), how: c.boot.how,
						ending: m.ending, held: await m.ask("review-hold") };
				} finally {
					Worker.prototype.postMessage = orig;
					globalThis.atRenewBoot = null;
				}
			})()`) as { seq: number[]; answers: number[]; how: string; ending: boolean; held: boolean };
			x.note(JSON.stringify(r));
			x.eq(r.seq, twice ? [0, 1, 0, 1, 0] : [0, 1, 0], "the shared flag followed the actual close calls");
			x.eq([r.how, r.ending, r.held], ["resumed", false, false], "the renewed worker runs after cancellation");
			await t.type(`echo flag-$((7*${twice ? 9 : 8}))`);
			await t.waitText(new RegExp("\\nflag-" + (twice ? "63" : "56") + "\\n"));
		}
	} },
	stay: { options, async run(x) {
		const t = await x.first(init);
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.reload();
		x.eq((await t.waitRunning()).how, "resumed", "start from the sleeping guest");
		const result = await t.p.evaluate(`(async () => {
			const m = bunix.session.machine, go = m.goOn.bind(m), log = [], cells = [];
			let went = 0, answer = null, error = null;
			m.goOn = () => { went++; go(); };
			const send = Worker.prototype.postMessage;
			Worker.prototype.postMessage = function(msg, ...rest) {
				if (msg.t === "save-now") cells.push(msg.done);
				return send.call(this, msg, ...rest);
			};
			const first = m.saveNow(2000);
			const start = performance.now();
			m.exec("printf acknowledged").then(r => { answer = r.stdout; }, e => { error = String(e); });
			for (let i = 0; i < 14 && answer === null && error === null; i++) {
				await new Promise(r => setTimeout(r, 750));
				const state = await Promise.race([m.ask("review-close-state"), new Promise(r => setTimeout(r, 600, "no reply"))]);
				log.push({ ms: Math.round(performance.now()-start), went, ending:m.ending, code:cells[0]?.[0], state });
			}
			return {first, answer, error, log};
		})()`) as { first: boolean; answer: string | null; error: string | null; log: unknown[] };
		x.note(JSON.stringify(result));
		x.eq(result.answer, "acknowledged", "the command returned after the automatic go-on");
	} },
	reclose: { options, async run(x) {
		let t = await x.first(init + "\nglobalThis.closeGate = new Int32Array(new SharedArrayBuffer(4)); bunixTest.extra = {reviewCloseGate:closeGate};");
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.type("KEEP=old; echo init-$((9*9))");
		await t.waitText(/\ninit-81\n/);
		await t.p.evaluate("Atomics.store(closeGate, 0, 1); bunix.session.machine.saveNow(0)");
		await t.waitFor("Atomics.load(closeGate,0) === 2", 15000);
		const r = await t.p.evaluate(`(async () => {
			const s = bunix.session, m = s.machine;
			s.write("KEEP=sent" + String.fromCharCode(13));
			m.goOn();
			m.saveNow(0);
			const state = await m.ask("review-close-state");
			Atomics.store(closeGate, 0, 0);
			return { state, saved: m.saveNow(3500) };
		})()`) as { state: { inputBytes: number }; saved: boolean };
		x.note(JSON.stringify(r));
		x.ok(r.saved, "this recovery check requires a confirmed second close");
		x.b.kill("browser");
		await x.b.gone();
		await x.b.close();
		await x.browser();
		t = await x.tab(init);
		x.eq((await t.waitRunning()).how, "resumed", "confirmed second close");
		await t.type("echo value-$KEEP");
		const text = await t.waitText(/\nvalue-(old|sent)\n/);
		x.eq(/\nvalue-(old|sent)\n/.exec(text)![1], "sent", "the confirmed save retained the queued console command");
	} },
	pressure: { options, async run(x) {
		const t = await x.first(init + "\nbunixTest.extra = {reviewRequests:true};");
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must(`cat >/run/hold-pressure.py <<'PY'
import concurrent.futures, mmap, os, sys, threading, time
n = int(sys.argv[1])
size = 131072
gate = threading.Event()
ready = threading.Barrier(n + 1)
def write(i):
    path = "/home/user/pressure-" + str(i)
    with open(path, "wb") as f:
        f.write(bytes(size))
        f.flush()
        os.fsync(f.fileno())
    fd = os.open(path, os.O_RDWR | os.O_DIRECT)
    buf = mmap.mmap(-1, size)
    want = bytes([i + 1]) * size
    buf[:] = want
    ready.wait(timeout=30)
    gate.wait()
    assert os.pwrite(fd, buf, 0) == size
    os.fsync(fd)
    os.close(fd)
    buf.close()
    with open(path, "rb") as f:
        assert f.read() == want
with concurrent.futures.ThreadPoolExecutor(max_workers=n) as pool:
    jobs = [pool.submit(write, i) for i in range(n)]
    with open("/dev/hvc0", "w", buffering=1) as out:
        try:
            ready.wait(timeout=30)
            print("pressure armed", n, file=out)
            time.sleep(2.5)
        finally:
            gate.set()
        for job in jobs:
            job.result()
        print("pressure done", n, file=out)
PY`);
		for (const n of [1, 32]) {
			await t.must(`systemd-run -q --unit=hold-pressure-${n} /usr/bin/python3 /run/hold-pressure.py ${n}`);
			await t.waitText(new RegExp("\\bpressure armed " + n + "(?:\\s|$)"));
			x.eq(await t.p.evaluate("bunix.session.machine.compact().then(c => c.boot.how)"), "resumed", "worker renewal");
			await t.waitText(new RegExp("\\bpressure done " + n + "(?:\\s|$)"));
			const sample = await t.p.evaluate("bunix.session.machine.ask('review-requests')") as {
				writes: number; heldWrites: number; peakBytes: number; requests: number; bytes: number; oneBuffer: boolean;
			};
			x.note(`${n} guest writers: ${JSON.stringify(sample)}`);
			x.ok(sample.writes > 0, "the replacement received guest writes");
			x.eq([sample.heldWrites, sample.peakBytes], [0, 0], "a normal renewal did not hold any write");
			x.eq([sample.requests, sample.bytes, sample.oneBuffer], [0, 0, true], "all guest buffers released");
		}
	} },
	input: {
		options,
		async run(x) {
			const t = await x.first(init);
			try {
				await t.waitRunning();
			} catch (e) {
				const served = await t.p.evaluate(`fetch("${path}").then(async r => ({ status: r.status, headers: Object.fromEntries(r.headers), bytes: (await r.arrayBuffer()).byteLength }))`).catch(String);
				x.note(`observer script response ${JSON.stringify(served)}, server requests ${x.s.asked.filter(p => p === path).length}`);
				throw e;
			}
			await t.waitText(PROMPT);
			const mismatches: string[] = [];
			for (const [i, mode] of ["none", "running-use", "suspended-key", "starting-key", "boot-key", "running-key", "starting-use", "boot-use", "boot-use-again"].entries()) {
				const result = await t.p.evaluate(`(async () => {
					const s = bunix.session, m = s.machine;
					const mode = ${JSON.stringify(mode)}, observed = Promise.withResolvers();
					const key = mode.endsWith("-key"), stage = mode.split("-")[0];
					let sent = 0;
					renewMessages.length = 0;
					const inject = () => {
						sent++;
						if (key) s.write("echo received-$((100+${i}))" + String.fromCharCode(13));
						else s.touched();
					};
					const watch = () => {
						if (m.state === stage) inject();
						if (m.state === "running") {
							if (mode === "boot-use-again") inject();
							// Machine sends queued console bytes just after the state event.
							queueMicrotask(() => m.ask("review-hold").then(observed.resolve, observed.reject));
						}
					};
					globalThis.atRenewBoot = stage === "boot" ? inject : null;
					m.addEventListener("state", watch);
					try {
						const c = await m.compact();
						return { held: await observed.promise, sent, how: c.boot.how, messages: renewMessages.slice() };
					} finally {
						m.removeEventListener("state", watch);
						globalThis.atRenewBoot = null;
					}
				})()`) as { held: boolean; sent: number; how: string; messages: string[] };
				x.note(`${mode}: ${JSON.stringify(result)}`);
				x.eq(result.how, "resumed", mode);
				x.eq(result.sent, mode === "none" ? 0 : mode.endsWith("-again") ? 2 : 1, "test input count");
				if (mode.endsWith("-key")) await t.waitText(new RegExp(`\\nreceived-${100 + i}\\n`));
				if (result.held) mismatches.push(mode);
			}
			x.eq(mismatches, [], "each user action must release the replacement worker's hold");
		},
	},
});
