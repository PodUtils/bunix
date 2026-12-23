// SPDX-License-Identifier: 0BSD
// The actions of the user on the machine: save, open, restart, turn off,
// erase, the relay, and the reports of the disk.

import { DiskControl } from "../../disk/src/control.ts";
import type { App } from "./main.ts";
import type { Session } from "./session.ts";
import { faultOf, type Code } from "../../mem/src/codes.ts";
import { Claim } from "./claim.ts";
import type { Head, SaveOrder } from "./envelope.ts";
import { newId } from "../../disk/src/machine.ts";
import { diskRef, lockName } from "./machines.ts";
import { onImage, part, type Release } from "./release.ts";
import { getNote, onFiles, saveFile, setNote } from "./store.ts";
import { ask, dialog, dropNotice, el, notice, pickFile, show } from "./ui.ts";
import { noRelayText, say, size, words } from "./words.ts";

export type Do = "save" | "open" | "relay" | "memory" | "restart" | "install" | "erase" | "off";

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
		el("open-saved").onclick = () => void this.do("open");
		el("problem-save").onclick = () => void this.do("save");
		el("problem-erase").onclick = () => void this.do("erase");
		el("problem-open").onclick = () => void this.do("open");
		for (const b of document.querySelectorAll<HTMLElement>("[data-do]")) b.onclick = () => {
			el<HTMLDialogElement>("d-more").close();
			void this.do(b.dataset.do as Do);
		};
	}

	/** The system that the user picked for a new machine. Null: the usual one. */
	system: string | null = null;

	/** Show the systems of a release, and what a first start of the picked one gets. One system needs no list. */
	systems(r: Release): void {
		const pick = el<HTMLSelectElement>("system"), all = Object.entries(r.systems);
		pick.replaceChildren(...all.map(([id, s]) => new Option(s.title, id, false, id === r.system)));
		el("systems").hidden = all.length < 2;
		const tell = () => {
			const s = r.systems[pick.value]!;
			this.system = pick.value;
			el("title").textContent = s.title;
			el("need").textContent = size(s.firstBytes);
			el("rest").textContent = size(part(r, s.image).bytes);
		};
		pick.onchange = tell;
		tell();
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
		].join(", ") + (s?.offline ? ". It also starts without internet." : ".");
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
		try {
			await this[`_${what}`]();
		} catch (e) {
			const f = faultOf(e);
			this.app.note(`${what}: ${f.code}: ${f.detail}`);
			notice(what, `${words.didNotWork} ${f.code === "unknown" ? "" : say(f.code, navigator.onLine)}`);
		}
	}

	off(text: string): void {
		el("off-text").textContent = text;
		show("off");
	}

	async _off(): Promise<void> {
		if (await ask("Turn Linux off?", "Programs that run end. Your files stay. You can also just close the tab.", "Turn off")) await this.app.session?.powerOff();
	}

	async _restart(): Promise<void> {
		if (await ask("Restart Linux?", "Programs that run end. Your files stay.", "Restart")) await this.app.session?.restart();
	}

	async _install(): Promise<void> {
		const e = this.install;
		this.setInstall(null);
		await e?.prompt();
	}

	async _save(): Promise<void> {
		const { app } = this, s = app.session, stats = s?.machine?.stats;
		if (!s || !stats) return;
		const { release, system, record } = s, image = part(release, system.image), d = dialog("d-save"), whole = el<HTMLInputElement>("save-whole");
		el("save-small-size").textContent = size(stats.dataBytes);
		el("save-whole-size").textContent = size(stats.dataBytes + image.bytes);
		whole.disabled = !stats.offline;
		whole.checked = stats.offline;
		el<HTMLInputElement>("save-small").checked = !stats.offline;
		el("save-wait").hidden = stats.offline;
		const yes = await new Promise<boolean>((r) => {
			el("save-ok").onclick = () => d.close("yes");
			d.onclose = () => r(d.returnValue === "yes");
			d.returnValue = "";
			d.showModal();
		});
		if (!yes) return;
		const bar = (e: Event) => {
			const { done, all } = (e as CustomEvent<{ done: number; all: number }>).detail;
			notice("save", `${words.saving} ${size(done)} of ${size(all)}.`, [], "");
		};
		s.addEventListener("saving", bar);
		try {
			const now = Date.now(), head: SaveOrder["head"] = { saved: now, machine: { id: record.id, created: record.created, memoryMiB: record.memoryMiB }, system: record.system, release };
			const done = await saveFile(`linux-${new Date(now).toISOString().slice(0, 10)}.bunix`, (to) => s.saveTo({ to, head, whole: whole.checked }), stats.dataBytes + (whole.checked ? image.bytes : 0));
			if (done) notice("save", words.saved);
			else dropNotice("save");
		} catch (e) {
			dropNotice("save");
			throw e;
		} finally {
			s.removeEventListener("saving", bar);
		}
	}

	/** Open a saved Linux as another machine. The one that is here is saved, and it stays. */
	async _open(): Promise<void> {
		const { app } = this, file = await pickFile();
		if (!file) return;
		const { session: old } = app;
		const tell = (text: string, end = false) => (old ? notice("open", text, [], end ? undefined : "") : el("warnings").replaceChildren(document.createTextNode(text)));
		let made: { id: string; claim: Claim | null } | null = null;
		try {
			const r = await onFiles(app.base, { t: "look", file });
			if (r.t !== "looked") return;
			const { head } = r, site = app.newest ??= await app.content.release(app.site.release), release = onImage(site, head.release, head.system);
			const s = release.systems[head.system]!, image = part(release, s.image);
			// The kernel and the scripts are those of the site. For another processor it has none.
			if (!site.parts[s.kernel] || !site.parts[s.runtime]) return tell(words.missingParts, true);
			// Its desktop is a program for the page.
			if (s.desktop && !site.parts[s.desktop.part]) s.desktop = null;
			const codec = await app.content.bytes(part(release, s.runtime), "codec.wasm");
			// Without the image in the file, it is on this disk or on the site.
			if (!("image" in head.sections[0]!)) {
				const has = await onFiles(app.base, { t: "has", image, codec });
				if (!(has.t === "has" && has.yes) && !(await app.content.reachable(image))) return tell(words.missingParts, true);
			}
			const id = newId();
			made = { id, claim: await Claim.take(lockName(id), app.leave, app.lost) };
			await app.machines.create({ id, release, system: head.system, memoryMiB: head.machine.memoryMiB, parent: { machine: head.machine.id, saved: head.saved } });
			await onFiles(app.base, { t: "write", file, to: id, codec }, (done, all) => tell(`${words.opening} ${size(done)} of ${size(all)}.`));
		} catch (e) {
			// The one that is here was not touched, and it still runs.
			made?.claim?.release();
			if (made) await app.machines.remove(made.id).catch(() => {});
			const f = faultOf(e), own: Partial<Record<Code, string>> = { "disk-other": words.otherDisk, "disk-full": words.noRoomFile, "protocol": words.newerFile, "disk-unsupported": words.newerFile, "content-offline": words.offline };
			app.note(`open: ${f.code}: ${f.detail}`);
			return tell(own[f.code] ?? words.badFile, true);
		}
		dropNotice("open");
		const { claim } = app;
		await old?.leave();
		claim?.release();
		await app.show(made.id, made.claim, words.opens);
	}

	async _erase(): Promise<void> {
		const { app } = this, id = app.record?.id ?? app.broken;
		if (!id || !(await ask("Erase this Linux?", "All its files and programs are deleted from this browser. Nobody can bring them back. To keep a copy, save it to a file first.", "Erase", true))) return;
		// Another tab took it while the question was open, or has the one that this page cannot open.
		if (app.record ? app.record.id !== id || !app.claim : !(app.claim = await Claim.take(lockName(id), app.leave, app.lost))) return;
		const { claim } = app;
		app.session?.end();
		app.session = null;
		app.screen?.clear();
		dropNotice();
		app.steps.begin(words.erased, "unknown");
		// The lock stays until the files are gone, also when another tab asks for it now.
		await (app.busy = this.#remove(id));
		app.record = null;
		app.broken = null;
		claim?.release();
		if (app.claim !== claim) return;
		await app.first();
	}

	/** A worker that just ended gives its files back some time later, and until then the browser does not delete them. */
	async #remove(id: string): Promise<void> {
		for (let i = 0; ; i++) {
			try {
				return await this.app.machines.remove(id);
			} catch (e) {
				if (i > 100) throw e;
				await new Promise((r) => setTimeout(r, 100));
			}
		}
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

	/** How much memory the machine has from its next start on. `atLeast` is what a part of the page asks for. */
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
			if (n !== now) void session.restart(n === usual ? null : n);
		};
		d.showModal();
	}

	/** Listen to the disk of a machine, and to its work while the page is hidden. */
	watch(s: Session): void {
		this.#disk?.close();
		const disk = this.#disk = new DiskControl(diskRef(s.record.id));
		disk.onReport = (r) => {
			if (r.type === "error") notice("disk", words.diskError, [{ text: words.saveFile, run: () => this.do("save") }]);
			else if (r.type === "space") {
				if (r.state === "ok") dropNotice("space");
				else notice("space", r.state === "low" ? words.low : words.stalled, r.state === "low" ? [] : [{ text: words.tryAgain, run: () => disk.retry() }], r.state === "low" ? "Close" : "");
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

	/** Only after Linux worked in the background: then the permission has a use, and the user sees which. */
	#askNotify(): void {
		const asked = getNote("asked");
		if (typeof Notification !== "function" || Notification.permission !== "default" || asked.notify) return;
		notice("notify", words.notify, [{ text: "Allow", run: () => Notification.requestPermission() }], "Not now");
		setNote("asked", { ...asked, notify: true });
	}
}
