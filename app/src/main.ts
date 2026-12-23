// SPDX-License-Identifier: 0BSD
// The page. It checks the browser, picks the machine, takes it for this tab,
// starts it and shows it. A machine that is there starts without a question;
// the first one waits for the button. `?m=ID` picks one of several.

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
import { lockName, Machines, names, type MachineRecord } from "./machines.ts";
import { Menu } from "./menu.ts";
import type { NetReport } from "./net-worker.ts";
import { base64Bytes, part, type Release } from "./release.ts";
import type { SessionOptions } from "./session-options.ts";
import { Session } from "./session.ts";
import { loadSite, type Config, type Site } from "./site.ts";
import { Status } from "./status.ts";
import { dropStages, getNote, setNote } from "./store.ts";
import { Screen } from "./terminal.ts";
import { cover, dropNotice, el, notice, show, showProblems, showWarnings, Steps } from "./ui.ts";
import { updatePage, watchInstall } from "./update.ts";
import { dropOldContent, oldMachines, runsHere, versionFor, type OldMachine } from "./versions.ts";
import { noRelayText, refusedText, say, words } from "./words.ts";

/** A test sets it before the page loads. */
interface TestHooks {
	machine?: Partial<MachineOptions>;
	session?: Partial<SessionOptions>;
	extra?: object;
}

const root = async () => await storageRoot(BUCKET) as unknown as FileSystemDirectoryHandle;

export class App {
	readonly page = new URL("./", location.href.split(/[?#]/)[0]);
	readonly base = new URL("./", import.meta.url).href;
	readonly browser = whichBrowser();
	readonly hooks = (globalThis as { bunixTest?: TestHooks }).bunixTest ?? {};
	readonly machines = new Machines(root);
	/** Machines that start only with an older version of the page. */
	older: OldMachine[] = [];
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
		({ site: this.site, config: this.config } = await loadSite(this.page));
		if (await updatePage(this.site.build)) return;
		watchInstall(this.menu, () => this.installed());
		this.content = new Content({ page: this.page, mirrors: this.config.mirrors, spare: this.config.spare });
		// A failure here is a failure: a browser that cannot say what it has is not an empty browser.
		const [facts, all, free] = await Promise.all([probe(new URL("probe-worker.js", this.base)), "storage" in navigator ? this.machines.list((id, e) => this.note(`machine ${id} cannot be read: ${faultOf(e).detail}`)).catch((e) => faultOf(e)) : [], freeSpace()]);
		const list = Array.isArray(all) ? all : [];
		const broken: string[] = [];
		if ("storage" in navigator) this.older = await root().then((d) => oldMachines(d, (id) => broken.push(id))).catch((e) => (broken.push(faultOf(e).detail), []));
		// Edge can take it from the page, from the worker, or from both.
		const jspi = facts.jspi && typeof WebAssembly === "object" && "Suspending" in WebAssembly;
		const problems = judge({
			...facts, jspi, browser: this.browser, secure: isSecureContext, isolated: crossOriginIsolated, free, hasDisk: list.length + this.older.length > 0, host: location.host,
			basics: "locks" in navigator && typeof Worker === "function" && "storage" in navigator,
		});
		this.note(`${this.browser.name} ${this.browser.version}, ${Math.round(facts.speed / 1e6)} M turns, files ${facts.files ?? "ok"}, isolated ${crossOriginIsolated}, build ${this.site.build}, ${list.length} machines`);
		// Before the look at the space: what cut work left can be what fills the drive.
		void this.#tidy();
		if (problems.some((p) => p.stops)) return showProblems(words.cannotStart, problems.filter((p) => p.stops), this.log.join("\n"));
		const wanted = new URLSearchParams(location.search).get("m"), last = this.older.find((m) => (wanted ? m.id === wanted : m.used > (list[0]?.used ?? 0)));
		if (last) return this.#toVersion(last);
		if (!Array.isArray(all)) return this.fail(all);
		// A new Linux can start beside it, but the user must know that the old one is not gone.
		if (broken.length) {
			this.note(`older machines that cannot be read: ${broken.join(", ")}`);
			problems.push({ id: "older", stops: false, text: words.olderBroken, steps: [] });
		}
		this.#warnings = problems;
		showWarnings(problems);
		const release = this.content.release(this.site.release).then((r) => (this.newest = r), (e) => (this.note(`the release of the site: ${faultOf(e).detail}`), null));
		const record = wanted ? list.find((r) => r.id === wanted) : list[0];
		if (wanted && !record) return this.fail({ code: "machine-gone", detail: `no machine ${wanted.slice(0, 40)}` });
		if (record) return this.open(record);
		const r = await release;
		// A cut import can leave a large image that no machine has.
		void this.clean().catch(() => {});
		if (!r) return this.fail({ code: navigator.onLine ? "content-missing" : "content-offline", detail: "no release" });
		this.menu.systems(r);
		el("first-net").textContent = this.hasRelay ? "" : noRelayText(this.hasMirror);
		show("front");
	}

	/** Remove what cut work of earlier visits left. Machines of other tabs hold their lock. */
	async #tidy(): Promise<void> {
		await this.machines.sweep(async (id, work) => {
			await navigator.locks.request(lockName(id), { ifAvailable: true }, async (l) => { if (l) await work(); });
		}).catch((e) => this.note(`sweep: ${faultOf(e).detail}`));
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
		this.claim = await Claim.take(lockName(record.id), this.leave, this.lost);
		if (!this.claim) return show("other");
		await this.start();
	}

	/** Another tab asked for the machine. */
	readonly leave = async () => {
		cover(words.saving);
		await this.session?.leave();
		this.#gone();
	};

	/** Another tab took the machine, because this one did not answer. */
	readonly lost = () => {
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
		if (now?.state !== "ready") return location.reload();
		this.record = now;
		await this.start();
	}

	/** Show another machine, whose files are ready. */
	async show(id: string, claim: Claim | null, title: string): Promise<void> {
		this.record = await this.machines.get(id);
		this.claim = claim;
		this.screen?.clear();
		this.steps.begin(title, "unknown");
		await this.start(false, false);
	}

	/** Make a new machine and start it. */
	async first(): Promise<void> {
		this.steps.begin(words.first, "unknown");
		try {
			const release = this.newest ??= await this.content.release(this.site.release), id = newId();
			this.claim = await Claim.take(lockName(id), this.leave, this.lost);
			this.record = await this.content.hold(() => this.machines.create({ id, release, system: this.menu.system ?? release.system }));
			await this.start(true);
		} catch (e) {
			this.fail(faultOf(e));
		}
	}

	/** Start or go on. The page has the claim. */
	async start(fresh = false, title = true): Promise<void> {
		this.session?.end();
		if (!fresh && title) this.steps.begin(words.starts, "unknown");
		const record = this.record!, claim = this.claim, release = await this.machines.release(record.id);
		// Another tab took the machine in the meantime.
		if (this.claim !== claim || this.record !== record) return;
		if (!release) return this.fail({ code: "content-missing", detail: `machine ${record.id} has no release` });
		if (!runsHere(release, record.system)) {
			claim?.release();
			this.claim = null;
			return this.#toVersion({ id: record.id, used: record.used, protocol: release.systems[record.system]?.protocol ?? 0, release: record.release });
		}
		const s = this.session = new Session({
			host: pageHost(), machines: this.machines, content: this.content, record, release, newest: this.newest, fresh, config: this.config,
			page: this.page, base: this.base, relay: this.relay, open: (o) => Machine.open(o), pageState: () => this.screen?.save() ?? "", machine: this.hooks.machine, extra: this.hooks.extra, ...this.hooks.session,
		});
		this.#listen(s);
		await s.start();
		if (s.state === "running") await this.#keep(fresh);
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
		const { release, system } = s;
		try {
			const kept = await Promise.allSettled([system.kernel, system.runtime, ...system.packs].map((d) => this.content.keep(part(release, d))));
			for (const k of kept) if (k.status === "rejected") this.note(`a part is not kept: ${faultOf(k.reason).code}: ${faultOf(k.reason).detail}`);
			const gone = await this.clean();
			this.note(`the parts for a start without internet are kept${gone?.length ? `; ${gone.length} old ones are gone` : ""}`);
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
		on<MachineRecord>("proven", (r) => void this.#settle(s, r));
		on<Code>("off", (code) => {
			this.screen?.clear();
			if (code === "guest-ended") return this.menu.off(words.off);
			notice("again", code === "guest-fault" ? words.fault : words.restart);
		});
		on<Code>("went-back", () => notice("back", words.wentBack));
		on<Fault>("fail", (f) => this.fail(f));
	}

	#ready(s: Session): void {
		const t = this.#terminal();
		this.desktop.reset();
		show("machine");
		t.fit();
		const { page } = s.machine?.report ?? {};
		if (s.how === "resumed" && page) {
			t.write(page.text);
			t.write(base64Bytes(page.tail));
		}
		s.machine?.resize(t.size.cols, t.size.rows);
		t.focus();
		this.menu.watch(s);
		const { visits: v } = s.record;
		this.note(`${v.resumed} of ${v.resumed + v.started} visits before went on from the saved memory`);
		this.note(`${s.how}${s.why ? ` (${s.why.code} ${s.why.detail})` : ""} in ${Math.round(s.readyMs)} ms`);
		// The saved machine did not match: say why its programs are gone.
		if (s.how === "booted" && s.why && !["snapshot-none", "snapshot-unwanted"].includes(s.why.code)) notice("cold", words.cold);
	}

	#state(s: Session, x: string): void {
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

	fail(f: Fault): void {
		this.note(`${f.code}: ${f.detail}`);
		el("problem-open").hidden = !["content-missing", "content-offline", "machine-gone", "disk-none", "release-old"].includes(f.code);
		el("problem-erase").hidden = !["disk-damaged", "disk-other", "disk-none"].includes(f.code);
		showProblems(words.failed, [{ id: f.code, stops: true, text: say(f.code, navigator.onLine), steps: [] }, ...this.#warnings.filter((w) => w.id === "low")], this.log.join("\n"));
	}
}

const app = new App();
(globalThis as { bunix?: App }).bunix = app;
el("start").onclick = () => void app.first();
el("on").onclick = () => void app.start();
el("take").onclick = () => void app.takeOver();
el("cover").onclick = () => {
	void app.session?.wake();
	app.screen?.focus();
};
el("again").onclick = () => (app.claim && app.record?.state === "ready" ? void app.start() : location.assign(app.page));
// The tab closes, or the page loads again. The machine is saved here, and the next visit goes on at this moment. A
// browser waits about 1 s for the first event and 0.5 s for the second one.
addEventListener("beforeunload", () => {
	const s = app.session;
	if (s?.saveNow(900) === undefined) return;
	// Another tab of the window asked a question, and the user stays.
	setTimeout(() => s.machine?.goOn(), 1500);
});
addEventListener("pagehide", () => app.session?.saveNow(450));
app.load().catch((e: Error) => {
	app.note(e.stack ?? String(e));
	app.fail(faultOf(e));
});
