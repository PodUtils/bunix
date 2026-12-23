// SPDX-License-Identifier: 0BSD
// Save the machine to a file, and open a saved one. A file that is opened
// becomes another machine: nothing that is in the browser changes, and no
// machine goes away. The page shows no text of the file as anything but text.

import { CodedError, faultOf, type Code } from "../../mem/src/codes.ts";
import { newId } from "../../disk/src/machine.ts";
import { Claim } from "./claim.ts";
import type { About, Head } from "./envelope.ts";
import { lockName } from "./machines.ts";
import type { App } from "./main.ts";
import { part, type Named } from "./release.ts";
import { releaseFor, releaseWith, type Fit } from "./releases.ts";
import { onFiles, saveFile } from "./store.ts";
import { ask, dialog, dropNotice, el, notice, pickFile } from "./ui.ts";
import { size, words } from "./words.ts";

/** Ask what the file must have. Null: the user stopped. */
function askWhole(data: number, image: number, offline: boolean): Promise<boolean | null> {
	const d = dialog("d-save"), whole = el<HTMLInputElement>("save-whole");
	el("save-small-size").textContent = size(data);
	el("save-whole-size").textContent = size(data + image);
	whole.disabled = !offline;
	whole.checked = offline;
	el<HTMLInputElement>("save-small").checked = !offline;
	el("save-wait").hidden = offline;
	return new Promise((r) => {
		el("save-ok").onclick = () => d.close("yes");
		d.onclose = () => r(d.returnValue === "yes" ? whole.checked : null);
		d.returnValue = "";
		d.showModal();
	});
}

export async function saveMachine(app: App): Promise<void> {
	const s = app.session, stats = s?.machine?.stats;
	if (!s || !stats) return;
	const { release, system, record } = s, image = part(release, system.image), whole = await askWhole(stats.dataBytes, image.bytes, stats.offline);
	if (whole === null) return;
	const bar = (e: Event) => {
		const { done, all } = (e as CustomEvent<{ done: number; all: number }>).detail;
		notice("save", `${words.saving} ${size(done)} of ${size(all)}.`, [], "");
	};
	s.addEventListener("saving", bar);
	let done = false;
	try {
		const now = Date.now(), { id, created, memoryMiB } = record;
		const about: About = { saved: now, machine: { id, created, memoryMiB }, system: record.system, image: system.image, release: record.release };
		done = await saveFile(`linux-${new Date(now).toISOString().slice(0, 10)}.bunix`, (to) => s.saveTo({ to, about, whole }), stats.dataBytes + (whole ? image.bytes : 0));
	} finally {
		s.removeEventListener("saving", bar);
		dropNotice("save");
	}
	if (done) notice("save", words.saved);
}

/** What to say for a fault of the file itself. */
const FAULTS: Partial<Record<Code, string>> = {
	"disk-other": words.otherDisk, "disk-full": words.noRoomFile, "protocol": words.newerFile, "disk-unsupported": words.newerFile,
	"release-old": words.olderFile, "content-missing": words.missingParts, "content-offline": words.offline, "disk-in-use": words.codes["disk-in-use"]!,
};

/** Memory that a machine from outside can ask for; all else is that of its system. */
const memoryOf = (n: number | null): number | null => (n && n >= 256 && n <= 4096 && n % 64 === 0 ? n : null);

/** The release for a file, from the site only. `own`: the site does not have its image, but the file does. */
async function fit(app: App, file: File, head: Head, tell: (done: number, all: number) => void): Promise<(Fit & { own: boolean }) | null> {
	const { content } = app, newest = app.newest ??= await content.release(app.site.release), known = await releaseFor(head.about, newest, content);
	if (known) return { ...known, own: false };
	if (!head.sections.image) return null;
	return { ...releaseWith(await onFiles(app.base, { t: "hash", file }, tell), head.about, newest), own: true };
}

/** Make the machine `id` from the file. True: all of it is here and correct. False: the site lacks something for it. */
async function take(app: App, file: File, head: Head, id: string, tell: (done: number, all: number) => void): Promise<boolean> {
	const f = await fit(app, file, head, tell);
	if (!f) return false;
	const { release, system, own } = f, { about, sections } = head, s = release.systems[system]!, image: Named = part(release, s.image);
	const codec = await app.content.bytes(part(release, s.runtime), "codec.wasm");
	// Without the image in the file, it is on this disk or on the site.
	if (!sections.image && !(await onFiles(app.base, { t: "has", image, codec })) && !(await app.content.reachable(image))) return false;
	const { machine, saved } = about;
	const record = await app.machines.create({ id, release, system, memoryMiB: memoryOf(machine.memoryMiB), parent: { machine: machine.id, saved } });
	try {
		const { complete } = await onFiles(app.base, { t: "write", file, to: id, image, only: own, codec }, tell);
		if (sections.image && !complete && !(await app.content.reachable(image))) throw new CodedError("disk-in-use", "another machine writes this image, and the site does not have it");
		await app.machines.made(record);
		return true;
	} catch (e) {
		await app.machines.remove(id).catch(() => {});
		throw e;
	}
}

/** Open a saved Linux as another machine, and show it. The one that runs here is saved, and it stays. */
export async function openSaved(app: App, given?: File): Promise<void> {
	const file = given ?? await pickFile();
	if (!file) return;
	const { session: old } = app;
	const tell = (text: string, end = false) => (old ? notice("open", text, [], end ? undefined : "") : el("warnings").replaceChildren(document.createTextNode(text)));
	let claim: Claim | null = null, id = "";
	try {
		const head = await onFiles(app.base, { t: "look", file });
		// A relay of the user can be on this PC or in its network.
		if (!(await ask(words.openTitle, [words.openWarning, ...(app.relay.length ? [words.openRelay] : [])].join(" "), words.openYes))) return;
		id = newId();
		claim = await Claim.take(lockName(id), app.leave, app.lost);
		if (!(await app.content.hold(() => take(app, file, head, id, (done, all) => tell(`${words.opening} ${size(done)} of ${size(all)}.`))))) {
			claim?.release();
			return tell(words.missingParts, true);
		}
	} catch (e) {
		// The machine that is here was not touched, and it still runs.
		claim?.release();
		const f = faultOf(e);
		app.note(`open: ${f.code}: ${f.detail}`);
		return tell(FAULTS[f.code] ?? words.badFile, true);
	}
	dropNotice("open");
	const { claim: before } = app;
	await old?.leave();
	before?.release();
	await app.show(id, claim, words.opens);
}
