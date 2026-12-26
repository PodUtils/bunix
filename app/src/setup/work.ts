// SPDX-License-Identifier: 0BSD
// What the runner (run.ts) asks for, done with a real machine: the parts come
// from the site, a session starts Linux, and the program of the guest does
// the rest. The session belongs to this file while setup works.

import { asError, CodedError, faultOf, type Code, type Fault } from "../../../mem/src/codes.ts";
import { DiskControl } from "../../../disk/src/control.ts";
import type { MachineStats } from "../../../mem/src/machine.ts";
import type { Content } from "../content.ts";
import { diskRef, setupEnd, type MachineRecord, type Machines } from "../machines.ts";
import { NEW_LOGIN } from "../new-login.ts";
import { part, type Digest, type Release, type System } from "../release.ts";
import { reportRoom, roomOf } from "../room.ts";
import type { Session, SessionOptions } from "../session.ts";
import { goneWith } from "../without.ts";
import { partsFor } from "./catalog.ts";
import { Refusal, SetupOps } from "./guest.ts";
import { LayerFault, loadParts } from "./load.ts";
import { linuxLocale } from "./locale.ts";
import { untilStop } from "./patient.ts";
import { hostName } from "./recipe.ts";
import { Replanned, type Work } from "./run.ts";
import { before, checks, type SetupRecord } from "./state.ts";

/** The first look of the desktop (desktop/feature/look). What the user has chosen there already stays: this step can run again after a cut. */
export const DARK = `f=$(echo ~user)/.config/bunix/look.conf
mkdir -p "\${f%/*}" && { grep -qs '^dark ' "$f" || echo 'dark 1' >>"$f"; }`;

/** The bytes of a package of ours, with the right hash. */
export const packageFile = async (content: Content, r: Release, d: Digest): Promise<Uint8Array> => { const p = part(r, d); return new Uint8Array(await content.bytes(p, p.files[0]!)); };

export interface WorkOptions {
	machines: Machines;
	content: Content;
	/** The plan: the release that the record names. */
	release: Release;
	record: MachineRecord;
	/** The page makes a session, and shows its terminal later. */
	begin: (record: MachineRecord, release: Release, fresh: boolean, o: Partial<SessionOptions>) => Session;
	makeLoader: () => Worker;
	/** The same machine without these features: its disk is not made yet. */
	replan?: (r: MachineRecord, without: string[]) => Promise<MachineRecord>;
	stop?: AbortSignal;
	/** The page is dark, so it has shown the dark desktop: this one opens dark too. */
	dark?: boolean;
	/** A line for the user who wants to see what Linux says, and one for a report. */
	line: (s: string) => void;
	/** The browser takes no more of Linux, and its writes wait. `retry` lets them try again. Null: they go on. */
	full?: (retry: (() => void) | null) => void;
	/** How much of one part is here, 0 to 1, by its role. */
	onPart?: (role: string, part: number, bytes: number) => void;
	/** Bytes of the image that still come while Linux works. `noRoom`: the drive does not take them. */
	rest: (left: number, noRoom: boolean) => void;
	/** Linux waits for a part of its image, and nothing comes. Null: it goes on. */
	waits: (why: Fault | null) => void;
	/** A line for a report. */
	log: (s: string) => void;
	/** The record is on the drive. */
	kept: (r: MachineRecord) => void;
	/** The test of a feature has run and passed. */
	tested: (id: string) => void;
}

/** Linux must answer in this time after a start. */
const ANSWER_MS = 6 * 60_000;
/** Linux waits for its image this long: then a fault of Linux is one of the line, also for some time after it, and then the user hears of it. */
const LATE_MS = 1000, STUCK_MS = 5000, AFTER_MS = 60_000;

export class SetupWork implements Work {
	readonly o: WorkOptions;
	record: MachineRecord;
	session: Session | null = null;
	/** Bytes of each part that were seen on the drive: a second try starts from them, not from zero. */
	#have = new Map<string, number>();
	/** Linux has answered after its last start. */
	#answered: Promise<void> = Promise.resolve();
	/** Linux waits for its image now, and the last time that it did. */
	#stuck = false;
	#stuckAt = -Infinity;
	/** The time for the answer begins again. */
	#again = () => {};
	#cancelAnswer: (() => void) | null = null;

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

	/** The last write makes the machine ready and takes the setup out of its record. A tab that has lost the machine writes nothing (machines.ts). */
	async keep(setup: SetupRecord): Promise<void> {
		const s = this.session, was = this.#setup;
		const advanced = was.state === "settings" && setup.state !== was.state
			|| was.state === "features" && Object.keys(setup.done).some((id) => !Object.hasOwn(was.done, id))
			|| (setup.nextPackage ?? 0) > (was.nextPackage ?? 0)
			|| (setup.nextCommand ?? 0) > (was.nextCommand ?? 0);
		// The disk effects must survive a cut before the record may skip the item.
		if (advanced && !await this.#machine().sync()) throw new CodedError("disk-failed", "the guest disk has not finished writing");
		const change = setup.state === "ready" ? setupEnd({ ...this.record, setup }, Date.now()) : { setup };
		if (s) {
			await s.set(change);
			this.record = s.record;
		} else this.record = await this.o.machines.change(this.record, change);
		this.o.kept(this.record);
	}

	load(on: (done: number, all: number) => void, stop: AbortSignal): Promise<void> {
		const { content, release, makeLoader, onPart } = this.o, p = this.system;
		const parts = partsFor(p, this.#setup.recipe.features);
		const roles = new Map<string, string[]>();
		for (const digest of parts) {
			const { role } = release.parts[digest]!;
			if (!roles.has(role)) roles.set(role, []);
			roles.get(role)!.push(digest);
		}
		return loadParts({
			release, content, stop, on, have: this.#have, parts, makeWorker: makeLoader,
			codec: () => content.bytes(part(release, p.runtime), "codec.wasm"), onPart: (x) => {
				if (!onPart) return;
				const group = roles.get(x.role)!;
				const bytes = group.reduce((n, d) => n + release.parts[d]!.bytes, 0);
				const done = group.reduce((n, d) => n + (this.#have.get(d) ?? 0), 0);
				onPart(x.role, done / bytes, bytes);
			},
		});
	}

	optional(e: unknown): string[] {
		return e instanceof LayerFault ? goneWith(this.o.release, this.system, [e.layer]) : [];
	}

	async leave(features: string[]): Promise<never> {
		this.record = await this.o.replan!(this.record, features);
		throw new Replanned();
	}

	#disk: DiskControl | null = null;

	async #open(fresh: boolean, o: Partial<SessionOptions>, stop: AbortSignal | undefined): Promise<Session> {
		await this.end();
		stop?.throwIfAborted();
		const s = this.session = this.o.begin(this.record, this.o.release, fresh, { newest: null, cold: true, auto: false, background: this.#idle, ...o });
		roomOf(s);
		// Linux waits without a word when the disk cannot be written: the disk says it, and the page must.
		const full = this.o.full, disk = this.#disk = full ? new DiskControl(diskRef(this.record.id)) : null;
		if (full && disk) disk.onReport = (r) => {
			reportRoom(s, r);
			if (r.type === "space" && r.state !== "low") full(r.state === "ok" ? null : () => void disk.retry().catch((e: Error) => this.o.log(e.message)));
		};
		s.addEventListener("stats", (e) => { if (this.session === s) this.#stats((e as CustomEvent<MachineStats>).detail); });
		this.#answered = new Promise<void>((resolve, reject) => {
			let late: ReturnType<typeof setTimeout> | undefined, over = false;
			const end = () => {
				over = true;
				clearTimeout(late);
			};
			const no = (code: Code, detail: string) => { end(); reject(new CodedError(code, detail)); };
			// Ending a session ourselves sends no guest power-off event.
			this.#cancelAnswer = () => no("guest-ended", "setup closed this session");
			this.#again = () => {
				clearTimeout(late);
				if (!over) late = setTimeout(() => no("guest-silent", `no answer in ${ANSWER_MS} ms`), ANSWER_MS);
			};
			this.#again();
			s.addEventListener("proven", () => { end(); resolve(); }, { once: true });
			s.addEventListener("fail", (e) => { end(); reject(asError((e as CustomEvent<Fault>).detail)); }, { once: true });
			s.addEventListener("off", (e) => {
				// A session starts Linux again after a fault. Here the runner decides that.
				no((e as CustomEvent<Code>).detail, "Linux ended");
				if (this.session === s) queueMicrotask(() => void this.end());
			}, { once: true });
		});
		this.#answered.catch(() => {});
		return s;
	}

	async #start(fresh: boolean, o: Partial<SessionOptions> = {}, stop = this.o.stop): Promise<void> {
		const s = await this.#open(fresh, o, stop);
		stop?.throwIfAborted();
		try {
			await this.#lined(Promise.all([s.start(), this.#answered]));
		} catch (e) {
			// A running guest may never have answered. Retry with a new session.
			if (this.session === s) await this.end();
			throw e;
		}
		stop?.throwIfAborted();
		this.record = s.record;
	}

	async start(stop: AbortSignal): Promise<void> {
		stop.throwIfAborted();
		if (this.session?.state === "running") return this.#lined(this.#answered);
		// A disk that is there is opened; only this state may make one.
		await this.#start(before(this.#setup.state, "settings"), {}, stop);
	}

	/** The programs of the user come before the rest of the image: the user waits for them. */
	get #idle(): boolean {
		const { recipe, state } = this.#setup;
		return !checks(recipe) || before("packages", state);
	}

	#stats(x: MachineStats): void {
		const i = x.image, all = part(this.o.release, this.system.image).bytes, here = x.offline || !i?.total ? 1 : i.chunks / i.total;
		if (!i) return;
		this.o.onPart?.("image", here, all);
		this.o.rest(Math.round((1 - here) * all), !!i.noRoom);
		const stuck = i.stuckMs > STUCK_MS;
		if (i.stuckMs > LATE_MS) this.#stuckAt = performance.now();
		if (stuck) this.#again();
		if (stuck === this.#stuck) return;
		this.#stuck = stuck;
		this.o.waits(stuck ? { code: "content-offline", detail: "Linux waits for its image" } : null);
	}

	/** Work in Linux. What fails because a part of the image did not come is a fault of the line: it passes by itself, and nobody is asked. A clear answer of Linux is none of these. */
	async #lined<T>(work: Promise<T>): Promise<T> {
		return work.catch((e: unknown) => {
			if (e instanceof Refusal || performance.now() - this.#stuckAt > AFTER_MS) throw e;
			throw new CodedError("content-offline", `Linux waited for its image: ${faultOf(e).detail}`, { cause: e });
		});
	}

	#machine() {
		const m = this.session?.machine;
		if (!m) throw new CodedError("guest-ended", "Linux does not run");
		return m;
	}

	#ops(): SetupOps {
		const ops = new SetupOps(this.system.agent, () => this.#machine());
		ops.onLine = this.o.line;
		return ops;
	}

	async settings(): Promise<void> {
		const ops = this.#ops(), { settings: s, features } = this.#setup.recipe;
		if (!ops.can("settings")) return this.o.line("This system has no settings that setup can change.");
		await this.#lined(ops.run("settings", [
			"--host", hostName(s.title), "--zone", s.zone, ...(s.name.trim() ? ["--name", s.name.trim()] : []), ...(features.includes("desktop") ? ["--keyboard", s.keyboard] : []),
			// The words of Linux are English without a language of its own, and that needs no more packages.
			"--language", this.system.english || s.language.startsWith("en") ? "C.UTF-8" : linuxLocale(s.language),
		]));
		if (!checks(this.#setup.recipe)) await this.#lined(this.#newLogin());
	}

	/** The shell at the console can be older than the settings, and then it shows the old name for ever. It ends here, and the system logs the user in again on an empty screen. */
	async #newLogin(): Promise<void> {
		const { exitCode, stderr } = await this.#machine().exec({ file: "/bin/sh", args: ["-c", NEW_LOGIN], timeout: 90_000 });
		if (exitCode !== 0) throw new CodedError("guest-refused", `the console did not get a new login: ${exitCode} ${stderr}`);
	}

	async install(id: string, on: (part: number) => void): Promise<string[]> {
		const f = this.system.features![id]!, there = this.system.layered?.includes(id) || f.layer || !f.packages.length;
		const got = there ? [] : await this.#lined(this.#ops().install(f, (d) => packageFile(this.o.content, this.o.release, d), on));
		if (f.on) await this.#lined(this.#ops().order(f.on));
		if (id === "desktop" && this.o.dark) {
			const { exitCode, stderr } = await this.#machine().exec({ file: "/bin/sh", args: ["-c", DARK], user: "user", timeout: 30_000 });
			if (exitCode !== 0) this.o.log(`setup: the desktop stays light: ${exitCode} ${stderr}`);
		}
		return got;
	}

	async installPackage(...names: string[]): Promise<void> {
		await this.#lined(this.#ops().run("install", names));
	}

	command(line: string): Promise<void> {
		return this.#ops().command(line);
	}

	async check(): Promise<void> {
		const ops = this.#ops(), s = this.session!, t = [performance.now()], lap = () => t.push(performance.now());
		// A clean end and a start from the disk: what does not come back after that would fail at some later visit.
		await s.powerOff();
		await this.#answered.catch(() => {});
		const stop = this.o.stop;
		stop?.throwIfAborted();
		const off = new Promise<void>((resolve) => {
			if (s.state === "off" || s.state === "gone") resolve();
			else s.addEventListener("off", () => resolve(), { once: true, signal: stop });
		});
		await (stop ? untilStop(stop, off) : off);
		lap();
		await this.#start(false);
		lap();
		if (ops.can("check")) await this.#lined(ops.run("check", []));
		lap();
		this.o.log(`setup: check: ${["the end", "the start", "the look at the packages"].map((what, i) => `${what} ${((t[i + 1]! - t[i]!) / 1000).toFixed(1)} s`).join(", ")}`);
	}

	async try(id: string): Promise<void> {
		const { check } = this.system.features![id]!, ops = this.#ops();
		if (!check?.length || !ops.can("try")) return this.o.line(`${id}: not tested, because ${check?.length ? "this system has no way to do it" : "it has no test"}.`);
		await this.#lined(ops.run("try", check));
		this.o.tested(id);
	}

	async save(): Promise<void> {
		const s = this.session!;
		// A program that waits for a part of the image cannot be saved.
		await this.#lined(this.system.abilities.includes("save") ? s.sleep() : s.powerOff());
		await this.end();
	}

	async reopen(): Promise<boolean> {
		// The session of a usual visit, but for the kernel: that stays the one of the plan until the user is there.
		await this.#start(false, { cold: false, auto: true, background: true });
		return this.session!.how === "resumed";
	}

	/** Setup is over. The session belongs to the page now: when Linux ends, it starts again by itself. */
	over(): void {
		this.session = null;
		this.#disk?.close();
		this.#disk = null;
	}

	/** It resolves when no write of the session is on its way. */
	async end(): Promise<void> {
		const s = this.session;
		this.session = null;
		if (this.#stuck) this.o.waits(null);
		this.#stuck = false;
		this.#cancelAnswer?.();
		this.#cancelAnswer = null;
		this.#disk?.close();
		this.#disk = null;
		if (!s) return;
		await s.end();
		this.record = s.record;
	}
}
