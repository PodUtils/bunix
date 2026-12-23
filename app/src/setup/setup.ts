// SPDX-License-Identifier: 0BSD
// Setup as the page sees it: it opens the wizard, makes the machine from the
// recipe, runs the installation, goes on with one that was cut, and hands
// the finished machine to the page.

import { newId } from "../../../disk/src/machine.ts";
import { faultOf, type Fault } from "../../../mem/src/codes.ts";
import { freeSpace, type Problem } from "../checks.ts";
import { Claim } from "../claim.ts";
import type { Content } from "../content.ts";
import type { App } from "../main.ts";
import { lockName, type MachineRecord } from "../machines.ts";
import { part, type Digest, type Named, type Release } from "../release.ts";
import { scene } from "../scene.ts";
import { getNote, onFiles, setNote } from "../store.ts";
import { ask, el, show } from "../ui.ts";
import { size } from "../words.ts";
import { costOf, machineName, partsFor } from "./catalog.ts";
import { Estimate } from "./estimate.ts";
import { guessKeyboard, fullTag, zones, type Keys } from "./locale.ts";
import { lineSpeed } from "./measure.ts";
import { Progress } from "./progress.ts";
import { memorySizes, parseRecipe, PLAIN, type Recipe, type Settings } from "./recipe.ts";
import { Runner, stopped, type Answer, type View } from "./run.ts";
import { newSetup } from "./state.ts";
import { featureWords, text } from "./words.ts";
import { Wizard, type Pc } from "./wizard.ts";
import { SetupWork } from "./work.ts";

interface Nav {
	keyboard?: { getLayoutMap?(): Promise<Keys> };
	deviceMemory?: number;
	connection?: { saveData?: boolean };
	userAgentData?: { platform?: string };
	wakeLock?: { request(k: "screen"): Promise<{ release(): Promise<void> }> };
}
const nav = navigator as unknown as Nav;

/** The lock of a tab that makes a new setup. */
const MAKING = "bunix-new-setup";

/** The parts of a release that are in this browser already. One that nobody can look at now, because a machine uses it, counts as missing. */
async function partsHere(r: Release, content: Content, base: string): Promise<Set<Digest>> {
	const out = new Set<Digest>(), all = Object.keys(r.parts).map((d) => part(r, d)), image = (p: Named) => p.role === "image" || p.role === "layer";
	for (const p of all.filter((x) => !image(x))) if (await content.has(p).catch(() => false)) out.add(p.digest);
	const runtime = all.find((p) => p.role === "runtime");
	// Without the runtime nothing of the release was ever used here.
	if (!runtime || !out.has(runtime.digest)) return out;
	const codec = await content.bytes(runtime, "codec.wasm");
	for (const p of all.filter(image)) {
		if (await onFiles(base, { t: "has", image: p, codec }).catch(() => false)) out.add(p.digest);
	}
	return out;
}

/** Resolves after `ms`, or when the browser says that the line is back. */
function pause(ms: number, stop: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const end = () => {
			clearTimeout(t);
			removeEventListener("online", end);
			stop.removeEventListener("abort", end);
			if (stop.aborted) reject(stop.reason as Error);
			else resolve();
		};
		const t = setTimeout(end, ms);
		addEventListener("online", end);
		stop.addEventListener("abort", end);
	});
}

export class Setup {
	readonly app: App;
	/** Told of each count of bytes. For the tests. */
	onBytes: (done: number) => void = () => {};
	/** Setup has the page and the machine: the page shows neither. */
	busy = false;
	#stop: AbortController | null = null;
	#work: SetupWork | null = null;
	/** The end of the present run, also of one that was stopped. */
	#ended: Promise<void> = Promise.resolve();
	#rate: number | null = null;

	constructor(app: App) {
		this.app = app;
	}

	async #pc(warnings: Problem[], free: number | null): Promise<Pc> {
		const keys = await nav.keyboard?.getLayoutMap?.().catch(() => null) ?? null, language = fullTag(navigator.language), platform = nav.userAgentData?.platform ?? "";
		const settings: Settings = { ...PLAIN, language, keyboard: guessKeyboard(language, keys), zone: zones().own };
		return {
			browser: `${this.app.browser.name} ${this.app.browser.version}`, os: /^(Windows|macOS|Chrome OS)$/.test(platform) ? platform : "", memoryGiB: nav.deviceMemory ?? null, free, here: new Set(), rate: this.#rate, slow: 1,
			saver: !!nav.connection?.saveData, languages: navigator.languages, warnings, settings,
		};
	}

	/** Show the wizard. */
	async open(release: Release, warnings: Problem[], free: number | null): Promise<void> {
		const pc = await this.#pc(warnings, free), draft = parseRecipe(getNote("setup"), pc.settings), { content } = this.app;
		pc.here = await partsHere(release, content, this.app.base);
		const w = new Wizard(el("setup"), release, pc, {
			install: async (x, quick) => {
				const no = await this.install(release, x, quick, () => w.close());
				if (no) w.refuse(no);
			},
			openSaved: () => void this.app.menu.do("open"),
			remember: (x) => setNote("setup", x),
		}, draft);
		show("setup");
		w.go("welcome");
		if (pc.saver) return w.measured(null);
		this.#rate ??= await lineSpeed(part(release, w.system.image), content.places).catch(() => null);
		w.measured(this.#rate);
	}

	/**
	 * The user has decided. From the first write on, the plan is fixed: a new
	 * release of the site changes nothing in it. The result is a sentence when
	 * it cannot begin, and then nothing was written. `begins`: it begins now.
	 */
	async install(release: Release, recipe: Recipe, quick = false, begins: () => void = () => {}): Promise<string | null> {
		const { app } = this, p = release.systems[recipe.system]!, { settings: s } = recipe;
		// A second click, while the first one is at work.
		if (this.busy) return null;
		this.busy = true;
		try {
			const free = await freeSpace(), { needs } = costOf(release, recipe, await partsHere(release, app.content, app.base));
			if (free !== null && free < needs) {
				this.busy = false;
				return text.summary.noRoom(size(needs), size(free));
			}
			// One tab makes a setup at a time. If another one has begun in the meantime, that one goes on.
			const made = await navigator.locks.request(MAKING, async (): Promise<{ record: MachineRecord; mine: boolean }> => {
				const cut = (await app.machines.unfinished())[0];
				if (cut) return { record: cut, mine: false };
				const id = newId(), usual = memorySizes(p, recipe.features.includes("desktop"), null).usual;
				app.claim = await Claim.take(lockName(id), app.leave, app.lost);
				const record = await app.content.hold(() => app.machines.create({
					id, release, system: recipe.system, memoryMiB: s.memoryMiB ?? (usual === p.memoryMiB ? null : usual), diskGiB: s.diskGiB,
					name: machineName(release, recipe), title: s.title.trim(), setup: newSetup(recipe, quick),
				}));
				return { record, mine: true };
			});
			begins();
			setNote("setup", null);
			if (made.mine) return await this.#run(made.record, release), null;
			this.busy = false;
			await app.open(made.record);
		} catch (e) {
			this.busy = false;
			app.fail(faultOf(e));
		}
		return null;
	}

	/** Go on with a setup that was cut. The page has its claim. */
	async resume(record: MachineRecord): Promise<void> {
		this.busy = true;
		const release = await this.app.machines.release(record.id);
		if (release) return this.#run(record, release);
		// The record was cut before its plan was written: nothing is lost with it.
		this.busy = false;
		await this.app.machines.remove(record.id);
		location.reload();
	}

	/** The run of this page. A later one waits until the one before has let go of the machine. */
	#run(record: MachineRecord, release: Release): Promise<void> {
		return this.#ended = this.#go(record, release);
	}

	async #go(record: MachineRecord, release: Release): Promise<void> {
		const { app } = this, stop = this.#stop = new AbortController(), setup = record.setup!, { recipe } = setup;
		app.record = record;
		app.release = release;
		const page = new Progress(el("setup"), release, setup, () => void this.#drop(stop, record.id));
		show("setup");
		page.show(setup.loaded.done ? { done: setup.loaded.done, all: setup.loaded.all } : null);
		scene.tell({ system: record.system, name: record.name ?? null, title: record.title ?? null, features: recipe.features, done: Object.keys(setup.done), life: "making" });
		const share = Object.fromEntries(partsFor(release.systems[record.system]!, recipe.features).map((d) => [part(release, d).role, part(release, d).bytes]));
		scene.tell({ share, parts: {} });
		const work = this.#work = new SetupWork({
			machines: app.machines, content: app.content, release, record, started: app.hooks.started,
			begin: (r, rel, fresh, o) => app.begin(r, rel, fresh, o),
			makeLoader: () => new Worker(new URL("load-worker.js", app.base), { type: "module", name: "load" }),
			line: (l) => page.line(l), onPart: (role, p) => scene.tell({ parts: { ...scene.now.parts, [role]: Math.round(p * 100) / 100 } }),
		});
		const runner = new Runner({ work, record: setup, stop: stop.signal, pause, estimate: new Estimate(release, recipe, this.#rate, 1), view: this.#view(page) });
		const awake = await nav.wakeLock?.request("screen").catch(() => null);
		try {
			await runner.run();
			app.record = work.record;
			app.note(`setup: ready, ${runner.resumed ? "it went on from the saved memory" : "it started from its disk"}`);
			page.ready(record.name ?? "", Object.keys(runner.record.done), runner.record.left, () => {
				this.busy = false;
				void app.reveal();
			});
		} catch (e) {
			work.end();
			if (!stop.signal.aborted) throw e;
		} finally {
			this.#work = null;
			void awake?.release().catch(() => {});
		}
	}

	#view(page: Progress): View {
		const say = (f: Fault): string => ({ "content-offline": navigator.onLine ? text.trouble.slow : text.trouble.offline, "content-missing": text.trouble.slow, "content-damaged": text.trouble.slow, "disk-full": text.trouble.full } as Partial<Record<Fault["code"], string>>)[f.code] ?? text.trouble.other;
		return {
			state: (s) => page.state(s), bytes: (done, all, rate) => (this.onBytes(done), page.bytes(done, all, rate)), feature: (id, n, all) => page.feature(id, n, all), total: (p, left) => page.total(p, left),
			log: (l) => this.app.note(l),
			waits: (f) => page.trouble(f && { code: f.code, text: say(f) }),
			ask: (f, id) => new Promise<Answer>((resolve, reject) => {
				const end = (a: Answer) => () => {
					page.trouble(null);
					resolve(a);
				}, t = text.trouble, full = f.code === "disk-full";
				this.#stop!.signal.addEventListener("abort", () => reject(this.#stop!.signal.reason as Error), { once: true });
				page.line(`${f.code}: ${f.detail}`);
				page.trouble({
					code: f.code, text: full || !id ? say(f) : id === "settings" ? t.settings(f.steps ?? []) : t.feature(featureWords(id).title),
					buttons: [{ text: t.again, run: end("again") }, ...(id && !full ? [{ text: id === "settings" ? t.skipSettings : t.skip(featureWords(id).title), run: end("skip") }] : [])],
				});
			}),
		};
	}

	/** Another tab wants the machine, or this page ends the setup. What is written stays. */
	async leave(): Promise<void> {
		this.#stop?.abort(stopped());
		if (this.#work) this.#work.end();
		// Setup is at its end, and Linux waits for the last click.
		else await this.app.session?.leave();
		await this.#ended.catch(() => {});
		this.busy = false;
	}

	/** The user does not want this Linux. `run`: the setup whose button it was. */
	async #drop(run: AbortController, id: string): Promise<void> {
		const t = text.progress, { app } = this, { claim } = app;
		if (!(await ask(t.stopTitle, t.stopText, t.stopYes, true))) return;
		// While the question stood there, setup could end, or another tab could take the machine.
		if (this.#stop !== run || run.signal.aborted || !claim || app.claim !== claim) return;
		await this.leave();
		if ((await app.machines.get(id))?.setup) await app.removeMachine(id);
		claim.release();
		app.claim = app.record = null;
		location.reload();
	}
}
