// SPDX-License-Identifier: 0BSD
// The page. It checks the browser, takes the machine for this tab, starts it
// and shows it. A machine that is on the disk starts without a question; the
// first one waits for the button.

import { findDisk, persistDisks } from "../../disk/src/place.ts";
import { Machine, type MachineOptions, type MachineStats } from "../../mem/src/machine.ts";
import { whichBrowser } from "./browser.ts";
import { freeSpace, judge, probe, type Problem } from "./checks.ts";
import { Claim } from "./claim.ts";
import { DesktopSlot } from "./desktop.ts";
import { Menu } from "./menu.ts";
import type { NetReport } from "./net-worker.ts";
import { Session, type SessionOptions } from "./session.ts";
import { DISK_PATH, loadSite, type Config, type Site } from "./site.ts";
import { Status } from "./status.ts";
import { dropExport, getNote, keepScreen, keptScreen, setNote } from "./store.ts";
import { Screen } from "./terminal.ts";
import { cover, el, notice, dropNotice, show, showProblems, showWarnings, Steps } from "./ui.ts";
import { updatePage, watchInstall } from "./update.ts";
import { MSG, noRelayText, refusedText, RELAY_DOWN, size, whyFailed } from "./words.ts";

/** A test sets it before the page loads. */
interface TestHooks {
	machine?: Partial<MachineOptions>;
	session?: Partial<SessionOptions>;
	/** More plain data for the hooks of the kernel's worker. */
	extra?: object;
}

export class App {
	readonly page = new URL("./", location.href);
	readonly base = new URL("./", import.meta.url).href;
	readonly browser = whichBrowser();
	readonly hooks = (globalThis as { bunixTest?: TestHooks }).bunixTest ?? {};
	site!: Site;
	config!: Config;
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
		return "deb.debian.org" in (this.config.mirrors ?? {});
	}

	note(line: string): void {
		this.log.push(`${new Date().toISOString().slice(11, 19)} ${line}`);
		if (this.log.length > 200) this.log.shift();
	}

	async load(): Promise<void> {
		({ site: this.site, config: this.config } = await loadSite(this.page));
		if (await updatePage(this.site.build)) return;
		watchInstall(this.menu, () => this.installed());
		const [facts, disk, free] = await Promise.all([probe(new URL("probe-worker.js", this.base)), findDisk(DISK_PATH).catch(() => null), freeSpace()]);
		// Edge can take it from the page, from the worker, or from both.
		const jspi = facts.jspi && typeof WebAssembly === "object" && "Suspending" in WebAssembly;
		const problems = judge({
			...facts, jspi, browser: this.browser, secure: isSecureContext, isolated: crossOriginIsolated, free, hasDisk: disk !== null, host: location.host,
			basics: "locks" in navigator && typeof Worker === "function" && "storage" in navigator,
		});
		this.note(`${this.browser.name} ${this.browser.version}, ${Math.round(facts.speed / 1e6)} M turns, files ${facts.files ?? "ok"}, isolated ${crossOriginIsolated}, build ${this.site.build}`);
		if (problems.some((p) => p.stops)) return showProblems("Linux cannot start here yet", problems.filter((p) => p.stops), this.log.join("\n"));
		this.#warnings = problems;
		showWarnings(problems);
		void dropExport();
		this.claim = await Claim.take(this.#leave, this.#lost);
		if (!this.claim) return show("other");
		if (disk) return this.start();
		el("need").textContent = size(this.site.firstBytes);
		el("rest").textContent = size(this.site.image.size);
		el("first-net").textContent = this.hasRelay ? "" : noRelayText(this.hasMirror);
		show("front");
	}

	/** Another tab asked for the machine. */
	#leave = async () => {
		cover(MSG.saving);
		await this.session?.leave();
		this.#gone();
	};

	/** Another tab took the machine, because this one did not answer. */
	#lost = () => {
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
		this.steps.begin("Linux moves to this tab", "unknown");
		this.claim = await Claim.takeOver(this.#leave, this.#lost);
		if (await findDisk(DISK_PATH)) return this.start();
		show("front");
	}

	/** Start or go on. The page has the claim. */
	async start(how: { cold?: boolean } = {}): Promise<void> {
		this.session?.end();
		const first = !(await findDisk(DISK_PATH).catch(() => null));
		this.steps.begin(first ? "Linux starts for the first time" : "Linux starts", "unknown");
		if (first) await keepScreen("");
		const s = this.session = new Session({
			site: this.site, config: this.config, page: this.page, base: this.base, relay: this.relay, open: (o) => Machine.open(o), memoryMiB: getNote("memory") ?? this.site.memoryMiB,
			image: first ? null : getNote("image"), onImage: (i) => setNote("image", i), machine: this.hooks.machine, extra: this.hooks.extra, ...how, ...this.hooks.session,
		});
		this.#listen(s);
		await s.start();
		if (s.state === "running") await this.#keep(first);
	}

	/** Ask the browser to keep the files. Chrome and Edge decide without a question, and can say yes at a later visit. */
	async #keep(first: boolean): Promise<void> {
		const kept = await persistDisks().catch(() => false);
		this.note(`the browser ${kept ? "keeps" : "does not promise to keep"} the files`);
		if (first && !kept) notice("keep", MSG.notKept, this.menu.install ? [{ text: "Install", run: () => this.menu.do("install") }] : [{ text: "Save to a file", run: () => this.menu.do("save") }]);
	}

	/** The user installed the page. Only the browser can say if it now keeps the files. */
	async installed(): Promise<void> {
		const kept = await persistDisks().catch(() => false);
		notice("keep", kept ? MSG.kept : MSG.notPromised, kept ? [] : [{ text: "Save to a file", run: () => this.menu.do("save") }]);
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
			if (document.body.dataset.view !== "machine") return;
			// A machine that starts again after a fault or a restart.
			show("steps");
		});
		on<{ done: number; all: number }>("progress", (p) => this.steps.progress(p.done, p.all));
		on<{ t: string; bytes?: number }>("note", (n) => { if (n.t === "image" && s.state === "starting") this.steps.progress(n.bytes!, 0); });
		on<Uint8Array>("output", (d) => this.#terminal().write(d));
		on<string>("log", (l) => this.note(l));
		on<MachineStats>("stats", (x) => this.status.machine(x));
		on<NetReport>("net", (r) => this.#net(r));
		on<string>("state", (x) => this.#state(s, x));
		on<(p: Promise<unknown>) => void>("save", (add) => add(keepScreen(this.screen?.save() ?? "")));
		on<string>("off", (why) => {
			void keepScreen("");
			this.screen?.clear();
			if (why === "off") return this.menu.off(MSG.off);
			notice("again", why === "restart" ? MSG.restart : MSG.fault);
		});
		on<Error>("fail", (e) => this.fail(e));
	}

	async #ready(s: Session): Promise<void> {
		const t = this.#terminal();
		this.desktop.reset();
		show("machine");
		t.fit();
		if (s.how === "resumed") t.write(await keptScreen());
		s.machine?.resize(t.size.cols, t.size.rows);
		t.focus();
		this.status.start(s);
		this.menu.watch(s);
		this.note(`${s.how}${s.why ? ` (${s.why})` : ""} in ${Math.round(s.readyMs)} ms`);
		// The saved machine did not match: say why its programs are gone.
		if (s.how === "booted" && s.why && !/there is no snapshot|fresh boot/.test(s.why)) notice("cold", MSG.cold);
	}

	#state(s: Session, x: string): void {
		if (x === "asleep") cover(MSG.asleep);
		else if (x === "saving") cover(MSG.saving);
		else if (x === "running") cover("");
		document.body.dataset.machine = x;
		this.status.net(s.net);
	}

	#net(r: NetReport): void {
		this.status.net(r);
		const x = r.refused, s = this.session;
		if (r.relay === "on") dropNotice("relay-down");
		if (r.relay === "down" && this.#relay !== "down" && s?.typed && navigator.onLine) notice("relay-down", RELAY_DOWN);
		this.#relay = r.relay;
		if (!x || !s?.typed || this.#toldRelay) return;
		// Only for what the user started, not for a service of the system. One notice for each visit is enough: the status line stays.
		this.#toldRelay = true;
		notice("relay", refusedText(x.host, x.port), [{ text: "Set a relay", run: () => this.menu.do("relay") }]);
	}

	fail(e: Error): void {
		this.note(`${e.name}: ${e.message}`);
		const damaged = /CorruptDisk|damaged|missing/.test(`${e.name} ${e.message}`);
		el("problem-erase").hidden = !damaged && !/each time/.test(whyFailed(e, navigator.onLine));
		showProblems(MSG.failed, [{ id: "failed", stops: true, text: whyFailed(e, navigator.onLine), steps: [] }, ...this.#warnings.filter((w) => w.id === "low")], this.log.join("\n"));
	}
}

const app = new App();
(globalThis as { bunix?: App }).bunix = app;
el("start").onclick = () => void app.start();
el("on").onclick = () => void app.start();
el("take").onclick = () => void app.takeOver();
el("cover").onclick = () => {
	void app.session?.wake();
	app.screen?.focus();
};
el("again").onclick = () => (app.claim ? void app.start() : location.reload());
app.load().catch((e: Error) => showProblems(MSG.failed, [{ id: "load", stops: true, text: whyFailed(e, navigator.onLine), steps: [] }], `${e.stack}\n${app.log.join("\n")}`));
