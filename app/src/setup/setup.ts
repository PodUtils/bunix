// SPDX-License-Identifier: 0BSD
// Setup as the page sees it: it opens the wizard, makes the machine from the
// recipe, runs the installation, goes on with one that was cut, and hands
// the finished machine to the page.

import { newId } from "../../../disk/src/machine.ts";
import { persistDisks } from "../../../disk/src/place.ts";
import { CodedError, faultOf } from "../../../mem/src/codes.ts";
import { freeSpace, type Problem } from "../checks.ts";
import { Claim } from "../claim.ts";
import type { Content } from "../content.ts";
import { titleOf } from "../home.ts";
import type { App } from "../main.ts";
import { lockName, type MachineRecord } from "../machines.ts";
import { part, type Digest, type Named, type Release } from "../release.ts";
import { scene } from "../scene.ts";
import { getNote, setNote } from "../store.ts";
import { ask, el, show } from "../ui.ts";
import { noRelayText, say, size } from "../words.ts";
import { costOf, machineName, memoryFor, partsFor, withoutLine } from "./catalog.ts";
import { Estimate } from "./estimate.ts";
import { guessKeyboard, fullTag, zones, type Keys } from "./locale.ts";
import { imageHere } from "./load.ts";
import { lineSpeed } from "./measure.ts";
import { helperOf, makeOwn, NoLinux } from "./own.ts";
import { drawChoice, OwnProgress, type OwnChoice } from "./own-page.ts";
import { Progress } from "./progress.ts";
import { parseRecipe, PLAIN, sameRecipe, type Recipe, type Settings } from "./recipe.ts";
import { asking, pause } from "./asking.ts";
import { untilStop } from "./patient.ts";
import { Replanned, Runner, stopped, type View } from "./run.ts";
import { newSetup } from "./state.ts";
import { takeUpgrade } from "./upgrade.ts";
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
/** The lock of a tab that makes a new setup. */
const MAKING = "bunix-new-setup";
const CONFLICT = "Another tab started a Linux with different choices. Open your Linux computers to continue with it or set up another one.";
type Creation = { record: MachineRecord; mine: boolean } | { home: string } | string;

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

export class Setup {
	readonly app: App;
	/** Told of each count of bytes. For the tests. */
	onBytes: (done: number) => void = () => {};
	/** Each line that Linux writes in a setup. The page itself keeps only the last ones. */
	onLine: (line: string) => void = () => {};
	/** Tests put the maker of own.ts into an image that does not have it. */
	prepare: ((w: SetupWork) => Promise<void>) | null = null;
	/** Setup has the page and the machine: the page shows neither. */
	busy = false;
	/** The features whose test has run and passed in this visit. The build looks at it (make-features.ts). */
	readonly tested = new Set<string>();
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
			browser: `${this.app.browser.name} ${this.app.browser.version}`, os: /^(Windows|macOS|Chrome OS)$/.test(platform) ? platform : "", memoryGiB: nav.deviceMemory ?? null, free, here: new Map(), net: this.app.hasRelay ? "" : noRelayText(this.app.hasMirror), rate: this.#rate, slow: 1,
			saver: !!nav.connection?.saveData, languages: navigator.languages, warnings, settings,
		};
	}

	/** Show the wizard. */
	async open(release: Release, warnings: Problem[], free: number | null, another = false): Promise<void> {
		const pc = await this.#pc(warnings, free), up = another ? await takeUpgrade(this.app, release) : null, draft = up?.recipe ?? parseRecipe(getNote("setup"), pc.settings), { content } = this.app;
		pc.here = await partsHere(release, content, this.#loader);
		pc.another = another;
		// Without a way to the servers of the packages, only what is in the release can be offered.
		const w = new Wizard(el("setup"), this.#offered(release), pc, {
			install: async (x, quick) => {
				const no = await this.install(release, x, quick, () => w.close(), another, up?.from);
				if (no) w.refuse(no);
			},
			openSaved: () => void this.app.menu.do("open"),
			// The helper gets its tools and the images over the line.
			own: helperOf(release) && (this.app.hasRelay || this.app.hasMirror) ? () => {
				w.close();
				this.#bring(release, pc.settings, { name: "", no: "" });
			} : null,
			remember: (x) => setNote("setup", x),
		}, draft);
		show("setup");
		if (up) {
			// The user has decided on the page before. If there is no room, the summary says so.
			w.go("summary");
			return w.next();
		}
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
	async install(release: Release, recipe: Recipe, quick = false, begins: () => void = () => {}, another = false, from?: string): Promise<string | { home: string } | null> {
		const { app } = this;
		// A second click, while the first one is at work.
		if (this.busy) return null;
		const run = this.#begin();
		try {
			// One tab makes a setup at a time. If another one has begun or even ended in the meantime, this tab goes to that one.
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
				return { record: await this.#make(release, recipe, quick, run.signal, from), mine: true };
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

	/** The first writes: the record with the recipe, and the plan beside it. The page has the claim before that. */
	async #make(release: Release, recipe: Recipe, quick: boolean, stop: AbortSignal, from?: string): Promise<MachineRecord> {
		const { app } = this, id = newId(), p = release.systems[recipe.system]!, { settings: s } = recipe, usual = memoryFor(p, recipe.features);
		// The user has just decided to have a Linux here: the best moment to ask the browser to keep its files.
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
					name: machineName(release, recipe), title: s.title.trim(), setup: newSetup(recipe, quick, from),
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

	/** Go on with a setup that was cut. The page has its claim, and this record is the one of now. */
	async resume(record: MachineRecord): Promise<void> {
		const run = this.#begin();
		await this.#run(run, record).catch((e) => {
			this.busy = false;
			this.app.fail(faultOf(e));
		});
	}

	/** The page for a Linux that the user brings. */
	#bring(release: Release, settings: Settings, x: OwnChoice): void {
		drawChoice(el("setup"), x, (source) => void this.own(release, settings, x, source), () => location.reload());
	}

	/** Make a machine from a file or an image of the user, and go on with its setup. */
	async own(release: Release, settings: Settings, x: OwnChoice, source: File | string): Promise<void> {
		if (this.busy) return;
		const { app } = this, run = this.#begin(), page = new OwnProgress(el("setup"), () => run.abort(stopped()));
		let record: MachineRecord;
		try {
			record = await makeOwn({
				app, release, source, settings, view: page, stop: run.signal, prepare: this.prepare,
				work: (r) => this.#work = new SetupWork({
					machines: app.machines, content: app.content, release, record: r, stop: run.signal, begin: (...a) => app.begin(...a), makeLoader: this.#loader,
					line: (l) => page.line(l), log: (l) => app.note(l), rest: () => {}, waits: () => {}, kept: () => {}, tested: () => {},
				}),
			});
		} catch (e) {
			const f = faultOf(e), t = text.own;
			app.note(`own: ${e instanceof NoLinux ? `${e.code}: ${e.message}` : `${f.code}: ${f.detail}`}`);
			x.no = run.signal.aborted ? "" : e instanceof NoLinux ? t.faults[e.code] ?? t.other(e.message) : f.code === "disk-full" ? t.faults.space! : f.code === "content-offline" ? t.faults.network! : t.other(say(f.code, navigator.onLine));
			this.busy = false;
			return this.#bring(release, settings, x);
		} finally {
			this.#work = null;
		}
		this.busy = false;
		history.replaceState(null, "", `?m=${record.id}`);
		await app.open(record).catch((e) => app.fail(faultOf(e)));
	}

	/** From now on the page and the machine belong to setup, and leave() can stop it: also while it still waits for its first file. */
	#begin(): AbortController {
		this.busy = true;
		return this.#stop = new AbortController();
	}

	/** The plan is the release that this setup began with. A power cut can take its file: then the site has it under its hash. */
	#run(run: AbortController, record: MachineRecord): Promise<void> {
		const { machines, content } = this.app;
		return this.#ended = untilStop(run.signal, machines.startWith(record.id, (d) => content.release(d))).then((has) => {
			run.signal.throwIfAborted();
			return this.#go(run, has.record, has.release);
		}).catch((e) => {
			if (!run.signal.aborted) throw e;
		});
	}

	/** What the pages can offer: without a way to the packages only what needs none. */
	#offered(r: Release): Release {
		return this.app.hasRelay || this.app.hasMirror ? r : withoutLine(r);
	}

	async #go(stop: AbortController, record: MachineRecord, release: Release): Promise<void> {
		const { app } = this, setup = record.setup!, { recipe } = setup;
		app.record = record;
		app.release = release;
		const page = new Progress(el("setup"), this.#offered(release), setup, () => void this.#drop(stop, record.id).catch((e) => app.fail(faultOf(e))));
		show("setup");
		page.show(setup.loaded.done ? { done: setup.loaded.done, all: setup.loaded.all } : null);
		scene.tell({ system: record.system, name: record.name ?? null, title: record.title ?? null, features: recipe.features, done: Object.keys(setup.done), life: "making" });
		// One role can have several parts, as the layers of a desktop.
		const share: Record<string, number> = {};
		for (const d of partsFor(release.systems[record.system]!, recipe.features)) share[part(release, d).role] = (share[part(release, d).role] ?? 0) + part(release, d).bytes;
		scene.tell({ share, parts: {} });
		const view = this.#view(page, stop.signal);
		const work = this.#work = new SetupWork({
			machines: app.machines, content: app.content, release, record,
			begin: (r, rel, fresh, o) => app.begin(r, rel, fresh, o),
			makeLoader: this.#loader, stop: stop.signal, replan: (r, gone) => this.#replan(r, gone), claim: (id) => this.#claimOld(id),
			line: (l) => (this.onLine(l), page.line(l)), log: (l) => app.note(l), rest: (left, noRoom) => page.rest(left, noRoom), waits: (f) => view.waits(f), kept: (now) => { if (this.#stop === stop) { app.record = now; scene.tell({ done: Object.keys(now.setup?.done ?? {}) }); } }, tested: (f) => void this.tested.add(f), onPart: (role, p) => scene.tell({ parts: { ...scene.now.parts, [role]: Math.round(p * 100) / 100 } }),
		});
		const runner = new Runner({ work, record: setup, stop: stop.signal, pause, estimate: new Estimate(release, recipe, this.#rate, 1), view,
			needs: (id) => release.systems[record.system]!.features?.[id]?.needs ?? [],
		});
		const awake = nav.wakeLock?.request("screen").catch(() => null);
		try {
			await runner.run();
			stop.signal.throwIfAborted();
			const old = setup.from ? await this.#outdated(setup.from) : "";
			app.note(`setup: ready, ${runner.resumed ? "it went on from the saved memory" : "it started from its disk"}`);
			page.ready(record.name ?? "", Object.keys(runner.record.done), runner.record.left, runner.record.failed ?? [], () => {
				this.busy = false;
				void app.reveal();
			}, old ? text.upgrade.done(old) : "");
		} catch (e) {
			await work.end();
			if (e instanceof Replanned && !stop.signal.aborted) return this.#go(stop, work.record, (await app.machines.startWith(work.record.id, (d) => app.content.release(d))).release);
			if (!stop.signal.aborted) throw e;
		} finally {
			this.#work = null;
			void awake?.then((x) => x?.release()).catch(() => {});
		}
	}

	/** The Linux whose files come along: no other tab may have it for this time. */
	#claimOld(id: string): Promise<Claim | null> {
		return Claim.take(lockName(id), () => Promise.reject(new CodedError("disk-in-use", "an upgrade reads this Linux")), () => void this.#work?.end());
	}

	/** After an upgrade the old Linux says in its name what it is. The result is that name, or "": it is not there any more. */
	async #outdated(id: string): Promise<string> {
		const { machines } = this.app, claim = await this.#claimOld(id).catch(() => null);
		try {
			const r = (await machines.list()).find((x) => x.id === id);
			if (!r || !claim) return r ? titleOf(r) : "";
			const now = text.upgrade.oldName(titleOf(r));
			return titleOf(await machines.change(r, { title: now }));
		} catch (e) {
			this.app.note(`upgrade: the old name stays: ${faultOf(e).detail}`);
			return "";
		} finally {
			if (claim?.held) claim.release();
		}
	}

	/** The files of some programs do not come, and the user goes on without them. */
	async #replan(r: MachineRecord, gone: string[]): Promise<MachineRecord> {
		const { content, machines } = this.app, source = await content.release(r.plan!.source), p = source.systems[r.system]!, setup = r.setup!, { settings: s } = setup.recipe;
		const features = setup.recipe.features.filter((id) => !gone.includes(id) && !p.features?.[id]?.needs.some((x) => gone.includes(x))), recipe = { ...setup.recipe, features }, usual = memoryFor(p, features);
		return machines.replan(r, source, features, {
			name: machineName(source, recipe), memoryMiB: s.memoryMiB ?? (usual === p.memoryMiB ? null : usual),
			setup: { ...setup, recipe, state: "loading", left: [...new Set([...setup.left, ...gone])], loaded: { done: 0, all: 0 } },
		});
	}

	#view(page: Progress, stop: AbortSignal): View {
		return {
			state: (s) => page.state(s), bytes: (done, all, rate) => (this.onBytes(done), page.bytes(done, all, rate)),
			feature: (id, n, all) => page.feature(id, n, all), item: (state, value, n, all) => page.item(state, value, n, all),
			total: (p, left) => page.total(p, left), log: (l) => this.app.note(l), ...asking((x) => page.trouble(x), (l) => page.line(l), stop),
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
			// Its last write was faster than the answer: the user has a finished Linux, and the next page opens it.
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
