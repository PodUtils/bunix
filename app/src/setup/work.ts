// SPDX-License-Identifier: 0BSD
// What the runner (run.ts) asks for, done with a real machine: the parts come
// from the site, a session starts Linux, and the program of the guest does
// the rest. The session belongs to this file while setup works.

import { asError, CodedError, type Code, type Fault } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import type { Content } from "../content.ts";
import type { MachineRecord, Machines } from "../machines.ts";
import { part, type Release, type System } from "../release.ts";
import type { Session, SessionOptions } from "../session.ts";
import { partsFor } from "./catalog.ts";
import { SetupOps } from "./guest.ts";
import { loadParts } from "./load.ts";
import { linuxLocale } from "./locale.ts";
import { hostName } from "./recipe.ts";
import type { Work } from "./run.ts";
import { before, type SetupRecord } from "./state.ts";

export interface WorkOptions {
	machines: Machines;
	content: Content;
	/** The plan: the release that the record names. */
	release: Release;
	record: MachineRecord;
	/** The page makes a session, and shows its terminal later. */
	begin: (record: MachineRecord, release: Release, fresh: boolean, o: Partial<SessionOptions>) => Session;
	makeLoader: () => Worker;
	/** A line for the user who wants to see what Linux says, and one for a report. */
	line: (s: string) => void;
	/** How much of one part is here, 0 to 1, by its role. */
	onPart?: (role: string, part: number, bytes: number) => void;
	/** For the tests: runs after each start. */
	started?: (m: Machine) => Promise<void>;
}

/** Linux must answer in this time after a start. */
const ANSWER_MS = 6 * 60_000;
/** Setup saves the machine itself, at its end. */
const NO_SAVES = { sleepAfter: Infinity, quietHidden: Infinity, quietVisible: Infinity };

export class SetupWork implements Work {
	readonly o: WorkOptions;
	record: MachineRecord;
	session: Session | null = null;
	/** Linux has answered after its last start. */
	#answered: Promise<void> = Promise.resolve();

	constructor(o: WorkOptions) {
		this.o = o;
		this.record = o.record;
	}

	get system(): System {
		return this.o.release.systems[this.record.system]!;
	}
	get #setup(): SetupRecord {
		return this.record.setup!;
	}

	async keep(setup: SetupRecord): Promise<void> {
		// The session writes what it learns about the start into the same record.
		const now = this.session?.record ?? this.record, next: MachineRecord = { ...now, setup };
		this.record = next;
		if (this.session) this.session.record = next;
		await this.o.machines.save(next);
	}

	load(on: (done: number, all: number) => void, stop: AbortSignal): Promise<void> {
		const { content, release, makeLoader, onPart } = this.o, p = this.system;
		return loadParts({
			release, content, stop, on, parts: partsFor(p, this.#setup.recipe.features), makeWorker: makeLoader,
			codec: () => content.bytes(part(release, p.runtime), "codec.wasm"), onPart: (x, done) => onPart?.(x.role, done / x.bytes, x.bytes),
		});
	}

	#open(fresh: boolean, o: Partial<SessionOptions>): Session {
		this.end();
		const s = this.session = this.o.begin(this.record, this.o.release, fresh, { newest: null, cold: true, ...o });
		this.#answered = new Promise<void>((resolve, reject) => {
			const late = setTimeout(() => no("guest-silent", `no answer in ${ANSWER_MS} ms`), ANSWER_MS);
			const no = (code: Code, detail: string) => { clearTimeout(late); reject(new CodedError(code, detail)); };
			s.addEventListener("proven", () => { clearTimeout(late); resolve(); }, { once: true });
			s.addEventListener("fail", (e) => { clearTimeout(late); reject(asError((e as CustomEvent<Fault>).detail)); }, { once: true });
			s.addEventListener("off", (e) => {
				// A session starts Linux again after a fault. Here the runner decides that.
				no((e as CustomEvent<Code>).detail, "Linux ended");
				if (this.session === s) queueMicrotask(() => this.end());
			}, { once: true });
		});
		this.#answered.catch(() => {});
		return s;
	}

	async #start(fresh: boolean, o: Partial<SessionOptions>): Promise<void> {
		const s = this.#open(fresh, o);
		await s.start();
		await this.#answered;
		this.record = s.record;
		if (this.o.started) await this.o.started(s.machine!);
	}

	async start(stop: AbortSignal): Promise<void> {
		stop.throwIfAborted();
		if (this.session?.state === "running") return this.#answered;
		// A disk that is there is opened; only this state may make one.
		await this.#start(before(this.#setup.state, "settings"), { times: NO_SAVES, background: false });
	}

	#ops(): SetupOps {
		const ops = new SetupOps(this.system.agent, () => {
			const m = this.session?.machine;
			if (!m) throw new CodedError("guest-ended", "Linux does not run");
			return m;
		});
		ops.onLine = this.o.line;
		return ops;
	}

	async settings(): Promise<void> {
		const ops = this.#ops(), { settings: s, features } = this.#setup.recipe;
		if (!ops.can("settings")) return this.o.line("This system has no settings that setup can change.");
		await ops.run("settings", [
			"--host", hostName(s.title), "--zone", s.zone, ...(s.name.trim() ? ["--name", s.name.trim()] : []), ...(features.includes("desktop") ? ["--keyboard", s.keyboard] : []),
			// The words of Linux are English without a language of its own, and that needs no more packages.
			"--language", s.language.startsWith("en") ? "C.UTF-8" : linuxLocale(s.language),
		]).catch((e: CodedError) => {
			// A language or a time zone that this Linux does not have is no reason to stop.
			if (e.code !== "guest-refused") throw e;
			this.o.line(`Some settings were not made: ${e.detail}`);
		});
	}

	async install(id: string, on: (part: number) => void): Promise<string[]> {
		const f = this.system.features![id]!;
		if (f.layer || !f.packages.length) return [];
		return (await this.#ops().run("install", f.packages, on)).packages ?? [];
	}

	async check(features: string[]): Promise<void> {
		const ops = this.#ops(), s = this.session!;
		// A clean end and a start from the disk: what does not come back after that would fail at some later visit.
		await s.powerOff();
		await this.#answered.catch(() => {});
		await new Promise<void>((r) => (s.state === "off" || s.state === "gone" ? r() : s.addEventListener("off", () => r(), { once: true })));
		await this.#start(false, { times: NO_SAVES, background: false });
		if (!ops.can("check")) return;
		await ops.run("check", []);
		for (const id of features) {
			const { check } = this.system.features![id]!;
			if (check?.length) await ops.run("try", check);
		}
	}

	async save(): Promise<void> {
		const s = this.session!;
		if (this.system.abilities.includes("save")) await s.sleep();
		else await s.powerOff();
		this.record = s.record;
		this.end();
	}

	async reopen(): Promise<boolean> {
		// The session of a usual visit, but for the kernel: that stays the one of the plan until the user is there.
		await this.#start(false, { cold: false });
		return this.session!.how === "resumed";
	}

	end(): void {
		const s = this.session;
		this.session = null;
		s?.end();
	}
}
