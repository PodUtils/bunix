// SPDX-License-Identifier: 0BSD
// The saves of a machine that runs (session.ts). A quiet guest is saved and
// then stands still until something needs it (mem/, Machine.park). So a tab
// that ends without a word comes back with its programs, because nothing has
// written to the disk after the save. mem/src/plan.ts says when.

import { CodedError, faultOf, type Code } from "../../mem/src/codes.ts";
import type { Machine, MachineStats } from "../../mem/src/machine.ts";
import { SavePlan, type AllowsSave, type SaveTimes, type Step } from "../../mem/src/plan.ts";
import type { GuestOps } from "./guest-ops.ts";
import type { Host } from "./host.ts";
import type { SessionState } from "./session-options.ts";

/** ms between two orders to the guest to write all that it has. */
const CHECK_MS = 5 * 60_000;
/** ms between two looks at a machine that has a save. */
const LOOK_MS = 2000;
/** After this time a guest looks at its network again: the PC slept, or it is in another place. */
const LONG_PARK = 5 * 60_000, SETTLE_MS = 3000;

const NO_FAULT: Code[] = ["save-cancelled", "guest-works"];

function canSaveRunning(error: unknown): boolean {
	const { code, detail } = faultOf(error);
	return code === "guest-works" || (code === "save-cancelled" && detail === "network");
}

/** What it needs of the session. */
export interface Saved {
	readonly host: Host;
	readonly machine: Machine | null;
	readonly state: SessionState;
	readonly ops: GuestOps;
	/** One operation on the machine at a time. */
	serial<T>(fn: () => Promise<T>): Promise<T>;
	log(line: string): void;
}

export class Saver {
	readonly #s: Saved;
	readonly #plan: SavePlan;
	#hiddenSince: number;
	#typedAt = 0;
	#input = 0;
	#savedInput = 0;
	#checkedAt = -Infinity;
	#parkedAt = 0;
	#networkDue: Machine | null = null;
	/** The last look, and whether there is a save since the start. Until then a short quiet moment counts. */
	#lookedAt = -Infinity;
	#saved = false;
	#restored = false;
	#looking = false;
	#frames: number | undefined;
	#framesAt = -Infinity;
	#held = 0;

	constructor(s: Saved, times?: Partial<SaveTimes>) {
		this.#s = s;
		this.#plan = new SavePlan(times);
		this.#hiddenSince = s.host.view.hidden ? s.host.now() : 0;
	}

	/** Another worker, or another start of the guest. The first save comes at the first quiet moment, and it writes what the guest has by itself. */
	started(): void {
		this.#networkDue = null;
		this.#frames = undefined;
		this.#framesAt = -Infinity;
		this.#checkedAt = this.#s.host.now();
		this.#saved = false;
		this.#restored = this.#s.machine?.report?.how === "resumed";
	}
	typed(): void {
		this.#input++;
		this.#typedAt = this.#s.host.now();
	}
	/** Input since the last completed save that covered it. */
	get unsavedInput(): boolean {
		return this.#input !== this.#savedInput;
	}
	/** The user typed in this session. */
	get used(): boolean {
		return this.#typedAt > 0;
	}

	/** `work` needs the worker of the machine until its end, as a file that is written. A save of the memory can end the worker: the one that runs ends first, and no other one begins. */
	async during<T>(work: () => Promise<T>): Promise<T> {
		this.#held++;
		try {
			await this.#s.serial(async () => {}).catch(() => {});
			return await work();
		} finally {
			this.#held--;
		}
	}

	look(hidden: boolean): void {
		const { host, machine: m, state } = this.#s;
		this.#hiddenSince = hidden ? host.now() : 0;
		// The tab can end now without another word. A good save stays good only while nothing writes to the disk. Just after a return there are
		// no numbers yet: the save that Linux came from is good then, and a sync would end that.
		if (hidden && m && state === "running" && m.state !== "parked" && (this.unsavedInput || m.stats && !m.stats.saved)) void m.sync().catch(() => {});
	}

	/** What to do now. It saves the machine; the session puts it to sleep, if that is the result. */
	async watch(allows?: AllowsSave): Promise<"sleep" | null> {
		const { machine: m, state, host } = this.#s;
		// One look at a time, with the save that comes of it.
		if (!m || this.#looking || this.#held || state !== "running" || !["running", "parked"].includes(m.state) || m.ending) return null;
		if (this.#saved && m.state === "parked" && !this.unsavedInput && host.now() - this.#lookedAt < LOOK_MS) return null;
		this.#lookedAt = host.now();
		this.#looking = true;
		try {
			const input = this.#input, s = await m.refresh().catch(() => null) as MachineStats | null, now = host.now();
			if (!s || this.#held || input !== this.#input || this.#s.machine !== m || this.#s.state !== "running") return null;
			if (s.frames !== this.#frames) {
				if (this.#frames !== undefined || s.frames > 0) this.#framesAt = now;
				this.#frames = s.frames;
			}
			const quietFor = this.#plan.t.quietFirst;
			const linkQuiet = now - this.#framesAt >= quietFor && (s.networkSince == null ||
				Number.isFinite(s.frames) && s.quietSince != null && now - s.quietSince >= quietFor);
			// A restored guest can write before the first key or quiet sample.
			const staleReturn = this.#restored && !!s.guest && input === this.#savedInput && s.saved === false;
			const stalePark = this.#saved && s.saved === false && !s.fresh;
			const staleInput = (input > 0 || stalePark) && input === this.#savedInput && s.saved === false;
			const step = this.#plan.next({ now, hiddenSince: this.#hiddenSince, typedAt: this.#typedAt, pendingInput: this.unsavedInput, staleInput, staleReturn, linkQuiet, stats: s }, allows);
			if (step === "sleep") return step;
			if (!step) return null;
			try {
				// A live job or a late frame can invalidate an idle sample at a checkpoint deadline.
				const duePark = step === "park" && (this.#plan.periodicDue(this.#typedAt) ||
					this.unsavedInput && now - this.#typedAt >= this.#plan.t.quietVisible);
				const checkJobs = step === "keep" && (allows?.("park") ?? true) && (this.unsavedInput || stalePark || staleReturn) &&
					linkQuiet && (s.jobs === undefined || s.jobs?.length === 0);
				if (duePark || checkJobs) {
					try {
						await this.keep("park", allows, s.frames);
						return null;
					} catch (e) {
						if (!canSaveRunning(e) || allows && !allows("keep")) throw e;
					}
					if ((await m.refresh()).sessions || this.#held || input !== this.#input || this.#s.machine !== m) return null;
				}
				await this.keep(duePark ? "keep" : step, allows, s.frames);
			} catch (e) {
				this.#s.log(`${step}: ${(e as Error).message}`);
			}
			return null;
		} finally {
			this.#looking = false;
		}
	}

	/** Save the machine. With "park" it then stands still until something needs it. The result is the bytes that it wrote. */
	keep(step: Exclude<Step, "sleep" | null> = "park", allows?: AllowsSave, idleFrames?: number): Promise<number> {
		return this.#s.serial(async () => {
			const { machine: m, state, host, ops } = this.#s, t0 = host.now();
			if (!m || state !== "running") throw new CodedError("state", state);
			if (m.state === "parked") return 0;
			try {
				// It costs time and wakes programs, so not before each save.
				if (t0 - this.#checkedAt > CHECK_MS || this.#hiddenSince > this.#checkedAt) {
					await ops.checkpoint();
					this.#checkedAt = host.now();
				}
				// The page ends: that save is the last one. A new worker now would write to the disk after it.
				if (m.ending) throw new CodedError("save-cancelled", "the page ends");
				if (allows && !allows(step)) throw new CodedError("save-cancelled", "the operation is disabled");
				const input = this.#input;
				const { bytes } = step === "renew" ? (await m.compact()).freeze : step === "park" ? await m.park({ idleFrames }) : await m.freeze();
				if (step === "park") this.#parkedAt = host.now();
				if (step === "keep") await m.resume();
				if (this.#s.machine === m) {
					this.#savedInput = input;
					this.#restored = false;
				}
				this.#plan.wrote(bytes, step);
				this.#saved = step === "park";
				this.#s.log(`saved (${step}): ${(bytes / 1e6).toFixed(0)} MB in ${host.now() - t0} ms`);
				return bytes;
			} catch (e) {
				// Something needed the guest during the save, or it has work that must go on. That is no fault, and the next quiet moment is soon.
				if (!NO_FAULT.includes(faultOf(e).code)) this.#plan.wrote(null);
				throw e;
			}
		});
	}

	/** A parked guest goes on. */
	woke(m: Machine, why: string): void {
		const { host, log } = this.#s, ms = host.now() - this.#parkedAt;
		if (this.#networkDue === m) return this.#checkNetwork(m);
		if (ms < LONG_PARK) return;
		log(`goes on after ${Math.round(ms / 60_000)} minutes: ${why}`);
		const once = host.every(SETTLE_MS, () => {
			once();
			if (this.#s.machine !== m) return;
			this.#networkDue = m;
			this.#checkNetwork(m);
		});
	}

	#checkNetwork(m: Machine): void {
		void this.#s.serial(async () => {
			// A save ahead of this check can have parked the guest again.
			if (this.#networkDue !== m || this.#s.machine !== m || this.#s.state !== "running" || m.state !== "running" || m.ending) return;
			this.#networkDue = null;
			await this.#s.ops.resume();
		}).catch((e) => this.#s.log((e as Error).message));
	}

	/**
	 * Save the machine so that the next visit goes on from here. It resolves
	 * when nothing has written to the disk for `calm` ms after the save. A guest
	 * that writes all the time makes it reject after `tries` saves.
	 */
	async secure(calm = 1500, tries = 5): Promise<void> {
		for (let i = 0; i < tries; i++) {
			// A guest with work of the user is saved too, but it goes on.
			try {
				await this.keep().catch((e) => {
					if (!canSaveRunning(e)) throw e;
					return this.keep("keep");
				});
			} catch (e) {
				if (!NO_FAULT.includes(faultOf(e).code)) throw e;
			}
			await new Promise((r) => setTimeout(r, calm));
			const { machine: m, state } = this.#s;
			if (!m) throw new CodedError("state", state);
			if ((await m.refresh()).saved && this.#s.machine === m && !this.unsavedInput) return;
		}
		throw new CodedError("snapshot-old", `the input or disk changed during ${tries} saves`);
	}
}
