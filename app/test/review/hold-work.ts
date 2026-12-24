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

	progress: { async run(x) {
		const t = await x.first(init);
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must(`systemd-run -q --unit=hold-counter /bin/sh -c 'n=0; while :; do n=$((n+1)); echo "hold-job count $n" >/dev/hvc0; sleep .2; done'`);
		await t.waitFor("workLines.length >= 3");
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.reload();
		x.eq((await t.waitRunning()).how, "resumed", "the counter resumed");
		await t.waitFor("workLines.length >= 6");
		const result = await t.p.evaluate<{ last: number; saved: boolean; ms: number }, undefined>(`(() => {
			const last = workLines.at(-1).n, begin = performance.now();
			const saved = bunix.session.machine.saveNow(2000);
			return { last, saved, ms: Math.round(performance.now() - begin) };
		})()`);
		x.ok(result.saved, "the trial needs a confirmed close");
		x.b.kill("browser");
		await x.b.gone();
		await x.b.close();
		await x.browser();
		const again = await x.tab(init);
		x.eq((await again.waitRunning()).how, "resumed", "return after the confirmed close");
		await again.waitFor("workLines.length > 0");
		const next = await again.p.evaluate<number, undefined>("workLines[0].n");
		x.note(`last visible count ${result.last}, close ${result.ms} ms, first new count ${next}`);
		x.ok(next > result.last, "the returned process repeated output it had already delivered");
	} },
});
