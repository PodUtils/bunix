// SPDX-License-Identifier: 0BSD
// The runner of setup, with a PC that ends, a line that breaks and a drive
// that is full at each step. What must hold: each piece of work is done, in
// the right order, and nothing that was written is done again.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CodedError } from "../../../mem/src/codes.ts";
import type { Feature, Release, System } from "../../src/release.ts";
import { BASE_SECONDS, Estimate, SECONDS } from "../../src/setup/estimate.ts";
import { Replanned, Runner, type View, type Work } from "../../src/setup/run.ts";
import { newSetup, type SetupRecord } from "../../src/setup/state.ts";

const d = (n: number) => String(n).padStart(64, "0"), feature = (seconds: number): Feature => ({ group: "code", needs: [], packages: ["x"], layer: null, packs: [], bytes: 1e6, space: 3e6, seconds });
const release = { format: 1, system: "debian", systems: { debian: { kernel: d(1), runtime: d(1), image: d(2), packs: [], features: { a: feature(20), b: feature(30) } } as unknown as System }, parts: { [d(1)]: { bytes: 1e6 }, [d(2)]: { bytes: 9e6 } } } as unknown as Release;
const recipe = { format: 1 as const, system: "debian", features: ["a", "b"], settings: { name: "", title: "", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: null, diskGiB: null } };

/** The PC: what is on its drive stays when the power goes, what runs does not. */
class Pc {
	drive = { record: newSetup(recipe), bytes: 0, disk: false, set: false, installed: new Set<string>(), saved: false };
	runs = false;
	log: string[] = [];
	/** Called before each piece of work, with its name. It can throw, or cut the power. */
	at: (what: string) => void = () => {};
	#on = true;
	cut(): void {
		this.#on = false;
	}
	#do(what: string): void {
		if (!this.#on) throw new Error("no power");
		this.log.push(what);
		this.at(what);
		if (!this.#on) throw new Error("no power");
	}
	work(): Work {
		const { drive } = this;
		return {
			load: async (on) => {
				while (drive.bytes < 10) {
					this.#do(`load ${drive.bytes}`);
					drive.bytes++;
					on(drive.bytes * 1e6, 10e6);
				}
			},
			start: async () => {
				if (this.runs) return;
				this.#do("start");
				assert.equal(drive.bytes, 10, "Linux starts only with all parts");
				drive.disk = this.runs = true;
				drive.saved = false;
			},
			settings: async () => { this.#do("settings"); assert.ok(this.runs); drive.set = true; },
			install: async (id, on) => { this.#do(`install ${id}`); assert.ok(this.runs && drive.set); on(0.5); drive.installed.add(id); return [`${id}=1`]; },
			check: async () => { this.#do("check"); assert.ok(this.runs); },
			try: async (id) => { this.#do(`try ${id}`); assert.ok(this.runs && drive.installed.has(id), `${id} is installed`); },
			save: async () => { this.#do("save"); assert.ok(this.runs); drive.saved = true; this.runs = false; },
			reopen: async () => { this.#do("reopen"); const good = drive.saved; this.runs = true; return good; },
			keep: async (s) => { if (!this.#on) throw new Error("no power"); this.at(`keep ${s.state}`); if (!this.#on) throw new Error("no power"); drive.record = structuredClone(s); },
		};
	}
	/** The next visit. */
	again(): Pc {
		const p = new Pc();
		p.drive = this.drive;
		return p;
	}
}

interface Seen { waits: string[]; asked: string[]; parts: number[] }
const view = (seen: Seen, answer: (code: string, feature: string | null) => "again" | "skip" = () => "again"): View => ({
	state() {}, bytes() {}, feature() {}, log() {}, total: (p) => void seen.parts.push(p),
	waits: (f) => { if (f) seen.waits.push(f.code); }, ask: async (f, id) => (seen.asked.push(`${f.code} ${id}`), answer(f.code, id)),
});
const seen = (): Seen => ({ waits: [], asked: [], parts: [] });
const runner = (pc: Pc, v: View, stop = new AbortController()) => new Runner({
	work: pc.work(), view: v, estimate: new Estimate(release, recipe, 1e6, 1), record: pc.drive.record, stop: stop.signal,
	pause: async () => { if (stop.signal.aborted) throw stop.signal.reason; },
});
function whole(pc: Pc): void {
	assert.equal(pc.drive.record.state, "ready");
	assert.deepEqual(Object.keys(pc.drive.record.done), ["a", "b"]);
	assert.ok(pc.runs && pc.drive.saved && pc.drive.set);
}

test("from the first state to the last, in order, each thing once", async () => {
	const pc = new Pc(), s = seen();
	const r = runner(pc, view(s));
	await r.run();
	whole(pc);
	assert.ok(r.resumed);
	assert.deepEqual(pc.log, [...Array.from({ length: 10 }, (_, i) => `load ${i}`), "start", "settings", "install a", "install b", "check", "try a", "try b", "save", "reopen"]);
	assert.deepEqual([...s.parts].sort((a, b) => a - b), s.parts, "the bar never goes back");
	assert.equal(s.parts.at(-1), 1);
});

test("with nothing installed there is no check, and no time for one", async () => {
	const pc = new Pc(), s = seen(), plain = { ...recipe, features: [] };
	pc.drive.record = newSetup(plain);
	const r = new Runner({ ...runner(pc, view(s)).o, record: pc.drive.record, estimate: new Estimate(release, plain, 1e6, 1) });
	await r.run();
	assert.deepEqual(pc.log.filter((l) => !l.startsWith("load")), ["start", "settings", "save", "reopen"]);
	assert.equal(new Estimate(release, plain, 1e6, 1).left({ ...pc.drive.record, state: "settings" }, 1), SECONDS.saving + SECONDS.reopening);
});

test("the power goes at each step, before and after the record", async () => {
	const steps: string[] = [], first = new Pc();
	first.at = (w) => void steps.push(w);
	await runner(first, view(seen())).run();
	for (let i = 0; i < steps.length; i++) {
		let pc = new Pc(), n = 0;
		const stop = new AbortController();
		pc.at = () => { if (n++ === i) { pc.cut(); stop.abort(new Error("the tab is gone")); } };
		await assert.rejects(runner(pc, view(seen()), stop).run(), /tab is gone|no power/, `cut ${i}, ${steps[i]}`);
		assert.notEqual(pc.drive.record.state, "ready", `cut ${i}: ready too early`);
		const { bytes } = pc.drive, had = Object.keys(pc.drive.record.done);
		pc = pc.again();
		await runner(pc, view(seen())).run();
		whole(pc);
		assert.equal(pc.log.filter((l) => l.startsWith("load")).length, 10 - bytes, `cut ${i}: loads only the rest`);
		for (const id of had) assert.ok(!pc.log.includes(`install ${id}`), `cut ${i}: ${id} is installed again`);
	}
});

test("an upgrade takes the files before the programs, also after a cut at each step", async () => {
	const plain = { ...recipe, features: [], packages: undefined }, order = ["start", "settings", "files", "package neovim", "check", "save", "reopen"];
	const go = (pc: Pc, stop = new AbortController()) => {
		const did = (what: string) => (pc.log.push(what), pc.at(what));
		const work = { ...pc.work(), files: async () => (did("files"), ["neovim"]), installPackage: async (name: string) => did(`package ${name}`) };
		return new Runner({ ...runner(pc, view(seen()), stop).o, work }).run();
	};
	const fresh = () => { const pc = new Pc(); pc.drive.record = newSetup(plain, false, "old"); return pc; };
	const first = fresh(), steps: string[] = [];
	first.at = (w) => void steps.push(w);
	await go(first);
	assert.deepEqual(first.log.filter((l) => !l.startsWith("load")), order);
	for (let i = 0; i < steps.length; i++) {
		const pc = fresh(), stop = new AbortController();
		let n = 0;
		pc.at = () => { if (n++ === i) { pc.cut(); stop.abort(new Error("the tab is gone")); } };
		await assert.rejects(go(pc, stop), /tab is gone|no power/, `cut ${i}, ${steps[i]}`);
		const next = pc.again(), { state } = next.drive.record;
		await go(next);
		assert.deepEqual([next.drive.record.state, next.drive.record.recipe.packages], ["ready", ["neovim"]], `cut ${i}, ${steps[i]}`);
		const files = next.log.includes("files");
		assert.equal(files, ["chosen", "loading", "starting", "settings", "files"].includes(state), `cut ${i}: the files, in the state ${state}`);
	}
});

test("a lost line is waited for at each step, and nobody is asked", async () => {
	for (const what of ["load 4", "start", "settings", "install b", "check", "try a", "try b", "save"]) {
		const pc = new Pc(), s = seen();
		let left = 5;
		pc.at = (w) => { if (w === what && left-- > 0) throw new CodedError("content-offline", "no line"); };
		await runner(pc, view(s)).run();
		whole(pc);
		assert.deepEqual([s.waits.length, s.asked.length], [5, 0], what);
	}
});

test("a layer that does not come: after some time the user can go on without its programs", async () => {
	const pc = new Pc(), s = seen(), left: string[][] = [];
	let tries = 0;
	const work: Work = { ...pc.work(), load: async () => { tries++; throw new CodedError("content-offline", "503"); }, optional: () => ["desktop", "browser"], leave: async (ids) => { left.push(ids); throw new Replanned(); } };
	await assert.rejects(new Runner({ ...runner(pc, view(s, () => "skip")).o, work }).run(), Replanned);
	assert.deepEqual([left, s.asked, tries], [[["desktop", "browser"]], ["content-offline desktop+browser"], 9]);
	assert.equal(pc.drive.record.state, "loading", "no disk is made before the new plan");
	// The base image is not optional: setup waits for it, and nobody is asked.
	const stop = new AbortController(), base = seen();
	tries = 0;
	const wait: Work = { ...pc.work(), load: async () => { if (++tries > 30) stop.abort(new Error("enough")); throw new CodedError("content-offline", "503"); }, optional: () => [] };
	await assert.rejects(new Runner({ ...runner(pc, view(base), stop).o, work: wait }).run(), /enough/);
	assert.deepEqual(base.asked, []);
});

test("a full drive asks at once, and goes on where it was", async () => {
	for (const what of ["load 7", "install a", "save", "keep features", "keep ready"]) {
		const pc = new Pc(), s = seen();
		let full = true;
		pc.at = (w) => { if (w === what && full) throw new CodedError("disk-full", "no room"); };
		await runner(pc, view(s, () => (full = false, "again"))).run();
		whole(pc);
		assert.equal(s.asked.length, 1, what);
		assert.equal(pc.log.filter((l) => l === "load 3").length, 1, what);
	}
});

test("a feature that fails can be left out, and Linux is ready without it", async () => {
	const pc = new Pc(), s = seen();
	pc.at = (w) => { if (w === "install a") throw new CodedError("guest-refused", "no such package"); };
	await runner(pc, view(s, (_, id) => (id ? "skip" : "again"))).run();
	assert.equal(pc.drive.record.state, "ready");
	assert.deepEqual([pc.drive.record.left, Object.keys(pc.drive.record.done)], [["a"], ["b"]]);
	assert.equal(pc.log.filter((l) => l === "install a").length, 3, "tried 3 times first");
	assert.deepEqual(s.asked, ["guest-refused a"]);
});

test("Linux stops during an installation: it starts again and goes on", async () => {
	const pc = new Pc();
	let once = true;
	pc.at = (w) => { if (w === "install b" && once) { once = false; pc.runs = false; throw new CodedError("guest-fault", "panic"); } };
	await runner(pc, view(seen())).run();
	whole(pc);
	assert.equal(pc.log.filter((l) => l === "start").length, 2);
	assert.equal(pc.log.filter((l) => l === "install a").length, 1);
});

test("the saved memory is not used: save again, then be content with a start from the disk", async () => {
	const pc = new Pc(), w = pc.work(), r = new Runner({ work: { ...w, reopen: async () => (await w.reopen(), false) }, view: view(seen()), estimate: new Estimate(release, recipe, 1e6, 1), record: pc.drive.record, stop: new AbortController().signal, pause: async () => {} });
	await r.run();
	assert.equal(r.resumed, false);
	assert.equal(pc.log.filter((l) => l === "save").length, 3);
	assert.equal(pc.drive.record.state, "ready");
});

test("the time that is left", () => {
	let now = 0;
	const e = new Estimate(release, recipe, null, 1, () => now), at = (x: Partial<SetupRecord>): SetupRecord => ({ ...newSetup(recipe), ...x });
	assert.equal(e.left(at({ state: "loading" }), 0), null, "nobody measured the line");
	e.loaded(4e6, 10e6);
	now = 1000;
	e.loaded(5e6, 10e6);
	assert.equal(e.rate, null, "one second is not enough");
	now = 2000;
	e.loaded(6e6, 10e6);
	assert.equal(e.rate, 1e6, "bytes from an earlier visit do not count");
	const all = 10 + BASE_SECONDS + 20 + 1 + 30 + 1, end3 = SECONDS.checking + SECONDS.saving + SECONDS.reopening;
	assert.equal(e.left(at({ state: "loading" }), 0.5), all - 5);
	assert.equal(e.left(at({ state: "features", done: { a: [] } }), 0.5), 31 / 2 + end3);
	const end = e.begin("a");
	now += 40_000;
	end();
	assert.equal(e.slow, 2, "this PC is two times slower than the one of the build");
	assert.equal(e.left(at({ state: "saving", done: { a: [], b: [] } }), 0), 28);
});

test("a server that never has a file is a question for the user, a missing line is not", async () => {
	const pc = new Pc(), s = seen();
	let gone = true;
	pc.at = (w) => { if (w === "load 2" && gone) throw new CodedError("content-missing", "404"); };
	await runner(pc, view(s, () => (gone = false, "again"))).run();
	whole(pc);
	assert.equal(s.asked.length, 1);
	assert.equal(s.waits.length, 8);
});

test("settings that Linux refuses: the user hears of it, and can go on", async () => {
	const pc = new Pc(), s = seen(), steps: (string[] | undefined)[] = [];
	pc.at = (w) => { if (w === "settings") throw Object.assign(new CodedError("guest-refused", "settings: language exit 2"), { steps: ["language"] }); };
	const v = view(s, (_, what) => (what === "settings" ? "skip" : "again")), r = runner(pc, { ...v, ask: (f, w) => (steps.push(f.steps), v.ask(f, w)) });
	pc.drive.set = true;
	await r.run();
	assert.equal(pc.drive.record.state, "ready");
	assert.deepEqual([s.asked, steps], [["guest-refused settings"], [["language"]]]);
});

test("a feature that is installed and does not work is a question about that feature", async () => {
	const pc = new Pc(), s = seen();
	pc.at = (w) => { if (w === "try a") throw new CodedError("guest-refused", "try exit 1"); };
	await runner(pc, view(s, (_, id) => (id === "a" ? "skip" : "again"))).run();
	assert.deepEqual([pc.drive.record.state, pc.drive.record.left, pc.drive.record.failed, Object.keys(pc.drive.record.done), s.asked], ["ready", [], ["a"], ["a", "b"], ["guest-refused a"]]);
	assert.equal(pc.log.filter((l) => l === "check").length, 1, "Linux starts only once more");
});

test("a feature whose need was left out is left out too, with no question", async () => {
	const pc = new Pc(), s = seen();
	pc.at = (w) => { if (w === "install a") throw new CodedError("guest-refused", "no such package"); };
	const r = runner(pc, view(s, (_, id) => (id ? "skip" : "again")));
	r.o.needs = (id) => (id === "b" ? ["a"] : []);
	await r.run();
	assert.deepEqual([pc.drive.record.left, pc.drive.record.done, s.asked], [["a", "b"], {}, ["guest-refused a"]]);
});
