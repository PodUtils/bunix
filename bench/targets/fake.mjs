// SPDX-License-Identifier: 0BSD
// A target for selftest.mjs only. It answers after a known time, so the test
// knows the correct result. Options: ms (base time), jitter (a part of ms),
// seed, wrong=1 (false output), steal=N (false steal in the first N runs).
import { sleep } from "../lib/host.mjs";
import { random } from "../lib/stats.mjs";

let opened = {};

export class Fake {
	constructor(spec, env) {
		this.spec = spec;
		this.env = env;
		this.distro = spec.distro;
		this.next = random(Number(spec.seed ?? 1));
	}
	static reset() {
		opened = {};
	}
	async identify() {
		return (this.ids = { fake: "1" });
	}
	async prepare() {}
	async openPrepared() {
		opened[this.spec.name] = (opened[this.spec.name] ?? 0) + 1;
	}
	async boot() {
		return { ms: null };
	}
	fakeNoise() {
		return opened[this.spec.name] <= Number(this.spec.steal ?? 0) ? { steal: 0.05, stealTicks: 50 } : { steal: 0, stealTicks: 0 };
	}
	async exec(cmd) {
		const ms = Number(this.spec.ms ?? 5) * this.spec.work * (1 + Number(this.spec.jitter ?? 0.02) * (this.next() - 0.5) * 2);
		await sleep(1);
		return { ms, hostMs: ms, exit: 0, stdout: this.spec.wrong ? "false\n" : `${cmd.length > 0}\n`, stderr: "" };
	}
	async stats() {
		return { footprint: 1, processes: 1, cpuUs: 0, peak: 1, detail: {} };
	}
	async shutdown() {}
	async close() {}
}
