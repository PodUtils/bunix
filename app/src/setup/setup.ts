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
import { part, selectionFor, withSelection, type Digest, type Named, type Release } from "../release.ts";
import { scene } from "../scene.ts";
import { getNote, setNote } from "../store.ts";
import { ask, el, show } from "../ui.ts";
import { size } from "../words.ts";
import { costOf, machineName, partsFor } from "./catalog.ts";
import { Estimate } from "./estimate.ts";
import { guessKeyboard, fullTag, zones, type Keys } from "./locale.ts";
import { imageHere } from "./load.ts";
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

/** The release of the machine: with the layers of the largest selection that is in the recipe. Without one, it is that of the site. */
function planOf(r: Release, { system, features }: Recipe): Release {
	const s = selectionFor(r.systems[system]!, features);
	return s ? withSelection(r, system, s) : r;
}

/** The lock of a tab that makes a new setup. */
const MAKING = "bunix-new-setup";

/** How much of a release is in this browser already. What nobody can look at now, because a machine uses it, counts as missing. */
async function partsHere(r: Release, content: Content, makeLoader: () => Worker): Promise<Map<Digest, number>> {
	const out = new Map<Digest, number>(), all = Object.keys(r.parts).map((d) => part(r, d)), image = (p: Named) => p.role === "image" || p.role === "layer";
	for (const p of all.filter((x) => !image(x))) if (await content.has(p).catch(() => false)) out.set(p.digest, p.bytes);
	const runtime = all.find((p) => p.role === "runtime");
	// Without the runtime nothing of the release was ever used here.
	if (!runtime || !out.has(runtime.digest)) return out;
	const codec = await content.bytes(runtime, "codec.wasm");
	for (const p of all.filter(image)) out.set(p.digest, await imageHere(p, codec, makeLoader).catch(() => 0));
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
	readonly #loader = () => new Worker(new URL("load-worker.js", this.app.base), { type: "module", name: "load" });

	constructor(app: App) {
		this.app = app;
	}

	async #pc(warnings: Problem[], free: number | null): Promise<Pc> {
		const keys = await nav.keyboard?.getLayoutMap?.().catch(() => null) ?? null, language = fullTag(navigator.language), platform = nav.userAgentData?.platform ?? "";
		const settings: Settings = { ...PLAIN, language, keyboard: guessKeyboard(language, keys), zone: zones().own };
		return {
			browser: `${this.app.browser.name} ${this.app.browser.version}`, os: /^(Windows|macOS|Chrome OS)$/.test(platform) ? platform : "", memoryGiB: nav.deviceMemory ?? null, free, here: new Map(), rate: this.#rate, slow: 1,
			saver: !!nav.connection?.saveData, languages: navigator.languages, warnings, settings,
		};
	}

	/** Show the wizard. */
	async open(release: Release, warnings: Problem[], free: number | null): Promise<void> {
		const pc = await this.#pc(warnings, free), draft = parseRecipe(getNote("setup"), pc.settings), { content } = this.app;
		pc.here = await partsHere(release, content, this.#loader);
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
	 * `another`: the user wants one more machine beside those that are there.
	 */
	async install(release: Release, recipe: Recipe, quick = false, begins: () => void = () => {}, another = false): Promise<string | null> {
		const { app } = this;
		// A second click, while the first one is at work.
		if (this.busy) return null;
		const run = this.#begin();
		try {
			// One tab makes a setup at a time. If another one has begun or even ended in the meantime, this tab goes to that one.
			const made = await navigator.locks.request(MAKING, async (): Promise<{ record: MachineRecord; mine: boolean } | string> => {
				const there = (await app.machines.unfinished())[0] ?? (another ? undefined : (await app.machines.list())[0]);
				if (there) return { record: there, mine: false };
				const free = await freeSpace(), { needs } = costOf(release, recipe, await partsHere(release, app.content, this.#loader));
				if (free !== null && free < needs) return text.summary.noRoom(size(needs), size(free));
				return { record: await this.#make(release, recipe, quick), mine: true };
			});
			run.signal.throwIfAborted();
			if (typeof made === "string") {
				this.busy = false;
				return made;
			}
			begins();
			setNote("setup", null);
			if (made.mine) await this.#run(run, made.record);
			else {
				this.busy = false;
				await app.open(made.record);
			}
		} catch (e) {
			this.busy = false;
			if (!run.signal.aborted) app.fail(faultOf(e));
		}
		return null;
	}

	/** The first writes: the record with the recipe, and the plan beside it. The page has the claim before that. */
	async #make(release: Release, recipe: Recipe, quick: boolean): Promise<MachineRecord> {
		const { app } = this, id = newId(), p = release.systems[recipe.system]!, { settings: s } = recipe, usual = memorySizes(p, recipe.features.includes("desktop"), null).usual;
		app.claim = await Claim.take(lockName(id), app.leave, app.lost);
		return app.content.hold(() => app.machines.create({
			id, release: planOf(release, recipe), system: recipe.system, memoryMiB: s.memoryMiB ?? (usual === p.memoryMiB ? null : usual), diskGiB: s.diskGiB,
			name: machineName(release, recipe), title: s.title.trim(), setup: newSetup(recipe, quick),
		}));
	}

	/** Go on with a setup that was cut. The page has its claim, and this record is the one of now. */
	async resume(record: MachineRecord): Promise<void> {
		const run = this.#begin();
		await this.#run(run, record).catch((e) => {
			this.busy = false;
			this.app.fail(faultOf(e));
		});
	}

	/** From now on the page and the machine belong to setup, and leave() can stop it: also while it still waits for its first file. */
	#begin(): AbortController {
		this.busy = true;
		return this.#stop = new AbortController();
	}

	/** The plan is the release that this setup began with. A power cut can take its file: then the site has it under its hash. */
	#run(run: AbortController, record: MachineRecord): Promise<void> {
		const { machines, content } = this.app;
		return this.#ended = machines.startWith(record, (d) => content.release(d)).then((has) => {
			run.signal.throwIfAborted();
			return this.#go(run, has.record, has.release);
		}).catch((e) => {
			if (!run.signal.aborted) throw e;
		});
	}

	async #go(stop: AbortController, record: MachineRecord, release: Release): Promise<void> {
		const { app } = this, setup = record.setup!, { recipe } = setup;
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
			makeLoader: this.#loader,
			line: (l) => page.line(l), onPart: (role, p) => scene.tell({ parts: { ...scene.now.parts, [role]: Math.round(p * 100) / 100 } }),
		});
		const runner = new Runner({ work, record: setup, stop: stop.signal, pause, estimate: new Estimate(release, recipe, this.#rate, 1), view: this.#view(page, stop.signal),
			needs: (id) => release.systems[record.system]!.features?.[id]?.needs ?? [],
		});
		const awake = await nav.wakeLock?.request("screen").catch(() => null);
		try {
			await runner.run();
			stop.signal.throwIfAborted();
			app.record = work.record;
			app.note(`setup: ready, ${runner.resumed ? "it went on from the saved memory" : "it started from its disk"}`);
			page.ready(record.name ?? "", Object.keys(runner.record.done), runner.record.left, runner.record.failed ?? [], () => {
				this.busy = false;
				void app.reveal();
			});
		} catch (e) {
			await work.end();
			if (!stop.signal.aborted) throw e;
		} finally {
			this.#work = null;
			void awake?.release().catch(() => {});
		}
	}

	#view(page: Progress, stop: AbortSignal): View {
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
				stop.addEventListener("abort", () => reject(stop.reason as Error), { once: true });
				page.line(`${f.code}: ${f.detail}`);
				page.trouble({
					code: f.code, text: full || !id ? say(f) : id === "settings" ? t.settings(f.steps ?? []) : (f.tested ? t.tested : t.feature)(featureWords(id).title),
					buttons: [{ text: t.again, run: end("again") }, ...(id && !full ? [{ text: id === "settings" ? t.skipSettings : f.tested ? t.keep : t.skip(featureWords(id).title), run: end("skip") }] : [])],
				});
			}),
		};
	}

	/** Another tab wants the machine, or this page ends the setup. What is written stays. `lose`: also when Linux cannot be saved. */
	async leave(lose = false): Promise<void> {
		const { session } = this.app, work = this.#work;
		this.#stop?.abort(stopped());
		if (work) await work.end();
		// Setup is at its end, and Linux waits for the last click.
		else await session?.leave(lose);
		await this.#ended.catch(() => {});
		this.busy = false;
	}

	/** Another tab took the machine by force. */
	lost(): void {
		this.#stop?.abort(stopped());
		void this.#work?.end();
		this.busy = false;
	}

	/** The user does not want this Linux. `run`: the setup whose button it was. */
	async #drop(run: AbortController, id: string): Promise<void> {
		const t = text.progress, { app } = this, { claim } = app;
		if (!(await ask(t.stopTitle, t.stopText, t.stopYes, true))) return;
		// While the question stood there, setup could end, or another tab could take the machine.
		if (this.#stop !== run || run.signal.aborted || !claim?.held || app.claim !== claim || !this.#work) return;
		const work = this.#work;
		await this.leave();
		// Another tab that asks for the machine now waits until its files are gone.
		await (app.busy = claim.alone(() => app.removeMachine(id, work.record)));
		claim.release();
		app.claim = app.record = null;
		location.reload();
	}
}
