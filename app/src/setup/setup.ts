// SPDX-License-Identifier: 0BSD
// Setup opens the wizard, makes or resumes a machine, and hands the finished
// Linux to the page.

import { newId } from "../../../disk/src/machine.ts";
import { persistDisks } from "../../../disk/src/place.ts";
import { CodedError, faultOf } from "../../../mem/src/codes.ts";
import { freeSpace, type Problem } from "../checks.ts";
import { Claim } from "../claim.ts";
import type { Content } from "../content.ts";
import type { App } from "../main.ts";
import { lockName, type MachineRecord } from "../machines.ts";
import { part, type Digest, type Named, type Release } from "../release.ts";
import { scene } from "../scene.ts";
import { hasPickers } from "../storage.ts";
import { getNote, setNote } from "../store.ts";
import { ask, el, show } from "../ui.ts";
import { noRelayText, size } from "../words.ts";
import { costOf, machineName, partsFor, withoutLine } from "./catalog.ts";
import { Estimate } from "./estimate.ts";
import { guessKeyboard, fullTag, zones, type Keys } from "./locale.ts";
import { imageHere } from "./load.ts";
import { lineSpeed } from "./measure.ts";
import { Progress } from "./progress.ts";
import { memorySizes, parseRecipe, PLAIN, sameRecipe, type Recipe, type Settings } from "./recipe.ts";
import { asking, pause } from "./asking.ts";
import { untilStop } from "./patient.ts";
import { Runner, stopped, type View } from "./run.ts";
import { newSetup } from "./state.ts";
import { text } from "./words.ts";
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
const MAKING = "bunix-new-setup";
const CONFLICT = "Another tab started a Linux with different choices. Open your Linux computers to continue with it or set up another one.";
type Creation = { record: MachineRecord; mine: boolean } | { home: string } | string;

async function partsHere(r: Release, content: Content, makeLoader: () => Worker): Promise<Map<Digest, number>> {
	const out = new Map<Digest, number>(), all = Object.keys(r.parts).map((d) => part(r, d)), image = (p: Named) => p.role === "image" || p.role === "layer";
	for (const p of all.filter((x) => !image(x))) if (await content.has(p).catch(() => false)) out.set(p.digest, p.bytes);
	const runtime = all.find((p) => p.role === "runtime");
	if (!runtime || !out.has(runtime.digest)) return out;
	const codec = await content.bytes(runtime, "codec.wasm");
	for (const p of all.filter(image)) out.set(p.digest, await imageHere(p, codec, makeLoader).catch(() => 0));
	return out;
}

export class Setup {
	readonly app: App;
	onBytes: (done: number) => void = () => {};
	onLine: (line: string) => void = () => {};
	busy = false;
	readonly tested = new Set<string>();
	#stop: AbortController | null = null;
	#work: SetupWork | null = null;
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
			browser: `${this.app.browser.name} ${this.app.browser.version}`, os: /^(Windows|macOS|Chrome OS)$/.test(platform) ? platform : "", memoryGiB: nav.deviceMemory ?? null, free, here: new Map(), net: this.app.hasRelay ? "" : noRelayText(this.app.hasMirror), rate: this.#rate, slow: 1,
			saver: !!nav.connection?.saveData, languages: navigator.languages, warnings, settings,
		};
	}

	async open(release: Release, warnings: Problem[], free: number | null, another = false): Promise<void> {
		const pc = await this.#pc(warnings, free), draft = parseRecipe(getNote("setup"), pc.settings), { content } = this.app;
		pc.here = await partsHere(release, content, this.#loader);
		pc.another = another;
		const w = new Wizard(el("setup"), this.app.hasRelay || this.app.hasMirror ? release : withoutLine(release), pc, {
			install: async (x, quick) => {
				const no = await this.install(release, x, quick, () => w.close(), another);
				if (no) w.refuse(no);
			},
			openSaved: () => void this.app.menu.do("open"),
			openFolder: this.app.offered.copy && hasPickers() ? () => void this.app.menu.do("copy") : undefined,
			remember: (x) => setNote("setup", x),
		}, draft);
		show("setup");
		w.go("welcome");
		if (pc.saver) return w.measured(null);
		this.#rate ??= await lineSpeed(part(release, w.system.image), content.places).catch(() => null);
		w.measured(this.#rate);
	}

	async install(release: Release, recipe: Recipe, quick = false, begins: () => void = () => {}, another = false): Promise<string | { home: string } | null> {
		const { app } = this;
		if (this.busy) return null;
		const run = this.#begin();
		try {
			const made = await navigator.locks.request(MAKING, { signal: run.signal }, async (): Promise<Creation> => {
				if (!another) {
					const there = (await app.machines.unfinished())[0] ?? (await app.machines.list())[0];
					if (there) {
						if (!sameRecipe(recipe, there.setup?.recipe ?? there.recipe)) return { home: CONFLICT };
						return { record: there, mine: false };
					}
				}
				const { needs } = costOf(release, recipe, await partsHere(release, app.content, this.#loader)), free = await freeSpace(needs);
				run.signal.throwIfAborted();
				if (free !== null && free < needs) return text.summary.noRoom(size(needs), size(free));
				return { record: await this.#make(release, recipe, quick, run.signal), mine: true };
			});
			run.signal.throwIfAborted();
			if (typeof made === "string" || "home" in made) {
				this.busy = false;
				return made;
			}
			begins();
			if (another) history.replaceState(null, "", `?m=${made.record.id}`);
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

	async #make(release: Release, recipe: Recipe, quick: boolean, stop: AbortSignal): Promise<MachineRecord> {
		const { app } = this, id = newId(), p = release.systems[recipe.system]!, { settings: s } = recipe, usual = memorySizes(p, recipe.features.includes("desktop"), null).usual;
		void persistDisks().catch(() => {});
		const claim = await Claim.take(lockName(id), app.leave, app.lost);
		if (!claim) throw new CodedError("disk-in-use", "another tab has this machine");
		app.claim = claim;
		try {
			stop.throwIfAborted();
			const writing = app.content.hold(() => {
				stop.throwIfAborted();
				return app.machines.create({
					id, release, system: recipe.system, memoryMiB: s.memoryMiB ?? (usual === p.memoryMiB ? null : usual), diskGiB: s.diskGiB,
					name: machineName(release, recipe), title: s.title.trim(), setup: newSetup(recipe, quick),
				});
			});
			app.busy = writing;
			return await writing;
		} catch (e) {
			if (claim.held) claim.release();
			if (app.claim === claim) app.claim = null;
			throw e;
		}
	}

	async resume(record: MachineRecord): Promise<void> {
		const run = this.#begin();
		await this.#run(run, record).catch((e) => {
			this.busy = false;
			this.app.fail(faultOf(e));
		});
	}

	#begin(): AbortController {
		this.busy = true;
		return this.#stop = new AbortController();
	}

	#run(run: AbortController, record: MachineRecord): Promise<void> {
		const { machines, content } = this.app;
		return this.#ended = untilStop(run.signal, machines.startWith(record.id, (d) => content.release(d))).then((has) => {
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
		const page = new Progress(el("setup"), release, setup, () => void this.#drop(stop, record.id).catch((e) => app.fail(faultOf(e))));
		show("setup");
		page.show(setup.loaded.done ? { done: setup.loaded.done, all: setup.loaded.all } : null);
		scene.tell({ system: record.system, name: record.name ?? null, title: record.title ?? null, features: recipe.features, done: Object.keys(setup.done), life: "making" });
		const share = Object.fromEntries(partsFor(release.systems[record.system]!, recipe.features).map((d) => [part(release, d).role, part(release, d).bytes]));
		scene.tell({ share, parts: {} });
		const work = this.#work = new SetupWork({
			machines: app.machines, content: app.content, release, record,
			begin: (r, rel, fresh, o) => app.begin(r, rel, fresh, o),
			makeLoader: this.#loader,
			line: (l) => (this.onLine(l), page.line(l)), log: (l) => app.note(l), kept: (now) => { if (this.#stop === stop) app.record = now; }, tested: (f) => void this.tested.add(f), onPart: (role, p) => scene.tell({ parts: { ...scene.now.parts, [role]: Math.round(p * 100) / 100 } }),
		});
		const runner = new Runner({ work, record: setup, stop: stop.signal, pause, estimate: new Estimate(release, recipe, this.#rate, 1), view: this.#view(page, stop.signal),
			needs: (id) => release.systems[record.system]!.features?.[id]?.needs ?? [],
		});
		const awake = nav.wakeLock?.request("screen").catch(() => null);
		try {
			await runner.run();
			stop.signal.throwIfAborted();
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
			void awake?.then((x) => x?.release()).catch(() => {});
		}
	}

	#view(page: Progress, stop: AbortSignal): View {
		return {
			state: (s) => page.state(s), bytes: (done, all, rate) => (this.onBytes(done), page.bytes(done, all, rate)),
			feature: (id, n, all) => page.feature(id, n, all), item: (state, value, n, all) => page.item(state, value, n, all),
			total: (p, left) => page.total(p, left), log: (l) => this.app.note(l), ...asking((x) => page.trouble(x), (l) => page.line(l), stop),
		};
	}

	async leave(lose = false): Promise<void> {
		const { session } = this.app, work = this.#work;
		this.#stop?.abort(stopped());
		if (work) await work.end();
		else await session?.leave(lose);
		await this.#ended.catch(() => {});
		this.busy = false;
	}

	lost(): void {
		this.#stop?.abort(stopped());
		void this.#work?.end();
		this.busy = false;
	}

	async #drop(run: AbortController, id: string): Promise<void> {
		const t = text.progress, { app } = this, { claim } = app;
		if (!(await ask(t.stopTitle, t.stopText, t.stopYes, true))) return;
		if (this.#stop !== run || run.signal.aborted || !claim?.held || app.claim !== claim || !this.#work) return;
		await this.leave();
		let deleted = false;
		while (claim.held && app.claim === claim) {
			try {
				await (app.busy = claim.alone(() => app.removeMachine(id, { setup: true })).then((did) => {
					if (!did) throw new CodedError("disk-in-use", "another tab has the files open");
				}));
				deleted = true;
				break;
			} catch (e) {
				const { code } = faultOf(e);
				if (code === "state") await ask(t.lateTitle, t.lateText, t.lateYes);
				else if (code !== "disk-in-use") throw e;
				else if (await ask(t.heldTitle, t.heldText, text.trouble.again)) continue;
				break;
			}
		}
		if (app.claim !== claim || !claim.held) return;
		claim.release();
		app.claim = app.record = null;
		if (deleted) location.assign(app.page);
		else location.reload();
	}
}
