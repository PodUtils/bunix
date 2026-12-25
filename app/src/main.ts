// SPDX-License-Identifier: 0BSD
// The page. It checks the browser, picks the machine, takes it for this tab,
// starts it and shows it. A machine that is there starts without a question.
// Without one, setup makes the first (setup/). `?m=ID` picks one of several.

import { newId } from "../../disk/src/machine.ts";
import { CodedError, faultOf, type Code, type Fault } from "../../mem/src/codes.ts";
import { storageRoot } from "../../mem/src/files.ts";
import { Machine, type MachineOptions, type MachineStats } from "../../mem/src/machine.ts";
import { PROTOCOL } from "../../mem/src/protocol.ts";
import { again, newPlace } from "./again.ts";
import { whichBrowser } from "./browser.ts";
import { freeSpace, judge, probe, type Problem } from "./checks.ts";
import { alone, Claim, holds, keepForTab, KeptError, lastOfTab } from "./claim.ts";
import { BUCKET, Content, silentMs } from "./content.ts";
import { DesktopSlot } from "./desktop.ts";
import { pageHost } from "./host.ts";
import { Home } from "./home.ts";
import { dropImports } from "./import-files.ts";
import { askWithout, dropQuestion, fetching, showWithout, type LayerNews } from "./incomplete.ts";
import { afterInstall, keepFiles } from "./keep.ts";
import { saveAtTheEnd } from "./leaving.ts";
import { Look } from "./look.ts";
import { isId, lockName, Machines, opens, usual, type MachineRecord } from "./machines.ts";
import { Menu } from "./menu.ts";
import { NetNotices } from "./net-notices.ts";
import type { NetReport } from "./net-worker.ts";
import { Offline } from "./offline.ts";
import { base64Bytes, type Release } from "./release.ts";
import type { SessionOptions } from "./session-options.ts";
import { Session } from "./session.ts";
import { Programs } from "./setup/programs.ts";
import { Setup } from "./setup/setup.ts";
import { text } from "./setup/words.ts";
import { loadSite, type Config, type Site } from "./site.ts";
import { Status } from "./status.ts";
import { forgetHandles, hasPickers } from "./storage.ts";
import { StoragePage } from "./storage-page.ts";
import { StorageUi } from "./storage-ui.ts";
import { dropStages, getNote } from "./store.ts";
import { Screen } from "./terminal.ts";
import { cover, dropNotice, el, notice, onView, show, showProblems, Steps } from "./ui.ts";
import { typedOf } from "./typed-page.ts";
import { entryBuild, shellKept, updatePage, watchInstall } from "./update.ts";
import { say, words } from "./words.ts";

/** A test sets it before the page loads. */
interface TestHooks {
	machine?: Partial<MachineOptions>;
	session?: Partial<SessionOptions>;
	extra?: object;
}

const root = async () => await storageRoot(BUCKET) as unknown as FileSystemDirectoryHandle;
/** After this time without a byte the page says it. */
const SILENT_MS = 20_000;

export class App {
	readonly page = new URL("./", location.href.split(/[?#]/)[0]);
	readonly base = new URL("./", import.meta.url).href;
	readonly browser = whichBrowser();
	readonly hooks = (globalThis as { bunixTest?: TestHooks }).bunixTest ?? {};
	readonly machines = new Machines(root, Date.now, (id) => holds(lockName(id)));
	site!: Site;
	config!: Config;
	content!: Content;
	/** The release of the site now. Null: there is no internet, and it is not kept. */
	newest: Release | null = null;
	record: MachineRecord | null = null; session: Session | null = null;
	busy: Promise<unknown> = Promise.resolve(); // Work on the files of the machine without a session. Another tab gets the machine after it.
	/** What a start without internet still needs. */
	readonly offline = new Offline({ shell: () => shellKept(this.site.build, this.page), log: (l) => this.note(l), settle: () => new Promise((go) => setTimeout(go, 3000)) });
	broken: string | null = null; // A machine of the browser that this page cannot open.
	claim: Claim | null = null; screen: Screen | null = null;
	readonly storage = new StoragePage(this.machines);
	/** Running from a file waits for its test in Edge. */
	readonly offered = { copy: true, place: false };
	/** `look` before `typed`: keys that came before this script go through `typed` at once, and `look` hears of them. */
	readonly steps = new Steps(); readonly look = new Look(this.base); readonly typed = typedOf(this);
	readonly status = new Status(); readonly programs = new Programs(this);
	readonly menu = new Menu(this); readonly storageUi = new StorageUi(this);
	readonly desktop = new DesktopSlot(this); readonly setup = new Setup(this);
	/** The release of the machine that setup makes. */
	release: Release | null = null;
	/** The last lines of the logs, for a report. */
	log: string[] = []; #warnings: Problem[] = [];
	readonly #notices = new NetNotices(() => void this.menu.do("relay"));
	/** True when the kernel and the scripts of the machine are kept. */
	#keeps: Promise<boolean> = Promise.resolve(false);
	/** When the start got its last bytes of the ready machine, and the step that runs. */
	#heard = 0; #step = "";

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
		onView((v) => (this.look.view(v), this.typed.view(v)));
		({ site: this.site, config: this.config } = await loadSite(this.page, entryBuild()));
		if (await updatePage(this.site.build)) return;
		watchInstall(this.menu, () => afterInstall(this));
		this.machines.onRemove = forgetHandles;
		this.storage.addEventListener("log", (e) => this.note((e as CustomEvent<string>).detail));
		this.content = new Content({ page: this.page, mirrors: this.config.mirrors, spare: this.config.spare });
		// Before the look at the space: what cut work left can be what fills the drive.
		await this.#tidy();
		// A failure here is a failure: a browser that cannot say what it has is not an empty browser.
		const files = "storage" in navigator, [facts, all, space] = await Promise.all([
			probe(new URL("probe-worker.js", this.base)),
			files ? this.machines.both((id, e) => this.note(`machine ${id} cannot be read: ${faultOf(e).detail}`)).catch((e) => ({ fault: faultOf(e), machine: (e as { machine?: string }).machine ?? null })) : { ready: [], cut: [] },
			freeSpace(),
		]);
		const { ready: list, cut } = "ready" in all ? all : { ready: [], cut: [] };
		// Edge can take it from the page, from the worker, or from both.
		const jspi = facts.jspi && typeof WebAssembly === "object" && "Suspending" in WebAssembly;
		const look = (free: number | null) => judge({
			...facts, jspi, browser: this.browser, secure: isSecureContext, isolated: crossOriginIsolated, free, hasDisk: list.length + cut.length > 0, host: location.host,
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
		const asks = new URLSearchParams(location.search), mine = asks.size ? null : lastOfTab(), count = list.length + cut.length, another = asks.has("new") && count > 0;
		const wanted = asks.get("m") ?? [...list, ...cut].find((r) => r.id === mine)?.id ?? null;
		// More than one, and the address names none: the user says which.
		if (!wanted && !another && (count > 1 || count && asks.has("home"))) return new Home(this).open();
		// The address can name one machine. Then the page says what is with that one, and with no other.
		const named = wanted && isId(wanted) ? await this.machines.get(wanted).then((r) => (r && opens(r) ? r : null), faultOf) : null;
		if (named && "code" in named) return this.fail(named, wanted);
		if ("fault" in all && !wanted) return this.fail(all.fault, all.machine);
		this.#warnings = problems; setInterval(() => this.#look(), 2000);
		const record = wanted ? named : list[0] ?? cut[0];
		if (wanted && !record) return this.fail({ code: "machine-gone", detail: `no machine ${wanted.slice(0, 40)}` });
		if (record && !another) return this.open(record);
		// The look takes seconds on a slow drive, so only a clean-up that removed something is a reason for a second one.
		const r = await release, gone = await this.clean().catch(() => null), free = gone?.length ? await freeSpace() : space;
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
		await dropImports().catch((e) => this.note(`imports: ${faultOf(e).detail}`));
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
		dropQuestion();
		cover(words.saving);
		await this.programs.end(true);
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
		dropQuestion();
		void this.programs.end();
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
		this.offline.end();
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
			const id = newId();
			this.claim = await Claim.take(lockName(id), this.leave, this.lost);
			this.#address();
			this.record = await this.content.hold(async () => this.machines.create({ id, release: this.newest ??= await this.content.release(this.site.release), system: system ?? this.newest.system }));
			await this.start(true);
		} catch (e) {
			this.fail(faultOf(e));
		}
	}

	/** Start or go on. Only the tab that has the machine can do it. */
	async start(fresh = false): Promise<void> {
		// At once: what the user types from now on is for this Linux, and waits for it.
		this.typed.hold();
		if (!fresh && this.claim?.held) this.steps.begin(words.starts, "unknown");
		await this.session?.end();
		const { claim } = this, { id } = this.record!;
		if (!claim?.held) {
			this.claim = null;
			return this.#other();
		}
		const has = await (async () => (fresh || await this.machines.enter(id)) && this.machines.startWith(id, (d) => this.content.release(d)))().catch((e) => {
			if (this.claim === claim) throw e;
		});
		// A page with a newer protocol starts this machine with the release of the site, and cannot without it.
		if (has && has.release.systems[has.record.system]!.protocol !== PROTOCOL) this.newest ??= await this.content.release(this.site.release).catch(() => null);
		// Another tab took the machine in the meantime.
		if (this.claim !== claim) return;
		// It was erased before this tab got it.
		if (!has) return location.reload();
		const { record, release } = has;
		this.record = record;
		const s = this.begin(record, release, fresh, this.hooks.session);
		await s.start();
		if (s.state !== "running") return;
		void keepFiles(this);
		void this.programs.start(s).catch((e: Error) => this.note(`programs: ${e.message}`));
	}

	/** Make a session. Its terminal and its events belong to the page from now on. */
	begin(record: MachineRecord, release: Release, fresh: boolean, o: Partial<SessionOptions> = {}): Session {
		// Setup starts Linux several times. The user must see the text of the last start only.
		if (this.setup.busy) this.screen?.clear();
		const s = this.session = new Session({
			host: pageHost(), machines: this.machines, content: this.content, record, release, newest: this.newest, fresh, config: this.config,
			page: this.page, base: this.base, relay: this.relay, open: (x) => Machine.open(x), storage: (r, x) => this.storage.order(r, x),
			pageState: () => this.screen?.save() ?? "", machine: this.hooks.machine, extra: this.hooks.extra, without: askWithout, ...o,
		});
		this.#listen(s);
		this.storage.watch(s);
		keepForTab(record.id); this.look.machine(record);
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
		void keepFiles(this);
		void this.#settle(s.record);
	}

	/** The machine has reached its prompt: keep what a start without internet needs, and drop what nobody needs. */
	async #settle(record: MachineRecord): Promise<void> {
		this.record = record;
		try {
			if (!(await this.#keeps)) return;
			const gone = await this.clean();
			this.note(`the parts for a start without internet are kept${gone?.length ? `; ${gone.length} old ones are gone` : ""}`);
		} catch (e) {
			this.note(`the parts are not kept: ${faultOf(e).code}: ${faultOf(e).detail}`);
		}
	}

	/** Remove the content that no machine and no page needs. Null: not now. Another tab uses the content, or nobody knows what the page needs, because the release of the site is not here. */
	async clean(): Promise<string[] | null> {
		const { newest } = this;
		return newest && await this.content.collect(async () => new Set([...await this.machines.needs(), this.site.release, ...usual(newest)]));
	}

	#terminal(): Screen {
		if (this.screen) return this.screen;
		const s = this.screen = new Screen(el("term"));
		s.onInput = (d) => this.typed.input(d);
		s.onSize = (cols, rows) => this.session?.machine?.resize(cols, rows);
		return s;
	}

	#listen(s: Session): void {
		const on = <T>(type: string, fn: (d: T) => void) => s.addEventListener(type, (e) => {
			if (this.session === s) fn((e as CustomEvent<T>).detail);
		});
		on<Parameters<Steps["at"]>[0]>("step", (x) => {
			this.#heard = performance.now();
			this.#step = x;
			if (x === "kernel") this.typed.hold();
			if (x === "ready") return void this.#ready(s);
			if (this.setup.busy) return;
			this.steps.at(x);
			// A machine that starts again after a fault or a restart.
			if (document.body.dataset.view === "machine") show("steps");
		});
		on<{ done: number; all: number }>("progress", (p) => {
			this.steps.progress(p.done, p.all);
			this.#heard = performance.now();
		});
		on<LayerNews>("layer", (l) => (this.#heard = performance.now(), this.steps.more(fetching(l, s))));
		on<Uint8Array>("output", (d) => (this.#terminal().write(d), this.typed.output(d)));
		on<string>("log", (l) => this.note(l));
		on<MachineStats>("stats", (x) => this.#stats(x, s));
		on<NetReport>("net", (r) => {
			this.status.net(r);
			this.#notices.report(r, s.typed);
		});
		on<string>("state", (x) => this.#state(s, x));
		on<MachineRecord>("proven", (r) => { if (!this.setup.busy) void this.#settle(r); });
		on<Code>("off", (code) => {
			this.screen?.clear();
			if (this.setup.busy) return;
			if (code === "guest-ended") return this.menu.off(words.off);
			notice(code === "guest-fault" ? "fault" : "again", code === "guest-fault" ? words.fault : words.restart);
		});
		on<Code>("went-back", () => notice("back", words.wentBack));
		on<Fault>("fail", (f) => { if (!this.setup.busy) this.fail(f); });
	}

	#stats(x: MachineStats, s: Session): void {
		this.offline.stats(x);
		this.status.machine(x, s.givenBack, this.offline.state);
		// A program of Linux waits for a part of the system.
		if ((x.image?.stuckMs ?? 0) > SILENT_MS) notice("silent", words.silent, [{ text: words.tryAgain, run: () => this.retry() }], "");
		else dropNotice("silent");
	}

	/** The steps of a start say it when the site sends nothing. */
	#look(): void {
		if (document.body.dataset.view !== "steps") return;
		// A machine that opens its disks has no numbers yet, and it waits only for the first piece of each one.
		const stats = this.session?.machine?.stats, opens = this.#step === "memory" || !stats && ["disk", "boot"].includes(this.#step);
		const ms = Math.max(silentMs(), opens ? performance.now() - this.#heard : 0, stats?.image?.stuckMs ?? 0);
		this.steps.silent(ms > SILENT_MS, () => this.retry());
	}

	/** The user does not want to wait for the next try. */
	retry(): void {
		this.content.retry();
		this.offline.retry();
		void this.session?.machine?.ask("retry").catch(() => {});
	}

	#ready(s: Session): void {
		// Not only after the guest answered: it can be late because a part is missing.
		this.#keeps = this.offline.keep(this.content, s.release, s.system);
		this.#keeps.catch(() => {});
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
		this.typed.runs(s.how === "resumed");
		this.menu.watch(s);
		const { visits: v } = s.record;
		this.note(`${v.resumed} of ${v.resumed + v.started} visits before went on from the saved memory`);
		showWithout(s.without, () => void s.restart());
		// The saved machine did not match: say why its programs are gone.
		if (!s.without.length && s.how === "booted" && s.why && !["snapshot-none", "snapshot-unwanted", "snapshot-other-disk"].includes(s.why.code)) notice("cold", ["snapshot-other-kernel", "snapshot-other-abi"].includes(s.why.code) ? words.newVersion : words.cold);
	}

	#state(s: Session, x: string): void {
		if (this.setup.busy) return;
		if (x === "asleep") cover(words.asleep);
		else if (x === "saving") cover(words.saving);
		else if (x === "running") cover(""), dropNotice("again");
		document.body.dataset.machine = x;
		this.status.net(s.net);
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

	/** `broken`: the machine that cannot be opened, if it is not the one of this tab. */
	fail(f: Fault, broken: string | null = null): void {
		this.broken = broken;
		this.note(`${f.code}: ${f.detail}`);
		el("problem-file").hidden = !["disk-away", "disk-changed"].includes(f.code) || !hasPickers();
		el("problem-open").hidden = !this.content || !["content-missing", "content-offline", "machine-gone", "disk-none", "release-old"].includes(f.code);
		el("problem-erase").hidden = !["disk-damaged", "disk-other", "disk-none", "release-old"].includes(f.code);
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
el("again").onclick = () => run(again(app));
el("problem-file").onclick = () => run(newPlace(app));
saveAtTheEnd(app);
app.load().catch((e: Error) => {
	app.note(e.stack ?? String(e));
	app.fail(faultOf(e));
});
