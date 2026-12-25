// SPDX-License-Identifier: 0BSD
// Save the machine to a file, and open a saved one. A file that is opened
// becomes another machine: nothing that is in the browser changes, and no
// machine goes away. The page shows no text of the file as anything but text.

import { asError, CodedError, faultOf, type Code } from "../../mem/src/codes.ts";
import { newId } from "../../disk/src/machine.ts";
import type { About, Head } from "./envelope.ts";
import { lockName } from "./machines.ts";
import type { App } from "./main.ts";
import { freeSpace } from "./checks.ts";
import { MiB } from "./site.ts";
import { part, type Named, type Release, type System } from "./release.ts";
import { releaseFor, releaseWith, suppliedBy, type Fit, type Wanted } from "./releases.ts";
import { onFiles, saveFile } from "./store.ts";
import { keepHandle } from "./storage.ts";
import { dialog, dropNotice, el, notice, pickFile } from "./ui.ts";
import { ago } from "./storage-ui.ts";
import { pickFolder, pickSaved } from "./user-files.ts";
import type { FoundCopy } from "./files-worker.ts";
import { size, words } from "./words.ts";

/** One save or open at a time in this tab: they use the same questions, and each open changes what the tab shows. */
let busy = false;
async function once(work: () => Promise<void>): Promise<void> {
	if (busy) return;
	busy = true;
	try {
		await work();
	} finally {
		busy = false;
	}
}

export const saveMachine = (app: App): Promise<void> => once(() => save(app));
/** Open a saved Linux as another machine, and show it. The one that runs here is saved, and it stays. */
export const openSaved = (app: App, given?: File | FileSystemFileHandle): Promise<void> => once(() => open(app, given));

// --- save ------------------------------------------------------------------------

/** Ask what the file must have. `alone`: no site has the image, so the file must have it. Null: the user stopped. */
function askWhole(data: number, image: number, offline: boolean, alone: boolean): Promise<{ name: string; whole: boolean } | null> {
	const d = dialog("d-save"), whole = el<HTMLInputElement>("save-whole"), small = el<HTMLInputElement>("save-small");
	el("save-small-size").textContent = size(data);
	el("save-whole-size").textContent = size(data + image);
	whole.disabled = !offline;
	small.disabled = alone;
	whole.checked = offline;
	small.checked = !offline && !alone;
	el<HTMLButtonElement>("save-ok").disabled = alone && !offline;
	el("save-wait").hidden = offline;
	const label = document.createElement("label"), input = document.createElement("input");
	input.type = "text";
	input.required = true;
	input.maxLength = 128;
	input.pattern = String.raw`[^\\\/\|"\*\?:<>\x00-\x1f]+`;
	input.value = `linux-${new Date().toISOString().replace(/[:.]/g, "-")}.bunix`;
	label.append(`${words.saveFile} `, input);
	d.querySelector(".row")!.before(label);
	return new Promise((r) => {
		el("save-ok").onclick = () => { if (input.reportValidity()) d.close("yes"); };
		d.onclose = () => {
			const name = input.value.trim() || "linux";
			label.remove();
			r(d.returnValue === "yes" ? { whole: whole.checked, name: /\.bunix$/i.test(name) ? name : `${name}.bunix` } : null);
		};
		d.returnValue = "";
		d.showModal();
	});
}

/** The image of a machine and the layers over it. */
const baseOfSystem = (r: Release, s: System): Named[] => [s.image, ...s.layers ?? []].map((d) => part(r, d));

async function save(app: App): Promise<void> {
	const s = app.session, stats = s?.machine?.stats;
	if (!s || !stats) return;
	const { release, system, record } = s, base = baseOfSystem(release, system), bytes = base.reduce((n, p) => n + p.bytes, 0);
	const about = { system: record.system, image: system.image, ...(system.layers?.length ? { layers: system.layers } : {}) };
	const alone = base.some((p) => p.own) && !(app.newest && await releaseFor(about, app.newest, app.content).catch(() => null));
	const choice = await askWhole(stats.dataBytes, bytes, stats.offline, alone);
	if (!choice) return;
	const { name, whole } = choice;
	const bar = (e: Event) => {
		const { done, all } = (e as CustomEvent<{ done: number; all: number }>).detail;
		notice("save", `${words.saving} ${size(done)} of ${size(all)}.`, [], "");
	};
	s.addEventListener("saving", bar);
	let done: Awaited<ReturnType<typeof saveFile>> = null, synced = true, savedName = name;
	try {
		const now = Date.now(), { id, created, memoryMiB } = record, all: About = { saved: now, machine: { id, created, memoryMiB }, ...about, release: record.release };
		done = await saveFile(name, async (to) => {
			savedName = to.name;
			synced = await s.saveTo({ to, about: all, whole });
		}, stats.dataBytes + (whole ? bytes : 0));
	} finally {
		s.removeEventListener("saving", bar);
		dropNotice("save");
	}
	if (done) notice("save", [done === "saved" ? `${savedName} — ${words.saved}` : words.download, ...(synced ? [] : [words.notSynced])].join(" "));
}

// --- open ------------------------------------------------------------------------

/** What to say for a fault of the file itself. */
const FAULTS: Partial<Record<Code, string>> = {
	"disk-other": words.otherDisk, "disk-full": words.noRoomFile, "protocol": words.newerFile, "disk-unsupported": words.newerFile,
	"release-old": words.olderFile, "content-missing": words.missingParts, "content-offline": words.offline, "disk-in-use": words.codes["disk-in-use"]!,
};

const IMPORT = "bunix-import";
/** Space that an import leaves for the saves of the other machines. */
const SPARE = 300 * MiB;
/** A drive that gets full stops each machine of the browser, not only the new one. `here`: the image and its layers are on the disk. */
async function askSpace({ sections: { disk, image, layers = [] } }: Head, here: () => Promise<boolean>): Promise<void> {
	const base = [...(image ? [image] : []), ...layers].reduce((n, s) => n + s.bytes, 0);
	let need = disk.bytes * 1.2 + SPARE;
	const free = await freeSpace(need + base);
	if (base && free !== null && free < need + base && !(await here())) need += base;
	if (free !== null && free < need) throw new CodedError("disk-full", `an import needs ${need} bytes, and ${free} are free`);
}

/** Memory that a machine from outside can ask for; all else is that of its system. */
const memoryOf = (n: number | null): number | null => (n && n >= 256 && n <= 4096 && n % 64 === 0 ? n : null);

/** An import that runs: its file, the id of its machine, how far it is, and the button "Stop". */
interface Import {
	file: File;
	/** Linux runs from the file. Null: all of it is copied into the browser. */
	place: FileSystemFileHandle | null;
	head: Head;
	id: string;
	tell: (done: number, all: number) => void;
	stop: AbortSignal;
}

/** The site supplies the runtime. The browser or a whole backup can supply an unpublished image. */
async function fit(app: App, { file, head, tell, stop }: Import): Promise<Fit | null> {
	const { content } = app, { about, sections } = head, newest = app.newest ??= await content.release(app.site.release);
	const known = await releaseFor(about, newest, content, sections.image ? undefined : app.machines).catch((e) => {
		if (!sections.image) throw e;
		return null;
	});
	if (known) return known;
	if (!sections.image) return null;
	const [image, ...layers] = await onFiles(app.base, { t: "hash", file }, tell, stop);
	return releaseWith(image!, about, newest, layers);
}

/** Make the machine `id` from the file. True: all of it is here and correct. False: the site lacks something for it. */
async function take(app: App, i: Import): Promise<boolean> {
	const f = await fit(app, i);
	if (!f) return false;
	const { release, system } = f, { file, id, head: { about, sections }, tell, stop } = i, s = release.systems[system]!, base = baseOfSystem(release, s), own = base.some((p) => p.own);
	const onSite = async () => (await Promise.all(base.map((p) => !p.own && app.content.reachable(p)))).every(Boolean);
	const codec = await app.content.bytes(part(release, s.runtime), "codec.wasm");
	const here = () => onFiles(app.base, { t: "has", base, codec }, tell, stop);
	// Without the image in the file, it is on this disk or on the site.
	const near = (i.place || !sections.image) && (await here() || await onSite());
	if (!sections.image && !near) return false;
	if (!i.place) await askSpace(i.head, here);
	const { machine, saved } = about;
	try {
		const record = await app.machines.create({ id, release, system, memoryMiB: memoryOf(machine.memoryMiB), parent: { machine: machine.id, saved } });
		if (i.place) {
			const { complete } = await onFiles(app.base, { t: "place", file, to: id, base, only: own || !near, codec }, tell, stop);
			if (!complete && !near) throw new CodedError("disk-in-use", "another machine writes this image, and the site does not have it");
			await keepHandle(id, "base", i.place);
			await app.machines.made(record, { storage: { base: { name: file.name, whole: !!sections.image } } });
			return true;
		}
		const { complete, imageFault } = await onFiles(app.base, { t: "write", file, to: id, base, only: !!sections.image && own, codec }, tell, stop);
		if (sections.image && !complete && !(await onSite())) throw asError(imageFault ?? { code: "disk-failed", detail: "the image could not be kept" });
		await app.machines.made(record);
		return true;
	} catch (e) {
		await app.machines.remove(id).catch(() => {});
		throw e;
	}
}

/** Ask what to do with the file. `bytes`: its size, if Linux can run from it; or 0. */
function askOpen(text: string, bytes: number): Promise<"copy" | "place" | null> {
	const d = dialog("d-open"), place = el<HTMLInputElement>("open-place");
	el("open-text").textContent = text;
	el("open-how").hidden = !bytes;
	el("open-size").textContent = size(bytes);
	el<HTMLInputElement>("open-copy").checked = true;
	return new Promise((r) => {
		el("open-ok").onclick = () => d.close("yes");
		d.onclose = () => r(d.returnValue !== "yes" ? null : bytes && place.checked ? "place" : "copy");
		d.returnValue = "";
		d.showModal();
	});
}

async function open(app: App, given?: File | FileSystemFileHandle): Promise<void> {
	const picked = given ?? await (app.offered.place ? pickSaved() : pickFile()) ?? null;
	if (!picked) return;
	const handle = "getFile" in picked ? picked : null, file = handle ? await handle.getFile() : picked as File;
	const stop = new AbortController(), id = newId();
	const say = (text: string, running = false) => notice("open", text, running ? [{ text: words.stop, run: () => stop.abort() }] : [], running ? "" : undefined);
	try {
		const head = await onFiles(app.base, { t: "look", file });
		// A relay of the user can be on this PC or in its network.
		const how = await askOpen([words.openWarning, ...(app.relay.length ? [words.openRelay] : [])].join(" "), app.offered.place && handle && head.sections.index ? file.size : 0);
		if (!how) return;
		say(words.opening, true);
		const i: Import = { file, head, id, place: how === "place" ? handle : null, stop: stop.signal, tell: (done, all) => say(`${words.opening} ${size(done)} of ${size(all)}.`, true) };
		// The lock says to other tabs that the machine is not cut work. Nobody asks for it: it is in no list yet.
		// One import at a time in this browser: two of them would count the same free space.
		const got = await navigator.locks.request(IMPORT, { signal: stop.signal }, () => navigator.locks.request(lockName(id), () => app.content.hold(() => take(app, i))));
		if (!got) return say(words.missingParts);
	} catch (e) {
		// The machine that is here was not touched, and it still runs.
		void cleanSoon(app);
		const f = faultOf(e);
		app.note(`open: ${f.code}: ${f.detail}`);
		if (stop.signal.aborted) return dropNotice("open");
		return say(FAULTS[f.code] ?? words.badFile);
	}
	dropNotice("open");
	await go(app, id);
}

/** Open the copy in a folder of the user as another machine. Its files in the folder stay as they are. */
export const openCopy = (app: App, given?: FileSystemDirectoryHandle): Promise<void> => once(async () => {
	const dir = given ?? await pickFolder();
	if (!dir) return;
	const stop = new AbortController(), id = newId(), say = (text: string, running = false) => notice("open", text, running ? [{ text: words.stop, run: () => stop.abort() }] : [], running ? "" : undefined);
	let older = 0;
	try {
		const all = await onFiles(app.base, { t: "find", dir });
		if (!all.length) return say(words.storage.noCopyThere);
		const i = await askCopy(all);
		if (i === null) return;
		const { at, choices } = all[i]!, tell = (done: number, n: number) => say(`${words.openingCopy} ${size(done)} of ${size(n)}.`, true);
		const got = await navigator.locks.request(lockName(id), () => app.content.hold(async () => {
			const newest = app.newest ??= await app.content.release(app.site.release);
			const key = (a: Wanted) => [a.system, a.image, ...a.layers ?? []].join("/");
			const known = new Map<string, Fit>(), allowed: Wanted[] = [];
			for (const a of choices) {
				const fit = await releaseFor(a, newest, app.content);
				if (fit) known.set(key(a), fit);
				// The copy brings its image and its layers. The site still has to supply a system that can start them.
				if (fit || suppliedBy(newest, a)) allowed.push({ image: a.image, layers: a.layers, system: a.system });
			}
			if (!allowed.length) return false;
			const codec = await app.content.bytes(part(newest, newest.systems[newest.system]!.runtime), "codec.wasm");
			const record = await app.machines.create({ id, release: newest, system: newest.system });
			try {
				const s = await onFiles(app.base, { t: "unfold", dir, at, to: id, codec, allowed }, tell, stop.signal);
				const [image, ...layers] = s.images, fit = known.get(key(s.about)) ?? releaseWith(image!, s.about, newest, layers);
				if (!fit) throw new CodedError("content-missing", "the site cannot start the restored system");
				if (s.older) older = s.saved;
				await app.machines.made(record, { memoryMiB: memoryOf(s.about.machine.memoryMiB), parent: { machine: s.about.machine.id, saved: s.saved } }, fit);
				return true;
			} catch (e) {
				await app.machines.remove(id).catch(() => {});
				throw e;
			}
		}));
		if (!got) return say(words.missingParts);
	} catch (e) {
		void app.clean().catch(() => {});
		const f = faultOf(e);
		app.note(`open a copy: ${f.code}: ${f.detail}`);
		if (stop.signal.aborted) return dropNotice("open");
		return say(f.code === "disk-damaged" ? words.storage.copyDamaged : FAULTS[f.code] ?? words.storage.copyUnreadable);
	}
	dropNotice("open");
	await go(app, id);
	if (older) notice("open", words.storage.copyOlder(ago(older)));
});

/** Which copy, and whether to open it. Null: the user stopped. */
function askCopy(all: FoundCopy[]): Promise<number | null> {
	const d = dialog("d-copy"), which = el<HTMLSelectElement>("copy-which");
	which.replaceChildren(...all.map((c, i) => new Option(words.storage.copyFrom(ago(c.saved), size(c.bytes)), String(i))));
	return new Promise((r) => {
		el("copy-ok").onclick = () => d.close("yes");
		d.onclose = () => r(d.returnValue === "yes" ? Number(which.value) : null);
		d.returnValue = "";
		d.showModal();
	});
}

/** An image that nobody needs can have hundreds of MB. Another tab that imports now holds the lock for some time. */
async function cleanSoon(app: App): Promise<void> {
	for (let i = 0; i < 20 && !(await app.clean().catch(() => null)); i++) await new Promise((r) => setTimeout(r, 15_000));
}

/**
 * Show the new machine in this tab. The programs of the one that is here must
 * be saved first. From the look at the session to app.open() nothing waits,
 * except for that save, and after it the look is repeated: the user can start
 * another machine at any moment.
 */
async function go(app: App, id: string): Promise<void> {
	const record = await app.machines.get(id);
	if (!record) throw new CodedError("machine-gone", id);
	// The user started a machine in the meantime, and wants that one. It has a notice of its own at its end.
	const starts = () => document.body.dataset.view === "steps", rest = (ms: number) => new Promise((r) => setTimeout(r, ms));
	if (starts()) {
		while (starts()) await rest(500);
		await rest(2000);
		return notice("open", words.openBeside);
	}
	const { session: old, claim } = app;
	if (old) {
		try {
			if (["starting", "running", "saving"].includes(old.state)) await old.sleep();
		} catch (e) {
			app.note(`open: the machine here cannot sleep: ${faultOf(e).detail}`);
			// Another save was faster.
			if (app.session === old && old.state !== "asleep") return notice("open", `${words.openBeside} ${words.staysOpen}`);
		}
		if (app.session && app.session !== old) return notice("open", words.openBeside);
		// With no wait after the sleep: a click on the page would wake it.
		old.end();
	}
	claim?.release();
	// A page with the address of one machine must come back to the one that it shows.
	if (new URLSearchParams(location.search).has("m")) history.replaceState(null, "", `?m=${id}`);
	app.screen?.clear();
	await app.open(record);
}
