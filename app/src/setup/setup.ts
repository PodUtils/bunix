// SPDX-License-Identifier: 0BSD
// Setup as the page sees it: it opens the wizard, makes the machine from the
// recipe, runs the installation, goes on with one that was cut, and hands
// the finished machine to the page.

import { newId } from "../../../disk/src/machine.ts";
import { faultOf, type Fault } from "../../../mem/src/codes.ts";
import type { Problem } from "../checks.ts";
import { Claim } from "../claim.ts";
import type { App } from "../main.ts";
import { lockName, type MachineRecord } from "../machines.ts";
import { part, type Release } from "../release.ts";
import { scene } from "../scene.ts";
import { getNote, setNote } from "../store.ts";
import { ask, el, show } from "../ui.ts";
import { machineName, partsFor } from "./catalog.ts";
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
			browser: `${this.app.browser.name} ${this.app.browser.version}`, os: /^(Windows|macOS|Chrome OS)$/.test(platform) ? platform : "", memoryGiB: nav.deviceMemory ?? null, free, rate: this.#rate, slow: 1,
			saver: !!nav.connection?.saveData, languages: navigator.languages, warnings, settings,
		};
	}

	/** Show the wizard. */
	async open(release: Release, warnings: Problem[], free: number | null): Promise<void> {
		const pc = await this.#pc(warnings, free), draft = parseRecipe(getNote("setup"), pc.settings);
		const w = new Wizard(el("setup"), release, pc, {
			install: (x, quick) => {
				w.close();
				void this.install(release, x, quick);
			},
			openSaved: () => void this.app.menu.do("open"),
			remember: (x) => setNote("setup", x),
		}, draft);
		show("setup");
		w.go("welcome");
		if (pc.saver || this.#rate) return;
		this.#rate = pc.rate = await lineSpeed(part(release, w.system.image), this.app.content.places).catch(() => null);
		if (!this.busy) w.draw();
	}

	/** The user has decided. From the first write on, the plan is fixed: a new release of the site changes nothing in it. */
	async install(release: Release, recipe: Recipe, quick = false): Promise<void> {
		const { app } = this, id = newId(), p = release.systems[recipe.system]!, { settings: s } = recipe;
		this.busy = true;
		try {
			app.claim = await Claim.take(lockName(id), app.leave, app.lost);
			const usual = memorySizes(p, recipe.features.includes("desktop"), null).usual;
			const record = await app.machines.create({
				id, release, system: recipe.system, memoryMiB: s.memoryMiB ?? (usual === p.memoryMiB ? null : usual), diskGiB: s.diskGiB,
				name: machineName(release, recipe), title: s.title.trim(), setup: newSetup(recipe, quick),
			});
			setNote("setup", null);
			await this.#run(record, release);
		} catch (e) {
			this.busy = false;
			app.fail(faultOf(e));
		}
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

	#run(record: MachineRecord, release: Release): Promise<void> {
		return this.#ended = this.#go(record, release);
	}

	async #go(record: MachineRecord, release: Release): Promise<void> {
		const { app } = this, stop = this.#stop = new AbortController(), setup = record.setup!, { recipe } = setup;
		app.record = record;
		app.release = release;
		const page = new Progress(el("setup"), release, setup, () => void this.#drop());
		show("setup");
		page.show(setup.loaded.done ? { done: setup.loaded.done, all: setup.loaded.all } : null);
		scene.tell({ system: record.system, name: record.name ?? null, features: recipe.features, done: Object.keys(setup.done), life: "making" });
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
			app.record = work.session!.record = await app.machines.finished(work.record);
			app.note(`setup: ready, ${runner.resumed ? "it went on from the saved memory" : "it started from its disk"}`);
			page.ready(record.name ?? "", runner.record.left, () => {
				this.busy = false;
				app.reveal();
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
			state: (s) => page.state(s), bytes: (done, all, rate) => page.bytes(done, all, rate), feature: (id, n, all) => page.feature(id, n, all), total: (p, left) => page.total(p, left),
			log: (l) => this.app.note(l),
			waits: (f) => page.trouble(f && { code: f.code, text: say(f) }),
			ask: (f, id) => new Promise<Answer>((resolve, reject) => {
				const end = (a: Answer) => () => {
					page.trouble(null);
					resolve(a);
				};
				this.#stop!.signal.addEventListener("abort", () => reject(this.#stop!.signal.reason as Error), { once: true });
				page.trouble({
					code: f.code, text: id && f.code !== "disk-full" ? text.trouble.feature(featureWords(id).title) : say(f),
					buttons: [{ text: text.trouble.again, run: end("again") }, ...(id ? [{ text: text.trouble.skip, run: end("skip") }] : [])],
				});
			}),
		};
	}

	/** Another tab wants the setup, or this page ends it. What is written stays. */
	async leave(): Promise<void> {
		this.#stop?.abort(stopped());
		this.#work?.end();
		await this.#ended.catch(() => {});
		this.busy = false;
	}

	/** The user does not want this Linux. */
	async #drop(): Promise<void> {
		const t = text.progress, { app } = this, id = app.record?.id;
		if (!id || !(await ask(t.stopTitle, t.stopText, t.stopYes, true))) return;
		await this.leave();
		await app.removeMachine(id);
		app.claim?.release();
		app.claim = app.record = null;
		location.reload();
	}
}
