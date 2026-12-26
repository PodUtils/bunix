// SPDX-License-Identifier: 0BSD
// The actions of the user on the machine: save, open, restart, turn off,
// erase, the relay, and the reports of the disk.

import { DiskControl } from "../../disk/src/control.ts";
import { Claim } from "./claim.ts";
import { attachPageHelp, faultGuide, noticeGuide } from "./help.ts";
import type { App } from "./main.ts";
import type { Session } from "./session.ts";
import { CodedError, faultOf } from "../../mem/src/codes.ts";
import { openSaved, saveMachine } from "./files.ts";
import { diskRef, lockName } from "./machines.ts";
import { part, type Release } from "./release.ts";
import { exportSetup } from "./setup/export.ts";
import { getNote, setNote } from "./store.ts";
import { ask, dialog, dropNotice, el, notice, pickFile, show } from "./ui.ts";
import { noRelayText, say, size, words } from "./words.ts";

export type Do = "save" | "open" | "relay" | "memory" | "restart" | "install" | "erase" | "off" | "home" | "programs" | "recipe";

interface InstallPrompt extends Event {
	prompt(): Promise<{ outcome: string }>;
}

interface FileLaunch {
	setConsumer(receive: (launch: { files?: FileSystemFileHandle[] }) => void): void;
}

const LONG_JOB_MS = 60_000;

export function relayAddresses(text: string): string[] | null {
	const list = text.split(/[\s,]+/).filter(Boolean);
	const good = list.every((a) => /^wss:\/\/[^/]+/.test(a) || /^ws:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(a));
	return good ? list.map((a) => (a.endsWith("/") ? a : `${a}/`)) : null;
}

export class Menu {
	readonly app: App;
	install: InstallPrompt | null = null;
	#disk: DiskControl | null = null;
	#fileWork: Promise<void> | null = null;

	constructor(app: App) {
		this.app = app;
		attachPageHelp(() => app.newest);
		if (new URLSearchParams(location.search).has("open-file")) this.#fileLaunch();
		el("m-save").onclick = () => void this.do("save");
		el("m-off").onclick = () => void this.do("off");
		el("m-more").onclick = () => this.#more();
		el("s-net").onclick = () => void this.do("relay");
		el("problem-save").onclick = () => void this.do("save");
		el("problem-erase").onclick = () => void this.do("erase");
		el("problem-open").onclick = () => void this.do("open");
		for (const b of document.querySelectorAll<HTMLElement>("[data-do]")) b.onclick = () => {
			el<HTMLDialogElement>("d-more").close();
			void this.do(b.dataset.do as Do);
		};
	}

	setInstall(e: InstallPrompt | null): void {
		this.install = e;
		const b = document.querySelector<HTMLElement>("[data-do=install]")!;
		b.hidden = (b.nextElementSibling as HTMLElement).hidden = !e;
	}

	#more(): void {
		const { session, newest, record } = this.app, s = session?.machine?.stats, r = session?.release ?? newest, p = session?.system ?? r?.systems[r.system];
		if (!r || !p) return;
		const title = part(r, p.image).title ?? "Debian";
		el("more-about").textContent = [
			`${title}, ${session?.memoryMiB ?? p.memoryMiB} MB of memory at most`, ...(s ? [`${size(s.dataBytes)} of changes on the drive`] : []),
			...(record?.started?.kernel ? [`Linux ${record.started.kernel}`] : []),
		].join(", ") + (session && this.app.offline.state.ready ? `. ${words.offlineReady}` : ".");
		const programs = document.querySelector<HTMLElement>("[data-do=programs]")!.closest("li")!;
		programs.hidden = !this.app.programs.can;
		el("recipe-choice").hidden = session?.state !== "running";
		el("recipe-manual").hidden = Object.hasOwn(p.agent.limits, "manual");
		dialog("d-more").showModal();
	}

	async do(what: Do): Promise<void> {
		await this.#try(what, this[`_${what}`]());
	}

	async #try(what: string, work: Promise<void>): Promise<void> {
		await work.catch((e) => {
			const f = faultOf(e);
			this.app.note(`${what}: ${f.code}: ${f.detail}`);
			notice(what, `${words.didNotWork} ${what === "recipe" ? f.detail : f.code === "unknown" ? "" : say(f.code, navigator.onLine)}`, [], undefined,
				Object.hasOwn(words.codes, f.code) ? faultGuide(f.code) : noticeGuide(what));
		});
	}

	off(text: string): void {
		el("off-text").textContent = text;
		show("off");
	}

	async _off(): Promise<void> {
		if (await ask("Turn off your Linux?", "Your open programs will close. Your files stay. You can also just close the tab instead.", "Turn off")) await this.app.session?.powerOff();
	}

	async _restart(): Promise<void> {
		if (await ask("Restart your Linux?", "Your open programs will close. Your files stay.", "Restart")) await this.app.session?.restart();
	}

	async _install(): Promise<void> {
		const e = this.install;
		this.setInstall(null);
		await e?.prompt();
	}

	async _programs(): Promise<void> {
		await this.app.programs.open();
	}

	_recipe(): Promise<void> {
		return exportSetup(this.app);
	}

	async _home(): Promise<void> {
		await this.app.session?.sleep();
		location.assign("?home");
	}

	#file(work: () => Promise<void>): Promise<void> {
		if (this.#fileWork) return this.#fileWork;
		return this.#fileWork = work().finally(() => { this.#fileWork = null; });
	}

	_save(): Promise<void> {
		return this.#file(() => saveMachine(this.app));
	}

	_open(): Promise<void> {
		return this.#file(async () => {
			const file = await pickFile();
			if (file) await this.#openCopy(file);
		});
	}

	async #openCopy(file: File): Promise<void> {
		const source = el("open-source");
		source.textContent = file.name;
		try { await openSaved(this.app, file); }
		finally { source.hidden = true; source.textContent = ""; }
	}

	#fileLaunch(): void {
		const launch = (window as Window & { launchQueue?: FileLaunch }).launchQueue;
		const pick = [{ text: words.pickCopy, run: () => this.do("open") }];
		let queue = Promise.resolve();
		const receive = async (handle: FileSystemFileHandle) => {
			if (document.body.dataset.view === "problem") return notice("open", words.launchBlocked);
			if (!handle.name.toLowerCase().endsWith(".bunix")) return notice("open", words.pickAgain, pick);
			while (this.#fileWork) await this.#fileWork.catch(() => {});
			let question: HTMLDialogElement | null;
			while ((question = document.querySelector<HTMLDialogElement>("dialog[open]"))) {
				await new Promise<void>(done => question!.addEventListener("close", () => done(), { once: true }));
			}
			await this.#file(async () => this.#openCopy(await handle.getFile()));
		};
		// The welcome page or the computer list is ready after the startup checks.
		const ready = () => {
			if (document.body.dataset.view === "wait") return;
			observer.disconnect();
			if (!launch) return notice("open", words.pickAgain, pick);
			launch.setConsumer(({ files }) => {
				for (const handle of files ?? []) {
					queue = queue.then(() => receive(handle)).catch(() => notice("open", words.launchFailed, pick));
				}
			});
		};
		const observer = new MutationObserver(ready);
		observer.observe(document.body, { attributes: true, attributeFilter: ["data-view"] });
		ready();
	}

	async _erase(): Promise<void> {
		const { app } = this, id = app.record?.id ?? app.broken;
		if (!id || !(await ask("Delete this Linux?", "This deletes all its files and programs from this browser, and nobody can bring them back. To keep a copy, choose \"Save to a file\" first.", "Delete", true))) return;
		if (app.record ? app.record.id !== id || !app.claim : !(app.claim = await Claim.take(lockName(id), app.leave, app.lost))) return;
		const claim = app.claim!, last = app.session?.end();
		app.session = null;
		app.screen?.clear();
		dropNotice();
		app.steps.begin(words.erased, "unknown");
		try {
			await (app.busy = (async () => {
				await last;
				if (!await claim.alone(() => app.removeMachine(id, { broken: !app.record }))) throw new CodedError("disk-in-use", "another tab has the files of the machine open");
			})());
		} catch (e) {
			if (app.claim === claim) app.fail(faultOf(e), app.record ? null : id);
			return;
		}
		app.record = null;
		app.broken = null;
		claim.release();
		if (app.claim !== claim) return;
		location.assign(app.page);
	}

	async _relay(): Promise<void> {
		const d = dialog("d-relay"), input = el<HTMLInputElement>("relay");
		input.value = this.app.relay.join(" ");
		el("relay-bad").hidden = true;
		const net = this.app.session?.net;
		const ways = net?.ways ?? [];
		const detail = el("relay-refused");
		detail.hidden = !net?.refused;
		detail.textContent = net?.refused ? words.lastRefusal(net.refused) : "";
		el("relay-none").textContent = ways.length ? ways.map((w) => `${words.ways[w.name]}: ${words.wayState[w.state]}`).join(" ") : this.app.hasRelay ? "" : noRelayText(this.app.hasMirror);
		el("relay-ok").onclick = () => {
			const list = relayAddresses(input.value);
			el("relay-bad").hidden = list !== null;
			if (!list) return;
			setNote("relay", list);
			this.app.session?.setRelay(list);
			dropNotice("relay");
			d.close();
		};
		d.showModal();
	}

	_memory(): Promise<void> {
		return this.memory();
	}

	async memory(atLeast = 0): Promise<void> {
		const { session } = this.app;
		if (!session) return;
		const d = dialog("d-memory"), pick = el<HTMLSelectElement>("memory"), now = session.memoryMiB, usual = session.system.memoryMiB;
		const sizes = [...new Set([usual, now, 768, 1024, 1536, 2048, 3072])].sort((a, b) => a - b);
		pick.replaceChildren(...sizes.map((n) => new Option(n === usual ? `${n} MB (normal)` : `${n} MB`, String(n), false, n === now)));
		if (atLeast > now) pick.value = String(sizes.find((n) => n >= atLeast) ?? sizes.at(-1));
		el("memory-text").textContent = words.memory;
		el("memory-ok").onclick = () => {
			d.close();
			const n = Number(pick.value);
			if (n !== now) void this.#try("memory", session.restart(n === usual ? null : n));
		};
		d.showModal();
	}

	watch(s: Session): void {
		this.#disk?.close();
		const disk = this.#disk = new DiskControl(diskRef(s.record.id));
		disk.onReport = (r) => {
			if (r.type === "error") notice("disk", words.diskError, [{ text: words.saveFile, run: () => this.do("save") }]);
			else if (r.type === "space") {
				if (r.state === "ok") dropNotice("space");
				else notice("space", r.state === "low" ? words.low : words.stalled, r.state === "low" ? [] : [{ text: words.tryAgain, run: () => disk.retry() }], r.state === "low" ? words.close : "", r.state === "low" ? "faults/low" : "faults/disk-full");
			}
		};
		let busySince = 0, wanted = false;
		s.addEventListener("stats", (e) => {
			const x = (e as CustomEvent<{ busy: number; quietSince: number | null }>).detail, now = Date.now(), hidden = document.visibilityState === "hidden";
			if (x.quietSince === null) busySince ||= now;
			const long = busySince && now - busySince > LONG_JOB_MS;
			if (hidden && long) wanted = true;
			if (x.quietSince !== null) {
				if (hidden && long && Notification.permission === "granted") {
					const n = new Notification("Linux", { body: words.jobDone, icon: new URL("icon-192.png", this.app.page).href, tag: "job" });
					n.onclick = () => { focus(); n.close(); };
				}
				busySince = 0;
			}
			if (!hidden && wanted) {
				wanted = false;
				this.#askNotify();
			}
		});
	}

	#askNotify(): void {
		const asked = getNote("asked");
		if (typeof Notification !== "function" || Notification.permission !== "default" || asked.notify) return;
		notice("notify", words.notify, [ { text: "Allow", run: () => Notification.requestPermission() } ], "Not now");
		setNote("asked", { ...asked, notify: true });
	}
}
