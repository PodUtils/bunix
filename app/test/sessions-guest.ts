// SPDX-License-Identifier: 0BSD
// The Linux of sessions.ts: two numbers, one in memory and one on the disk.

import { CodedError } from "../../mem/src/codes.ts";
import { interrupted, type Snapshot, type Tab } from "./sessions-browser.ts";
import { World } from "./sessions-world.ts";

export class Guest extends EventTarget {
	w: World;
	t: Tab;
	kernel: string;
	mem = 0;
	expected = 0;
	closed = false;
	state = "starting";
	report = { how: "booted" };
	lastImage: Snapshot | null = null;
	ready = Promise.resolve();
	stats = { sessions: 0, quietSince: 0, peakUsed: 100e6, needed: 100e6, fresh: false, saved: false };
	constructor(w: World, t: Tab, kernel: string) { super(); this.w = w; this.t = t; this.kernel = kernel; }
	get b() { return this.w.book(this.t.id); }
	get d() { return this.w.drive(this.t.id); }
	async call(op: string) {
		await this.w.lag();
		if (this.closed || this.t.cut) throw interrupted();
		if (this.w.fails(160)) {
			const kind = this.w.pick(3);
			this.exit(kind === 0 ? "panic" : "halt", [1, 0, 2][kind]!);
			throw interrupted();
		}
		if (this.w.fails(180)) throw new CodedError("worker-failed", op);
	}
	boot() {
		const snap = this.d.snap;
		const use = snap && snap.disk === this.d.disk && snap.kernel === this.kernel;
		this.report = { how: use ? "resumed" : "booted" };
		this.mem = use ? snap.mem : this.d.disk;
		const model = this.b.committed;
		this.expected = use ? model?.mem ?? -1 : this.b.disk;
		this.w.eq("boot disk generation", this.d.disk, this.b.disk);
		this.w.eq(`counter on ${this.report.how}`, this.mem, this.expected);
		if (use) {
			this.w.eq("resumed snapshot disk", snap.disk, this.b.disk);
			this.w.eq("resumed snapshot kernel", model?.kernel, this.kernel);
			const last = this.b.reported;
			if (last && last.disk === this.b.disk && last.kernel === this.kernel && model === null)
				this.w.diff("missing saved generation", last.mem, this.mem);
		}
		this.lastImage = use && model ? { ...model } : null;
		this.state = "running";
		this.stats.saved = this.stats.fresh = !!use;
	}
	/** A parked machine goes on by itself when something needs it. */
	wake() {
		if (this.closed || this.state !== "parked") return;
		this.state = "running";
		this.stats.fresh = false;
		this.dispatchEvent(new CustomEvent("wake", { detail: "event" }));
	}
	edit(disk: boolean) {
		this.wake();
		if (this.closed || this.state !== "running") return;
		this.w.writer(this.t, this.t.id, "guest work");
		// Unique work numbers distinguish histories even after a cold start.
		const n = ++this.w.work;
		this.expected = n;
		this.mem = n;
		this.stats.fresh = false;
		this.stats.quietSince = this.t.host.now();
		if (disk) {
			this.b.disk = n;
			this.d.disk = this.mem;
			this.stats.saved = false;
		}
	}
	write(data: string) { this.edit(data === "disk"); }
	close() { this.closed = true; this.state = "off"; }
	exit(kind: string, code: number) {
		if (this.closed || this.state === "suspended") return;
		// Clean shutdown flushes a disk write and invalidates saved RAM.
		if (kind === "halt") {
			this.d.snap = null;
			this.b.committed = null;
			this.stats.saved = false;
		}
		this.dispatchEvent(new CustomEvent("exit", { detail: { kind, code, reason: "guest exit" } }));
	}
	async exec(p: { args: string[] }) {
		const op = p.args.at(-1)!;
		this.wake();
		await this.call(op);
		if (op === "ready" && this.w.fails(14)) throw new CodedError("guest-silent", op);
		const refused = op === "suspend" && (this.w.failPark || this.w.fails(9));
		if (op === "stop") this.w.clock.later(1, () => this.exit("halt", 0));
		return { stdout: JSON.stringify({ op, ok: !refused, ms: 1, cpus: 1, kernel: this.kernel,
			faults: refused ? [{ step: "park", code: "exit", exit: 1 }] : [] }), stderr: "", exitCode: 0 };
	}
	async sync() {
		await this.call("sync");
		if (this.w.fails(12)) throw new CodedError("disk-full", "sync");
		return true;
	}
	save() {
		this.w.writer(this.t, this.t.id, "install snapshot");
		this.lastImage = { mem: this.expected, disk: this.b.disk, kernel: this.kernel };
		this.b.committed = { ...this.lastImage };
		this.d.snap = { mem: this.mem - Number(this.w.corruptSnapshot), disk: this.d.disk, kernel: this.kernel };
		this.stats.saved = this.stats.fresh = true;
	}
	async freeze() {
		await this.call("park");
		if (this.state !== "running") throw new CodedError("state", this.state);
		if (this.w.fails(16)) throw new CodedError("task-stopped", "park");
		this.state = "freezing";
		try {
			await this.call("write snapshot");
			await this.call("close snapshot");
			if (this.w.fails(14)) throw new CodedError("disk-full", "snapshot");
			this.save();
			this.state = "frozen";
			return { bytes: 64 };
		} catch (e) {
			if (!this.closed) this.state = "running";
			throw e;
		}
	}
	async park() {
		const r = await this.freeze();
		this.state = "parked";
		return r;
	}
	async compact() {
		const freeze = await this.freeze();
		this.state = "suspended";
		await this.resume();
		this.dispatchEvent(new CustomEvent("compaction", { detail: { before: 100e6, after: 10e6 } }));
		return { freeze };
	}
	async suspend() {
		const result = this.state === "parked" ? null : await this.freeze();
		this.state = "suspended";
		return result;
	}
	async resume() {
		await this.call("resume");
		if (this.state === "suspended") this.boot();
		this.state = "running";
	}
	async refresh() { await this.call("refresh"); return { ...this.stats }; }
	saveNow(ms: number) {
		if (this.closed || !["running", "parked"].includes(this.state) || this.w.pick(50) >= ms) return false;
		this.save();
		this.state = "frozen";
		return true;
	}
	goOn() { if (!this.closed && this.state === "frozen") this.state = "running"; }
	addPacks() {}
}
