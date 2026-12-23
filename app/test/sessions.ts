// SPDX-License-Identifier: 0BSD
// Random lives of a machine in several tabs: hand-over, erase, frozen and
// closed tabs, full drives, new releases, cuts. The same seed gives the same
// case. A line for each case that failed, then the sum.
//
//   node app/test/sessions.ts [SECONDS] [FIRST_SEED]
//
// PLANT=1..4 breaks the memory in a save, the locks, the record of a machine,
// or the end of a lock: then each case must fail. Exit codes: 0 all passed, 1 not.

import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { CodedError } from "../../mem/src/codes.ts";
import { KeptError } from "../src/claim.ts";
import { digestOf, onImage } from "../src/release.ts";
import { type Difference, errorText, owner, plant, primary, type Request, type Result } from "./sessions-browser.ts";
import { World } from "./sessions-world.ts";
import { release } from "./unit/fakes.ts";

class Cases extends World {
	async run() {
		this.install();
		await this.step("load releases", async () => {
			this.one = await release();
			this.two = await release({ kernel: "kernel 2" });
		});
		let t = this.tab();
		this.dropRecord = plant === 3;
		await this.step("create and start", () => this.open(t, false, true));
		await this.step("list machines", () => this.catalogue());
		const command = async (label: string, fn: () => unknown) => this.step(`${label} [tab ${t.n}]`, () => owner.run(t, fn));
		await command("type disk command", () => t.session!.write("disk"));
		await command("edit in memory", () => t.vm!.edit(false));
		this.corruptSnapshot = plant === 1;
		await command("renew worker", () => t.session!.keep("renew"));
		this.locks.doubleGrant = plant === 2;
		const contender = this.tab();
		await this.step("open occupied machine", async () => {
			const got = await this.open(contender);
			this.eq("ifAvailable on occupied machine", got, false);
		});
		this.locks.leak = plant === 4;
		await command("close", () => this.close(t));
		await this.step("all tabs gone", () => this.eq("locks retained", this.locks.held.size, 0));
		t = this.tab();
		await command("reopen snapshot", () => this.open(t));
		await command("hide and let the save timer run", () => { t.host.show(false); t.host.tick(8000); });
		this.eq("quiet hidden session", t.session!.state, "asleep");
		await command("show", () => t.host.show(true));
		this.eq("visible session", t.session!.state, "running");
		await command("site release and guest reboot", () => {
			this.newest = this.two.release;
			t.session!.o.newest = this.newest;
			this.failTrial = true;
			t.vm!.exit("halt", 2);
		});
		await command("check rollback", async () => {
			const r = await t.files.get(t.id);
			this.eq("restored kernel", t.vm?.kernel, this.one.release.systems.test!.kernel);
			this.eq("rollback record", r?.release, this.one.name);
			this.eq("refused release", r?.refused, await digestOf(new TextEncoder().encode(JSON.stringify(onImage(this.two.release, this.one.release, "test")))));
			this.eq("finished trial", r?.previous, null);
		});
		await command("beforeunload and bfcache return", () => {
			this.lastSave(t);
			t.frozen = true;
			this.clock.later(20, () => { this.thaw(t); t.vm?.goOn(); }, contender);
		});
		await command("frozen owner loses lock and returns", async () => {
			const old = t, next = this.tab();
			old.frozen = true;
			this.clock.later(2000, () => this.thaw(old), next);
			await this.open(next, true);
			t = next;
		});
		const copy = this.tab((this.copyNumber++).toString(16).padStart(32, "0"));
		await this.step("import beside original", () => this.open(copy, false, true, { machine: primary, saved: t.host.now() }));
		await this.step("erase imported machine", () => owner.run(copy, () => this.erase(copy)));
		await this.step("reopen catalogue after erase", () => this.catalogue());

		const choices = ["type", "memory", "keep", "renew", "sleep", "wake", "hide", "show", "clock",
			"handover", "refuse park", "close", "beforeunload", "off", "reboot", "panic", "cut",
			"race exit", "race close", "race cut", "restart", "bfcache", "race claim", "cut erase"];
		for (let i = 0; i < 65; i++) {
			if (!t.session || t.ended) {
				t = this.tab();
				await command("visit", async () => {
					// The tab before can still wait for its last write.
					for (let n = 0; n < 200 && !(await this.open(t)) && !t.cut; n++) await this.lag();
					if (!t.session) {
						const l = (m: Map<string, Request[]>) => [...m].filter(([, x]) => x.length).map(([n, x]) => `${n}: ${x.map((r) => `tab ${r.tab?.n}${r.shared ? " shared" : ""}`)}`);
						const rec = await this.machines().get(primary).catch((e: Error) => e.message);
						throw Error(`no visit gets the machine; held ${l(this.locks.all).join("; ")}; waiting ${l(this.locks.queue).join("; ")}; tabs ${this.tabs.map((x) => `${x.n}${x.cut ? "c" : ""}${x.ended ? "e" : ""}${x.gone ? "g" : ""}${x.claim ? (x.claim.held ? "H" : "h") : ""}:${x.session?.state ?? "-"}`).join(" ")}; record ${JSON.stringify(rec && typeof rec === "object" ? { state: rec.state } : rec)}`);
					}
				});
			}
			const s = t.session!, v = t.vm;
			if (s.state === "failed" || s.state === "off") {
				await command("start again", () => s.start());
				continue;
			}
			const action = choices[this.pick(choices.length)]!;
			this.chaos = true;
			try {
				await command(action, async () => {
					const old = t;
					const ask = async () => {
						const next = this.tab();
						try {
							await this.open(next, true);
						} catch (e) {
							if (!(e instanceof KeptError)) throw e;
						}
						t = next.claim?.held ? next : old;
					};
					switch (action) {
						case "type": if (s.state === "running") s.write("disk"); break;
						case "memory": if (v && ["running", "parked"].includes(v.state)) v.edit(false); break;
						case "keep": await s.keep(); break;
						case "renew": await s.keep("renew"); break;
						case "sleep": await s.sleep(); break;
						case "wake": await s.wake(); break;
						case "hide": t.host.show(false); t.host.tick(6000); break;
						case "show": t.host.show(true); break;
						case "clock": t.host.time += this.pick(240001) - 120000; t.host.tick(2000); break;
						case "handover": await ask(); break;
						case "refuse park":
							if (s.state === "running") v?.edit(false);
							this.failPark = true;
							try { await ask(); } finally { this.failPark = false; }
							break;
						case "close": this.close(t); break;
						case "beforeunload": this.close(t, true); break;
						case "off": await s.powerOff(); break;
						case "reboot": v?.exit("halt", 2); break;
						case "panic": v?.exit("panic", 1); break;
						case "restart": await s.restart(); break;
						case "cut": this.cut(); break;
						case "bfcache":
							this.lastSave(t);
							t.frozen = true;
							this.clock.later(20, () => { this.thaw(old); old.vm?.goOn(); }, contender);
							break;
						case "race exit":
						case "race close":
						case "race cut": {
							const kind = this.pick(3);
							this.clock.later(this.pick(28), () => {
								if (action === "race close") this.close(old);
								else if (action === "race cut") this.cut();
								else v?.exit(kind === 0 ? "panic" : "halt", [1, 0, 2][kind]!);
							});
							if (this.pick(2)) await s.keep("renew");
							else await s.restart(384);
							break;
						}
						case "race claim": {
							const third = this.tab(), second = this.tab();
							const both = await Promise.allSettled([this.open(second, true), this.open(third, true)]);
							t = [third, second, old].find((x) => x.claim?.held && x.session) ?? third;
							// A tab that cannot save says no, and keeps the machine.
							for (const x of both) if (x.status === "rejected" && !(x.reason instanceof KeptError)) throw x.reason;
							break;
						}
						case "cut erase": {
							const id = (this.copyNumber++).toString(16).padStart(32, "0");
							const sibling = this.tab(id);
							try {
								await this.open(sibling, false, true, { machine: primary, saved: t.host.now() });
								this.clock.later(this.pick(120), () => this.cut());
								await owner.run(sibling, () => this.erase(sibling));
							} finally { this.close(sibling); }
							break;
						}
					}
				});
			} catch (e) {
				if (this.first || !(e instanceof CodedError) ||
					!["state", "guest-ended", "disk-full", "guest-silent", "guest-refused", "task-stopped", "worker-failed"].includes(e.code)) throw e;
			} finally { this.chaos = false; }
			await this.step("recover and inspect", async () => {
				await this.sweep();
				await this.catalogue();
				for (const tab of this.tabs) if (tab.vm && !tab.vm.closed) {
					this.writer(tab, tab.id, "live worker");
					this.eq("live counter", tab.vm.mem, tab.vm.expected);
				}
			});
		}
		await this.step("end all tabs", () => { for (const tab of this.tabs) this.close(tab); });
		await this.step("retry ended sessions and inspect locks", async () => {
			for (const tab of this.tabs) await tab.session?.start();
			this.eq("remaining locks", this.locks.held.size, 0);
			this.eq("queued lock requests", [...this.locks.queue.values()].flat().length, 0);
			await this.catalogue();
		});
	}
}

async function oneCase(seed: number): Promise<Result | null> {
	return new Promise(resolve => {
		const steps: string[] = [];
		const worker = new Worker(new URL(import.meta.url), { workerData: seed });
		let finished = false;
		const finish = (difference: Difference | null) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			void worker.terminate().then(() => resolve(difference ? { seed, steps, firstDifference: difference } : null));
		};
		const timeout = () => finish({ where: steps.at(-1) ?? "worker startup", expected: "settled within 10 s", actual: "timeout" });
		const timer = setTimeout(timeout, 10_000);
		worker.on("message", msg => {
			if ("step" in msg) { steps.push(msg.step); timer.refresh(); }
			else finish(msg.difference);
		});
		worker.on("error", e => finish({ where: steps.at(-1) ?? "worker", expected: "completed case", actual: errorText(e) }));
		worker.on("exit", code => finish({ where: "worker exit", expected: "case result", actual: code }));
	});
}

if (isMainThread) {
	const seconds = Number(process.argv[2] ?? 10), first = Number(process.argv[3] ?? 1);
	if (!Number.isFinite(seconds) || seconds < 0 || !Number.isSafeInteger(first) ||
		first < 0 || first > 0xffffffff || !Number.isInteger(plant) || plant < 0 || plant > 4) {
		throw Error("usage: node sessions.ts [nonnegative seconds] [uint32 first seed], PLANT=0..4");
	}
	const end = performance.now() + seconds * 1000;
	let cases = 0, failed = 0;
	do {
		const result = await oneCase((first + cases++) >>> 0);
		if (result) { failed++; console.log(JSON.stringify(result)); }
	} while (performance.now() < end);
	console.log(JSON.stringify({ firstSeed: first, cases, passed: cases - failed, failed, plant }));
	process.exitCode = failed ? 1 : 0;
} else {
	const w = new Cases(Number(workerData));
	try { await w.run(); }
	catch (e) { w.first ??= { where: w.trace.at(-1) ?? "startup", expected: "completed operation", actual: errorText(e) }; }
	parentPort!.postMessage({ difference: w.first ?? null });
}
