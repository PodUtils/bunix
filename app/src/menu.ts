// SPDX-License-Identifier: 0BSD
// The actions of the user on the machine: save, open, restart, turn off,
// erase, the relay, and the reports of the disk.

import { DiskControl } from "../../disk/src/control.ts";
import { CodedError, faultOf } from "../../mem/src/codes.ts";
import { Claim } from "./claim.ts";
import { openCopy, openSaved, saveMachine } from "./files.ts";
import { diskRef, lockName } from "./machines.ts";
import type { App } from "./main.ts";
import { part } from "./release.ts";
import type { Session } from "./session.ts";
import { hasPickers } from "./storage.ts";
import { getNote, setNote } from "./store.ts";
import { ask, dialog, dropNotice, el, notice, show } from "./ui.ts";
import { noRelayText, say, size, words } from "./words.ts";

export type Do = "save" | "open" | "relay" | "memory" | "folders" | "copy" | "restart" | "install" | "erase" | "off";

/** The event of Chromium that lets the page offer the installation. */
interface InstallPrompt extends Event {
	prompt(): Promise<{ outcome: string }>;
}

/** Work of the guest while the page is hidden that is worth a notification. */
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

	constructor(app: App) {
		this.app = app;
		el("m-save").onclick = () => void this.do("save");
		el("m-off").onclick = () => void this.do("off");
		el("m-more").onclick = () => this.#more();
		el("s-net").onclick = () => void this.do("relay");
		el("do-copy").hidden = !app.offered.copy || !hasPickers();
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
		el("more-about").textContent = words.about(
			part(r, p.image).title, session?.memoryMiB ?? p.memoryMiB, s ? size(s.dataBytes) : null,
			record?.started?.kernel, !!session && this.app.offline.state.ready,
		);
		void this.#others();
		dialog("d-more").showModal();
	}

	/** The other machines of this browser. The address of the page says which one it opens. */
	async #others(): Promise<void> {
		const { app } = this, all = (await app.machines.list().catch(() => [])).filter((r) => r.id !== app.record?.id);
		el("others").hidden = !all.length;
		el("others-list").replaceChildren(...all.map((r) => {
			const li = document.createElement("li"), a = document.createElement("a"), when = document.createElement("span");
			a.href = `?m=${r.id}`;
			a.textContent = `${words.openOther} ${r.id.slice(0, 6)}`;
			when.textContent = `${words.lastUsed} ${new Date(r.used).toLocaleString()}`;
			li.append(a, when);
			return li;
		}));
	}

	async do(what: Do): Promise<void> {
		await this.#try(what, this[`_${what}`]());
	}

	/** Say it when an order of the user did not work. */
	async #try(what: string, work: Promise<void>): Promise<void> {
		await work.catch((e) => {
			const f = faultOf(e);
			this.app.note(`${what}: ${f.code}: ${f.detail}`);
			notice(what, `${words.didNotWork} ${f.code === "unknown" ? "" : say(f.code, navigator.onLine)}`);
		});
	}

	off(text: string): void {
		el("off-text").textContent = text;
		show("off");
	}

	async _off(): Promise<void> {
		if (await ask(...words.confirmOff)) await this.app.session?.powerOff();
	}

	async _restart(): Promise<void> {
		if (await ask(...words.confirmRestart)) await this.app.session?.restart();
	}

	async _install(): Promise<void> {
		const e = this.install;
		this.setInstall(null);
		await e?.prompt();
	}

	_save(): Promise<void> {
		return saveMachine(this.app);
	}

	_open(): Promise<void> {
		return openSaved(this.app);
	}

	async _erase(): Promise<void> {
		const { app } = this, id = app.record?.id ?? app.broken;
		if (!id || !(await ask(...words.confirmErase, true))) return;
		// Another tab took it while the question was open, or has the one that this page cannot open.
		if (app.record ? app.record.id !== id || !app.claim : !(app.claim = await Claim.take(lockName(id), app.leave, app.lost))) return;
		const claim = app.claim!, last = app.session?.end();
		app.session = null;
		app.screen?.clear();
		dropNotice();
		app.steps.begin(words.erased, "unknown");
		try {
			// The lock stays until the files are gone, also when another tab asks for it now.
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
		// Another Linux of this browser, or setup. The address can still name the one that is gone.
		location.assign(app.page);
	}

	async _relay(): Promise<void> {
		const d = dialog("d-relay"), input = el<HTMLInputElement>("relay");
		input.value = this.app.relay.join(" ");
		el("relay-bad").hidden = true;
		const ways = this.app.session?.net?.ways ?? [];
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

	memory(atLeast = 0): Promise<void> {
		return this.app.storageUi.limits(atLeast);
	}

	_copy(): Promise<void> {
		return openCopy(this.app);
	}

	async _folders(): Promise<void> {
		this.app.storageUi.folders();
	}

	/** Listen to the disk of a machine, and to its work while the page is hidden. */
	watch(s: Session): void {
		this.#disk?.close();
		const disk = this.#disk = new DiskControl(diskRef(s.record.id));
		disk.onReport = (r) => {
			if (r.type === "error") notice("disk", words.diskError, [{ text: words.saveFile, run: () => this.do("save") }]);
			else if (r.type === "space") {
				if (r.state === "ok") dropNotice("space");
				else notice("space", r.state === "low" ? words.low : words.stalled, r.state === "low" ? [] : [{ text: words.tryAgain, run: () => disk.retry() }], r.state === "low" ? words.close : "");
			}
		};
		let busySince = 0, wanted = false;
		s.addEventListener("stats", (e) => {
			const x = (e as CustomEvent<{ busy: number; quietSince: number | null }>).detail, now = Date.now(), hidden = document.visibilityState === "hidden";
			if (x.quietSince === null) busySince ||= now;
			const long = busySince && now - busySince > LONG_JOB_MS;
			if (hidden && long) wanted = true;
			if (x.quietSince !== null) {
				if (hidden && long && typeof Notification === "function" && Notification.permission === "granted") {
					const n = new Notification(words.notificationTitle, { body: words.jobDone, icon: new URL("icon-192.png", this.app.page).href, tag: "job" });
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

	/** Only after Linux worked in the background: then the permission has a use, and the user sees which. */
	#askNotify(): void {
		const asked = getNote("asked");
		if (typeof Notification !== "function" || Notification.permission !== "default" || asked.notify) return;
		notice("notify", words.notify, [{ text: words.allow, run: () => Notification.requestPermission() }], words.storage.notNow);
		setNote("asked", { ...asked, notify: true });
	}
}
