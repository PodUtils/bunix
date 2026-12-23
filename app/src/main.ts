// SPDX-License-Identifier: 0BSD
// The page. It checks the browser, picks the machine, takes it for this tab,
// starts it and shows it. A machine that is there starts without a question.
// Without one, setup makes the first (setup/). `?m=ID` picks one of several.

import { newId } from "../../disk/src/machine.ts";
import { persistDisks } from "../../disk/src/place.ts";
import { faultOf, type Code, type Fault } from "../../mem/src/codes.ts";
import { storageRoot } from "../../mem/src/files.ts";
import { Machine, type MachineOptions, type MachineStats } from "../../mem/src/machine.ts";
import { whichBrowser } from "./browser.ts";
import { freeSpace, judge, probe, type Problem } from "./checks.ts";
import { Claim } from "./claim.ts";
import { BUCKET, Content } from "./content.ts";
import { DesktopSlot } from "./desktop.ts";
import { pageHost } from "./host.ts";
import { isId, lockName, Machines, type MachineRecord } from "./machines.ts";
import { Menu } from "./menu.ts";
import type { NetReport } from "./net-worker.ts";
import { part, type Release } from "./release.ts";
import { Session, type SessionOptions } from "./session.ts";
import { Setup } from "./setup/setup.ts";
import { loadSite, type Config, type Site } from "./site.ts";
import { Status } from "./status.ts";
import { dropStages, getNote } from "./store.ts";
import { Screen } from "./terminal.ts";
import { cover, dropNotice, el, notice, show, showProblems, Steps } from "./ui.ts";
import { updatePage, watchInstall } from "./update.ts";
import { refusedText, say, words } from "./words.ts";

/** A test sets it before the page loads. */
interface TestHooks {
	machine?: Partial<MachineOptions>;
	session?: Partial<SessionOptions>;
	extra?: object;
	/** Runs in each start of a setup, when Linux has answered. */
	started?: (m: Machine) => Promise<void>;
}

export class App {
	readonly page = new URL("./", location.href.split(/[?#]/)[0]);
	readonly base = new URL("./", import.meta.url).href;
	readonly browser = whichBrowser();
	readonly hooks = (globalThis as { bunixTest?: TestHooks }).bunixTest ?? {};
	readonly machines = new Machines(async () => await storageRoot(BUCKET) as unknown as FileSystemDirectoryHandle);
	site!: Site;
	config!: Config;
	content!: Content;
	/** The release of the site now. Null: there is no internet, and it is not kept. */
	newest: Release | null = null;
	record: MachineRecord | null = null;
	session: Session | null = null;
	claim: Claim | null = null;
	screen: Screen | null = null;
	readonly steps = new Steps();
	readonly status = new Status();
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
	#then: (() => Promise<void>) | null = null;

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
		({ site: this.site, config: this.config } = await loadSite(this.page));
		if (await updatePage(this.site.build)) return;
		watchInstall(this.menu, () => this.installed());
		this.content = new Content({ page: this.page, mirrors: this.config.mirrors ?? [] });
		// A failure here is a failure: a browser that cannot say what it has is not an empty browser.
		const files = "storage" in navigator, [facts, all, cut] = await Promise.all([
			probe(new URL("probe-worker.js", this.base)), files ? this.machines.list().catch((e) => faultOf(e)) : [], files ? this.machines.unfinished().catch(() => []) : [],
		]);
		const list = Array.isArray(all) ? all : [];
		// What a cut work left takes space, so it goes away before the page asks for the free space.
		if (!list.length) await this.#tidy();
		const free = await freeSpace();
		// Edge can take it from the page, from the worker, or from both.
		const jspi = facts.jspi && typeof WebAssembly === "object" && "Suspending" in WebAssembly;
		const problems = judge({
			...facts, jspi, browser: this.browser, secure: isSecureContext, isolated: crossOriginIsolated, free, hasDisk: list.length + cut.length > 0, host: location.host,
			basics: "locks" in navigator && typeof Worker === "function" && "storage" in navigator,
		});
		this.note(`${this.browser.name} ${this.browser.version}, ${Math.round(facts.speed / 1e6)} M turns, files ${facts.files ?? "ok"}, isolated ${crossOriginIsolated}, build ${this.site.build}, ${list.length} machines`);
		if (problems.some((p) => p.stops)) return showProblems(words.cannotStart, problems.filter((p) => p.stops), this.log.join("\n"));
		if (!Array.isArray(all)) return this.fail(all);
		this.#warnings = problems;
		if (list.length) void this.#tidy();
		const release = this.content.release(this.site.release).then((r) => (this.newest = r), (e) => (this.note(`the release of the site: ${faultOf(e).detail}`), null));
		const wanted = new URLSearchParams(location.search).get("m"), record = (isId(wanted) ? list.find((r) => r.id === wanted) : null) ?? list[0] ?? null;
		if (record ?? cut[0]) return this.open(record ?? cut[0]!);
		const r = await release;
		if (!r) return this.fail({ code: navigator.onLine ? "content-missing" : "content-offline", detail: "no release" });
		await this.setup.open(r, problems, free);
	}

	/** Remove what cut work of earlier visits left. Machines of other tabs hold their lock. */
	async #tidy(): Promise<void> {
		await this.machines.sweep(async (id, work) => {
			await navigator.locks.request(lockName(id), { ifAvailable: true }, async (l) => { if (l) await work(); });
		}).catch((e) => this.note(`sweep: ${faultOf(e).detail}`));
		await dropStages().catch(() => {});
	}

	/** Take a machine for this tab, and start it. */
	async open(record: MachineRecord): Promise<void> {
		this.record = record;
		this.claim = await Claim.take(lockName(record.id), this.leave, this.lost);
		if (!this.claim) return show("other");
		await (record.setup ? this.setup.resume(record) : this.start());
	}

	/** Another tab asked for the machine. */
	readonly leave = async () => {
		cover(words.saving);
		if (this.setup.busy) await this.setup.leave();
		else await this.session?.leave();
		this.#gone();
	};

	/** Another tab took the machine, because this one did not answer. */
	readonly lost = () => {
		if (this.setup.busy) void this.setup.leave();
		this.session?.end();
		this.#gone();
	};

	#gone(): void {
		this.session = null;
		this.claim = null;
		cover("");
		dropNotice();
		show("other");
	}

	async takeOver(): Promise<void> {
		if (!this.record) return location.reload();
		this.steps.begin(words.moves, "unknown");
		this.claim = await Claim.takeOver(lockName(this.record.id), this.leave, this.lost);
		// The other tab may have erased it, or changed its record.
		const now = await this.machines.get(this.record.id);
		if (now?.state !== "ready" && !now?.setup) return location.reload();
		this.record = now;
		await (now.setup ? this.setup.resume(now) : this.start());
	}

	/** Show another machine, whose files are ready. `then` runs when it has reached its prompt. */
	async show(o: { id: string; claim: Claim | null; title: string; then: () => Promise<void> }): Promise<void> {
		this.record = await this.machines.get(o.id);
		this.claim = o.claim;
		this.screen?.clear();
		this.#then = o.then;
		this.steps.begin(o.title, "unknown");
		await this.start(false, false);
	}

	/** Make a new machine from the golden one and start it, with no question. The build uses it, and tests do. */
	async first(system?: string): Promise<void> {
		this.steps.begin(words.first, "unknown");
		try {
			const release = this.newest ??= await this.content.release(this.site.release), id = newId();
			this.claim = await Claim.take(lockName(id), this.leave, this.lost);
			this.record = await this.machines.create({ id, release, system: system ?? release.system });
			await this.start(true);
		} catch (e) {
			this.fail(faultOf(e));
		}
	}

	/** Start or go on. The page has the claim. */
	async start(fresh = false, title = true): Promise<void> {
		this.session?.end();
		if (!fresh && title) this.steps.begin(words.starts, "unknown");
		const record = this.record!, release = await this.machines.release(record.id);
		if (!release) return this.fail({ code: "content-missing", detail: `machine ${record.id} has no release` });
		const s = this.begin(record, release, fresh, this.hooks.session);
		await s.start();
		if (s.state === "running") await this.#keep(fresh);
	}

	/** Make a session. Its terminal and its events belong to the page from now on. */
	begin(record: MachineRecord, release: Release, fresh: boolean, o: Partial<SessionOptions> = {}): Session {
		const s = this.session = new Session({
			host: pageHost(), machines: this.machines, content: this.content, record, release, newest: this.newest, fresh, config: this.config,
			page: this.page, base: this.base, relay: this.relay, open: (x) => Machine.open(x), machine: this.hooks.machine, extra: this.hooks.extra, ...o,
		});
		this.#listen(s);
		return s;
	}

	/** Setup has ended: show the machine that runs. */
	reveal(): void {
		const s = this.session!;
		this.#show(s);
		void this.#keep(true);
		void this.#settle(s, s.record);
	}

	/** Ask the browser to keep the files. Chrome and Edge decide without a question, and can say yes at a later visit. */
	async #keep(first: boolean): Promise<void> {
		const kept = await persistDisks().catch(() => false);
		this.note(`the browser ${kept ? "keeps" : "does not promise to keep"} the files`);
		if (first && !kept) notice("keep", words.notKept, [this.menu.install ? { text: words.install, run: () => this.menu.do("install") } : { text: words.saveFile, run: () => this.menu.do("save") }]);
	}

	/** The user installed the page. Only the browser can say if it now keeps the files. */
	async installed(): Promise<void> {
		const kept = await persistDisks().catch(() => false);
		notice("keep", kept ? words.kept : words.notPromised, kept ? [] : [{ text: words.saveFile, run: () => this.menu.do("save") }]);
	}

	/** The machine has reached its prompt: keep what a start without internet needs, and drop what nobody needs. */
	async #settle(s: Session, record: MachineRecord): Promise<void> {
		this.record = record;
		const { release, system } = s, then = this.#then;
		this.#then = null;
		await then?.().catch((e) => this.note(`the old machine stays: ${faultOf(e).detail}`));
		try {
			for (const d of [system.kernel, system.runtime, ...system.packs]) await this.content.keep(part(release, d));
			const needed = await this.machines.needs();
			if (this.newest) for (const d of [this.site.release, ...Object.keys(this.newest.parts)]) needed.add(d);
			// Without the release of the site nobody knows what the page still needs.
			const gone = this.newest ? await this.content.collect(needed) : [];
			this.note(`the parts for a start without internet are kept${gone.length ? `; ${gone.length} old ones are gone` : ""}`);
		} catch (e) {
			this.note(`the parts are not kept: ${faultOf(e).code}: ${faultOf(e).detail}`);
		}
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
		on<MachineStats>("stats", (x) => this.status.machine(x, s.givenBack));
		on<NetReport>("net", (r) => this.#net(r));
		on<string>("state", (x) => this.#state(s, x));
		on<MachineRecord>("proven", (r) => { if (!this.setup.busy) void this.#settle(s, r); });
		on<(p: Promise<unknown>) => void>("save", (add) => add(this.machines.keepScreen(s.record.id, this.screen?.save() ?? "")));
		on<Code>("off", (code) => {
			if (this.setup.busy) return this.screen?.clear();
			void this.machines.keepScreen(s.record.id, "").catch(() => {});
			this.screen?.clear();
			if (code === "guest-ended") return this.menu.off(words.off);
			notice("again", code === "guest-fault" ? words.fault : words.restart);
		});
		on<Code>("went-back", () => notice("back", words.wentBack));
		on<Fault>("fail", (f) => { if (!this.setup.busy) this.fail(f); });
	}

	async #ready(s: Session): Promise<void> {
		const t = this.#terminal();
		if (s.how === "resumed") t.write(await this.machines.screen(s.record.id).catch(() => ""));
		if (!this.setup.busy) this.#show(s);
		this.note(`${s.how}${s.why ? ` (${s.why.code} ${s.why.detail})` : ""} in ${Math.round(s.readyMs)} ms`);
	}

	#show(s: Session): void {
		const t = this.#terminal();
		this.desktop.reset();
		show("machine");
		t.fit();
		s.machine?.resize(t.size.cols, t.size.rows);
		t.focus();
		this.menu.watch(s);
		const { visits: v } = s.record;
		this.note(`${v.resumed} of ${v.resumed + v.started} visits before went on from the saved memory`);
		// The saved machine did not match: say why its programs are gone.
		if (s.how === "booted" && s.why && !["snapshot-none", "snapshot-unwanted"].includes(s.why.code)) notice("cold", words.cold);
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
	async removeMachine(id: string): Promise<void> {
		for (let i = 0; ; i++) {
			try {
				return await this.machines.remove(id);
			} catch (e) {
				if (i > 100) throw e;
				await new Promise((r) => setTimeout(r, 100));
			}
		}
	}

	fail(f: Fault): void {
		this.note(`${f.code}: ${f.detail}`);
		el("problem-erase").hidden = !["disk-damaged", "disk-other", "disk-none"].includes(f.code);
		showProblems(words.failed, [{ id: f.code, stops: true, text: say(f.code, navigator.onLine), steps: [] }, ...this.#warnings.filter((w) => w.id === "low")], this.log.join("\n"));
	}
}

const app = new App();
(globalThis as { bunix?: App }).bunix = app;
el("on").onclick = () => void app.start();
el("take").onclick = () => void app.takeOver();
el("cover").onclick = () => {
	void app.session?.wake();
	app.screen?.focus();
};
el("again").onclick = () => (app.claim && app.record?.state === "ready" ? void app.start() : location.reload());
app.load().catch((e: Error) => {
	app.note(e.stack ?? String(e));
	app.fail(faultOf(e));
});
