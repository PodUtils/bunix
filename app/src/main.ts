// SPDX-License-Identifier: 0BSD
// The page. It checks the browser, picks the machine, takes it for this tab,
// starts it and shows it. A machine that is there starts without a question.
// Without one, setup makes the first (setup/). `?m=ID` picks one of several.

import { newId } from "../../disk/src/machine.ts";
import { persistDisks } from "../../disk/src/place.ts";
import { CodedError, faultOf, type Code, type Fault } from "../../mem/src/codes.ts";
import { storageRoot } from "../../mem/src/files.ts";
import { Machine, type MachineOptions, type MachineStats } from "../../mem/src/machine.ts";
import { whichBrowser } from "./browser.ts";
import { freeSpace, judge, probe, type Problem } from "./checks.ts";
import { alone, Claim, holds, KeptError } from "./claim.ts";
import { BUCKET, Content } from "./content.ts";
import { DesktopSlot } from "./desktop.ts";
import { pageHost } from "./host.ts";
import { Home } from "./home.ts";
import { Look } from "./look.ts";
import { isId, lockName, Machines, names, type MachineRecord } from "./machines.ts";
import { Menu } from "./menu.ts";
import type { NetReport } from "./net-worker.ts";
import { base64Bytes, part, type Release } from "./release.ts";
import type { SessionOptions } from "./session-options.ts";
import { Session } from "./session.ts";
import { Programs } from "./setup/programs.ts";
import { Setup } from "./setup/setup.ts";
import { text } from "./setup/words.ts";
import { loadSite, type Config, type Site } from "./site.ts";
import { Status } from "./status.ts";
import { dropStages, getNote, setNote } from "./store.ts";
import { Screen } from "./terminal.ts";
import { cover, dropNotice, el, notice, onView, show, showProblems, Steps } from "./ui.ts";
import { updatePage, watchInstall } from "./update.ts";
import { dropOldContent, oldMachines, runsHere, versionFor, type OldMachine } from "./versions.ts";
import { refusedText, say, words } from "./words.ts";

/** A test sets it before the page loads. */
interface TestHooks {
	machine?: Partial<MachineOptions>;
	session?: Partial<SessionOptions>;
	extra?: object;
}

/** The page speaks of the storage at this visit, after this time. */
const KEEP_VISITS = 3, KEEP_MS = 60_000;
const root = async () => await storageRoot(BUCKET) as unknown as FileSystemDirectoryHandle;

export class App {
	readonly page = new URL("./", location.href.split(/[?#]/)[0]);
	readonly base = new URL("./", import.meta.url).href;
	readonly browser = whichBrowser();
	readonly hooks = (globalThis as { bunixTest?: TestHooks }).bunixTest ?? {};
	readonly machines = new Machines(root, Date.now, (id) => holds(lockName(id)));
	/** Machines that start only with an older version of the page. */
	older: OldMachine[] = [];
	site!: Site;
	config!: Config;
	content!: Content;
	/** The release of the site now. Null: there is no internet, and it is not kept. */
	newest: Release | null = null;
	record: MachineRecord | null = null;
	session: Session | null = null;
	/** Work on the files of the machine without a session. Another tab gets the machine after it. */
	busy: Promise<unknown> = Promise.resolve();
	/** The kernel and the scripts of the machine are kept, so it starts without the site as soon as its image is complete. */
	kept = false;
	/** A machine of the browser that this page cannot open. */
	broken: string | null = null;
	claim: Claim | null = null;
	screen: Screen | null = null;
	readonly steps = new Steps();
	readonly status = new Status();
	readonly look = new Look(this.base);
	readonly programs = new Programs(this);
	readonly menu = new Menu(this);
	readonly desktop = new DesktopSlot(this);
	readonly setup = new Setup(this);
	/** The release of the machine that setup makes. */
	release: Release | null = null;
	/** The last lines of the logs, for a report. */
	log: string[] = [];
	#warnings: Problem[] = [];
	#toldRelay = false;
	#relay = "";

	/** The page has a way out for all programs. */
	get hasRelay(): boolean {
		return this.relay.length > 0 || !!this.config.relayFile;
	}
	get relay(): string[] {
		return getNote("relay") ?? [this.config.relay ?? []].flat();
	}
	/** The site has a mirror of the Debian archive that a page can read. */
	get hasMirror(): boolean {
		return "deb.debian.org" in (this.config.hosts ?? {});
	}

	note(line: string): void {
		this.log.push(`${new Date().toISOString().slice(11, 19)} ${line}`);
		if (this.log.length > 200) this.log.shift();
	}

	async load(): Promise<void> {
		onView((v) => this.look.view(v));
		({ site: this.site, config: this.config } = await loadSite(this.page));
		if (await updatePage(this.site.build)) return;
		watchInstall(this.menu, () => this.installed());
		this.content = new Content({ page: this.page, mirrors: this.config.mirrors, spare: this.config.spare });
		// Before the look at the space: what cut work left can be what fills the drive.
		await this.#tidy();
		// A failure here is a failure: a browser that cannot say what it has is not an empty browser.
		const files = "storage" in navigator, [facts, all, cut, space] = await Promise.all([
			probe(new URL("probe-worker.js", this.base)),
			files ? this.machines.list((id, e) => this.note(`machine ${id} cannot be read: ${faultOf(e).detail}`)).catch((e) => ({ fault: faultOf(e), machine: (e as { machine?: string }).machine ?? null })) : [],
			files ? this.machines.unfinished().catch(() => []) : [], freeSpace(),
		]);
		const list = Array.isArray(all) ? all : [];
		const broken: string[] = [];
		if ("storage" in navigator) this.older = await root().then((d) => oldMachines(d, (id) => broken.push(id))).catch((e) => (broken.push(faultOf(e).detail), []));
		// Edge can take it from the page, from the worker, or from both.
		const jspi = facts.jspi && typeof WebAssembly === "object" && "Suspending" in WebAssembly;
		const look = (free: number | null) => judge({
			...facts, jspi, browser: this.browser, secure: isSecureContext, isolated: crossOriginIsolated, free, hasDisk: list.length + cut.length + this.older.length > 0, host: location.host,
			basics: "locks" in navigator && typeof Worker === "function" && "storage" in navigator,
		});
		const release = this.content.release(this.site.release).then((r) => {
			// A machine that runs already gets it at its next clean end.
			if (this.session) this.session.o.newest = r;
			return this.newest = r;
		}, (e) => (this.note(`the release of the site: ${faultOf(e).detail}`), null));
		let problems = look(space);
		// A cut import can leave a large image that no machine has.
		if (problems.some((p) => p.id === "space") && await release) problems = look(await this.clean().then(() => freeSpace(), () => space));
		this.note(`${this.browser.name} ${this.browser.version}, ${Math.round(facts.speed / 1e6)} M turns, files ${facts.files ?? "ok"}, isolated ${crossOriginIsolated}, build ${this.site.build}, ${list.length} machines`);
		if (problems.some((p) => p.stops)) return showProblems(words.cannotStart, problems.filter((p) => p.stops), this.log.join("\n"));
		const wanted = new URLSearchParams(location.search).get("m"), last = this.older.find((m) => (wanted ? m.id === wanted : m.used > (list[0]?.used ?? 0)));
		// More than one, and the address names none: the user says which.
		const asks = new URLSearchParams(location.search), count = list.length + cut.length + this.older.length, another = asks.has("new") && count > 0;
		if (!wanted && !another && (count > 1 || count && asks.has("home"))) return new Home(this).open();
		if (last && !another) return this.#toVersion(last);
		// The address can name one machine. Then the page says what is with that one, and with no other.
		const cannot = wanted && isId(wanted) ? await this.machines.get(wanted).then(() => null, faultOf) : null;
		if (cannot) return this.fail(cannot, wanted);
		if (!Array.isArray(all) && !wanted) return this.fail(all.fault, all.machine);
		// A new Linux can start beside it, but the user must know that the old one is not gone.
		if (broken.length) {
			this.note(`older machines that cannot be read: ${broken.join(", ")}`);
			problems.push({ id: "older", stops: false, text: words.olderBroken, steps: [] });
		}
		this.#warnings = problems;
		const record = wanted ? [...list, ...cut].find((r) => r.id === wanted) : list[0] ?? cut[0];
		if (wanted && !record) return this.fail({ code: "machine-gone", detail: `no machine ${wanted.slice(0, 40)}` });
		if (record && !another) return this.open(record);
		const r = await release;
		const free = await this.clean().then(() => freeSpace(), () => space);
		if (!r) return this.fail({ code: navigator.onLine ? "content-missing" : "content-offline", detail: "no release" });
		await this.setup.open(r, problems, free, another);
	}

	/** Remove what cut work of earlier visits left. Machines of other tabs hold their lock. */
	async #tidy(): Promise<void> {
		if (!("locks" in navigator && "storage" in navigator)) return;
		await this.machines.sweep(async (id, work) => {
			await navigator.locks.request(lockName(id), { ifAvailable: true }, async (l) => { if (l) await alone(lockName(id), work); });
		}, (id, e) => this.note(`machine ${id} cannot be removed now: ${faultOf(e).detail}`)).catch((e) => this.note(`sweep: ${faultOf(e).detail}`));
		await dropStages().catch(() => {});
	}

	/** Go to the version of the page that made the machine. This tab must not hold it. */
	async #toVersion(m: OldMachine): Promise<void> {
		this.steps.begin(words.older, "unknown");
		const path = await versionFor(m, this.content);
		if (!path) return this.fail({ code: navigator.onLine ? "release-old" : "content-offline", detail: `no version of the page for machine ${m.id}: protocol ${m.protocol}, release ${m.release}` });
		location.replace(new URL(`${path}?m=${m.id}`, this.page));
	}

	/** Take a machine for this tab, and start it. */
	async open(record: MachineRecord): Promise<void> {
		this.record = record;
		this.claim = await Claim.take(lockName(record.id), this.leave, this.lost).catch((e) => {
			if (e instanceof KeptError) return null;
			throw e;
		});
		await this.#go();
	}

	/** This tab has the machine now, or not. An unfinished setup goes on. Another tab may have finished it in the meantime: then the machine starts. */
	async #go(): Promise<void> {
		const { claim, record } = this;
		if (record!.setup && claim?.held) {
			const now = await this.machines.enter(record!.id);
			if (this.claim !== claim) return;
			if (!now) return location.reload();
			this.record = now;
			if (now.setup) return this.setup.resume(now);
		}
		await this.start();
	}

	/** Another tab asked for the machine. If it cannot be saved, it stays here, and this rejects. */
	readonly leave = async (lose: boolean) => {
		cover(words.saving);
		this.programs.end();
		// What setup has done is on the disk, so its hand-over loses nothing.
		try {
			await (this.setup.busy ? this.setup.leave(lose) : this.session?.leave(lose));
		} catch (e) {
			cover("");
			notice("leave", `${words.staysHere} ${words.codes[faultOf(e).code] ?? ""}`);
			throw e;
		}
		// The files that are being deleted: the lock stays until they are gone.
		await this.busy.catch(() => {});
		this.#gone();
	};

	/** Another tab took the machine, because this one did not answer. */
	readonly lost = () => {
		this.programs.end();
		if (this.setup.busy) this.setup.lost();
		void this.session?.end();
		this.#gone();
	};

	/** The machine is in another tab. `kept`: that tab keeps it, because it cannot save it or does not answer. */
	#other(kept: KeptError | null = null): void {
		const t = this.record?.setup ? words.setupElsewhere : words.elsewhere, why = kept?.code ? `${words.staysThere} ${words.codes[kept.code] ?? ""}` : words.noAnswer;
		el("other-title").textContent = t.title;
		el("other-text").textContent = t.text;
		el("take").textContent = t.take;
		el("take-lose").textContent = t.lose;
		el("other-why").textContent = kept ? `${why} ${words.takeLoses}` : "";
		el("take-lose").hidden = !kept;
		show("other");
	}

	#gone(): void {
		this.session = null;
		this.claim = null;
		cover("");
		dropNotice();
		this.#other();
	}

	/** Get the machine from another tab. `lose`: also when that tab cannot save its programs. */
	async takeOver(lose = false): Promise<void> {
		if (!this.record) return location.reload();
		this.steps.begin(words.moves, "unknown");
		try {
			this.claim = await Claim.takeOver(lockName(this.record.id), this.leave, this.lost, lose);
		} catch (e) {
			if (e instanceof KeptError) return this.#other(e);
			throw e;
		}
		await this.#go();
	}

	/** The address can name a machine that is not the one of this tab any more. */
	#address(): void {
		if (new URLSearchParams(location.search).has("m")) history.replaceState(null, "", this.page);
	}

	/** Make a new machine from the golden one and start it, with no question. The build uses it, and tests do. */
	async first(system?: string): Promise<void> {
		this.steps.begin(words.first, "unknown");
		try {
			const release = this.newest ??= await this.content.release(this.site.release), id = newId();
			this.claim = await Claim.take(lockName(id), this.leave, this.lost);
			this.#address();
			this.record = await this.content.hold(() => this.machines.create({ id, release, system: system ?? release.system }));
			await this.start(true);
		} catch (e) {
			this.fail(faultOf(e));
		}
	}

	/** Start or go on. Only the tab that has the machine can do it. */
	async start(fresh = false): Promise<void> {
		await this.session?.end();
		const { claim } = this, { id } = this.record!;
		if (!claim?.held) {
			this.claim = null;
			return this.#other();
		}
		if (!fresh) this.steps.begin(words.starts, "unknown");
		const has = await (async () => (fresh || await this.machines.enter(id)) && this.machines.startWith(id, (d) => this.content.release(d)))().catch((e) => {
			if (this.claim === claim) throw e;
		});
		// Another tab took the machine in the meantime.
		if (this.claim !== claim) return;
		// It was erased before this tab got it.
		if (!has) return location.reload();
		const { record, release } = has;
		this.record = record;
		if (!runsHere(release, record.system)) {
			claim.release();
			this.claim = null;
			return this.#toVersion({ id, used: record.used, protocol: release.systems[record.system]?.protocol ?? 0, release: record.release });
		}
		const s = this.begin(record, release, fresh, this.hooks.session);
		await s.start();
		if (s.state !== "running") return;
		void this.#keep();
		if (s.record.change) notice("programs", text.programs.cut, [{ text: text.programs.goOn, run: () => void this.programs.run(s.record.change!) }]);
	}

	/** Make a session. Its terminal and its events belong to the page from now on. */
	begin(record: MachineRecord, release: Release, fresh: boolean, o: Partial<SessionOptions> = {}): Session {
		// Setup starts Linux several times. The user must see the text of the last start only.
		if (this.setup.busy) this.screen?.clear();
		const s = this.session = new Session({
			host: pageHost(), machines: this.machines, content: this.content, record, release, newest: this.newest, fresh, config: this.config,
			page: this.page, base: this.base, relay: this.relay, open: (x) => Machine.open(x), pageState: () => this.screen?.save() ?? "", machine: this.hooks.machine, extra: this.hooks.extra, ...o,
		});
		this.#listen(s);
		this.look.machine(record);
		return s;
	}

	/** Setup has ended: show the machine that runs. */
	async reveal(): Promise<void> {
		await this.look.cover();
		// In that time another tab can have taken it.
		const s = this.session;
		if (!s) return;
		this.look.machine(s.record);
		this.#show(s, true);
		void this.#keep();
		void this.#settle(s, s.record);
	}

	/**
	 * Ask the browser to keep the files. Chrome and Edge decide without a
	 * question, and can say yes at a later visit. The user hears of a "no" once,
	 * and not on the first day.
	 */
	async #keep(): Promise<void> {
		const { session: s } = this, kept = await persistDisks().catch(() => false), asked = getNote("asked");
		this.note(`the browser ${kept ? "keeps" : "does not promise to keep"} the files`);
		if (kept || asked.keep || !s || s.record.visits.resumed + s.record.visits.started < KEEP_VISITS) return;
		await new Promise((r) => setTimeout(r, KEEP_MS));
		if (this.session !== s || s.state !== "running") return;
		setNote("asked", { ...asked, keep: true });
		notice("keep", words.notKept, [this.menu.install ? { text: words.install, run: () => this.menu.do("install") } : { text: words.saveFile, run: () => this.menu.do("save") }]);
	}

	/** The user installed the page. Only the browser can say if it now keeps the files. */
	async installed(): Promise<void> {
		const kept = await persistDisks().catch(() => false);
		notice("keep", kept ? words.kept : words.notPromised, kept ? [] : [{ text: words.saveFile, run: () => this.menu.do("save") }]);
	}

	/** The machine has reached its prompt: keep what a start without internet needs, and drop what nobody needs. */
	async #settle(s: Session, record: MachineRecord): Promise<void> {
		this.record = record;
		const { release, system } = s;
		try {
			// One after the other: each is a whole file in memory for some time.
			const bad: string[] = [];
			for (const d of [system.kernel, system.runtime, ...system.packs]) await this.content.keep(part(release, d)).catch((e) => {
				bad.push(d);
				this.note(`a part is not kept: ${faultOf(e).code}: ${faultOf(e).detail}`);
			});
			// Without a pack Linux is only slower.
			this.kept = ![system.kernel, system.runtime].some((d) => bad.includes(d));
			const gone = await this.clean();
			this.note(`the parts for a start without internet are ${this.kept ? "" : "not "}kept${gone?.length ? `; ${gone.length} old ones are gone` : ""}`);
		} catch (e) {
			this.note(`the parts are not kept: ${faultOf(e).code}: ${faultOf(e).detail}`);
		}
	}

	/** Remove the content that no machine and no page needs, also that of older versions. Null: not now. Another tab uses the content, or nobody knows what the page needs, because the release of the site is not here. */
	async clean(): Promise<string[] | null> {
		setNote("oldGone", await dropOldContent(await root(), getNote("oldGone")));
		return this.newest ? await this.content.collect(async () => new Set([...await this.machines.needs(), this.site.release, ...names(this.newest)])) : null;
	}

	#terminal(): Screen {
		if (this.screen) return this.screen;
		const s = this.screen = new Screen(el("term"));
		s.onInput = (d) => this.session?.write(d);
		s.onSize = (cols, rows) => this.session?.machine?.resize(cols, rows);
		return s;
	}

	#listen(s: Session): void {
		const on = <T>(type: string, fn: (d: T) => void) => s.addEventListener(type, (e) => {
			if (this.session === s) fn((e as CustomEvent<T>).detail);
		});
		on<Parameters<Steps["at"]>[0]>("step", (x) => {
			if (x === "ready") return void this.#ready(s);
			if (this.setup.busy) return;
			this.steps.at(x);
			// A machine that starts again after a fault or a restart.
			if (document.body.dataset.view === "machine") show("steps");
		});
		on<{ done: number; all: number }>("progress", (p) => this.steps.progress(p.done, p.all));
		on<Uint8Array>("output", (d) => this.#terminal().write(d));
		on<string>("log", (l) => this.note(l));
		on<MachineStats>("stats", (x) => this.status.machine(x, s.givenBack, this.kept));
		on<NetReport>("net", (r) => this.#net(r));
		on<string>("state", (x) => this.#state(s, x));
		on<MachineRecord>("proven", (r) => { if (!this.setup.busy) void this.#settle(s, r); });
		on<Code>("off", (code) => {
			if (this.setup.busy) return this.screen?.clear();
			this.screen?.clear();
			if (code === "guest-ended") return this.menu.off(words.off);
			notice("again", code === "guest-fault" ? words.fault : words.restart);
		});
		on<Code>("went-back", () => notice("back", words.wentBack));
		on<Fault>("fail", (f) => { if (!this.setup.busy) this.fail(f); });
	}

	#ready(s: Session): void {
		if (this.setup.busy) this.#fill(s);
		else this.#show(s);
		this.note(`${s.how}${s.why ? ` (${s.why.code} ${s.why.detail})` : ""} in ${Math.round(s.readyMs)} ms`);
	}

	/** The text that the terminal had when the machine was saved. */
	#fill(s: Session): void {
		const t = this.#terminal(), { page } = s.machine?.report ?? {};
		if (s.how !== "resumed" || !page) return;
		t.write(page.text);
		t.write(base64Bytes(page.tail));
	}

	#show(s: Session, filled = false): void {
		const t = this.#terminal();
		this.desktop.reset();
		show("machine");
		t.fit();
		if (!filled) this.#fill(s);
		s.machine?.resize(t.size.cols, t.size.rows);
		t.focus();
		this.menu.watch(s);
		const { visits: v } = s.record;
		this.note(`${v.resumed} of ${v.resumed + v.started} visits before went on from the saved memory`);
		// The saved machine did not match: say why its programs are gone.
		if (s.how === "booted" && s.why && !["snapshot-none", "snapshot-unwanted"].includes(s.why.code)) notice("cold", ["snapshot-other-kernel", "snapshot-other-abi"].includes(s.why.code) ? words.newVersion : words.cold);
	}

	#state(s: Session, x: string): void {
		if (this.setup.busy) return;
		if (x === "asleep") cover(words.asleep);
		else if (x === "saving") cover(words.saving);
		else if (x === "running") cover("");
		document.body.dataset.machine = x;
		this.status.net(s.net);
	}

	#net(r: NetReport): void {
		this.status.net(r);
		const x = r.refused, s = this.session;
		if (r.relay === "on") dropNotice("relay-down");
		if (r.relay === "down" && this.#relay !== "down" && s?.typed && navigator.onLine) notice("relay-down", words.relayDown);
		this.#relay = r.relay;
		if (!x || !s?.typed || this.#toldRelay) return;
		// Only for what the user started, not for a service of the system. One notice for each visit is enough: the status line stays.
		this.#toldRelay = true;
		notice("relay", refusedText(x.host, x.port), [{ text: words.setRelay, run: () => this.menu.do("relay") }]);
	}

	/** Delete a machine. A worker that just ended gives its files back some time later, and until then the browser does not delete them. */
	async removeMachine(id: string, how: { broken?: boolean; setup?: boolean } = {}): Promise<void> {
		for (let i = 0; ; i++) {
			try {
				return await this.machines.remove(id, how);
			} catch (e) {
				if (i > 100 || faultOf(e).code === "state") throw e;
				await new Promise((next) => setTimeout(next, 100));
			}
		}
	}

	/** Delete a machine that is not the one of this tab. If another tab has it, this rejects. */
	async removeOther({ id }: MachineRecord): Promise<void> {
		const claim = await Claim.take(lockName(id), async () => { throw new CodedError("disk-in-use", "the files are being deleted"); }, () => {});
		if (!claim || !await claim.alone(() => this.removeMachine(id))) throw new CodedError("disk-in-use", "another tab has it");
		claim.release();
	}

	/** `broken`: the machine that cannot be opened, if it is not the one of this tab. */
	fail(f: Fault, broken: string | null = null): void {
		this.broken = broken;
		this.note(`${f.code}: ${f.detail}`);
		el("problem-open").hidden = !["content-missing", "content-offline", "machine-gone", "disk-none", "release-old"].includes(f.code);
		el("problem-erase").hidden = !["disk-damaged", "disk-other", "disk-none"].includes(f.code);
		showProblems(words.failed, [{ id: f.code, stops: true, text: say(f.code, navigator.onLine), steps: [] }, ...this.#warnings.filter((w) => w.id === "low")], this.log.join("\n"));
	}
}

const app = new App();
(globalThis as { bunix?: App }).bunix = app;
const run = (work: Promise<void>) => void work.catch((e) => app.fail(faultOf(e)));
el("on").onclick = () => run(app.start());
el("take").onclick = () => run(app.takeOver());
el("take-lose").onclick = () => run(app.takeOver(true));
el("cover").onclick = () => {
	void app.session?.wake();
	app.screen?.focus();
};
el("again").onclick = () => (app.claim && app.record?.state === "ready" ? run(app.start()) : location.assign(app.page));
// The tab closes, or the page loads again. The machine is saved here, and the next visit goes on at this moment. A
// browser waits about 1 s for the first event and 0.5 s for the second one.
addEventListener("beforeunload", () => {
	const s = app.session;
	if (s?.saveNow(900) === undefined) return;
	// Another tab of the window asked a question, and the user stays.
	setTimeout(() => s.machine?.goOn(), 1500);
});
addEventListener("pagehide", () => app.session?.saveNow(450));
// The browser kept the page, and the user comes back to it.
addEventListener("pageshow", (e) => { if (e.persisted) app.session?.machine?.goOn(); });
app.load().catch((e: Error) => {
	app.note(e.stack ?? String(e));
	app.fail(faultOf(e));
});
