// SPDX-License-Identifier: 0BSD
// The small notes of the page for all machines of this browser, and the work
// with saved files. A lost note does no harm.
//
// The browser writes localStorage some seconds late, so a killed browser
// loses the newest notes. What a machine needs is in its own files
// (machines.ts), not here.

import { asError, CodedError } from "../../mem/src/codes.ts";
import type { FilesOrder, FilesReport } from "./files-worker.ts";

export interface Notes {
	/** Wisp servers that the user set; null: those of the site. */
	relay: string[] | null;
	/** What the user has chosen in setup so far, for a page that is loaded again (setup/recipe.ts checks it). */
	setup: unknown;
	/** Questions that the user answered. */
	asked: Record<string, true>;
}

const KEY = "bunix.", DEFAULTS: Notes = { relay: null, setup: null, asked: {} };

export function getNote<K extends keyof Notes>(k: K): Notes[K] {
	try {
		const v = localStorage.getItem(KEY + k);
		return v === null ? DEFAULTS[k] : JSON.parse(v) as Notes[K];
	} catch {
		return DEFAULTS[k];
	}
}

export function setNote<K extends keyof Notes>(k: K, v: Notes[K]): void {
	try {
		if (v === null) localStorage.removeItem(KEY + k);
		else localStorage.setItem(KEY + k, JSON.stringify(v));
	} catch {
		// The storage is full or off.
	}
}

/** Run one order of files-worker.ts. */
export function onFiles(base: string, o: FilesOrder, onProgress: (done: number, all: number) => void = () => {}): Promise<Exclude<FilesReport, { t: "progress" | "error" }>> {
	return new Promise((resolve, reject) => {
		const w = new Worker(new URL("files-worker.js", base), { type: "module", name: "files" });
		w.onerror = (e) => {
			w.terminate();
			reject(new CodedError("worker-failed", e.message || "files-worker"));
		};
		w.onmessage = ({ data: m }: MessageEvent<FilesReport>) => {
			if (m.t === "progress") return onProgress(m.done, m.all);
			w.terminate();
			if (m.t === "error") reject(asError(m.error));
			else resolve(m);
		};
		w.postMessage(o);
	});
}

type SavePicker = (o: object) => Promise<FileSystemFileHandle>;
const STAGE = "save-";

/**
 * Let `write` fill a file of the user. False: the user stopped it. Browsers
 * without a file picker (Brave) get a download, which needs the space two
 * times for a short while: `room` is asked first.
 */
export async function saveFile(name: string, write: (to: FileSystemFileHandle) => Promise<void>, bytes: number): Promise<boolean> {
	const picker = (globalThis as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
	if (picker) {
		let file: FileSystemFileHandle;
		try {
			file = await picker({ suggestedName: name, types: [{ description: "Saved Linux", accept: { "application/octet-stream": [".bunix"] } }] });
		} catch (e) {
			if ((e as Error).name === "AbortError") return false;
			throw e;
		}
		await write(file);
		return true;
	}
	const { quota = Infinity, usage = 0 } = await navigator.storage.estimate();
	if (quota - usage < bytes * 1.1) throw new CodedError("disk-full", `a download needs ${bytes} bytes`);
	// A name of its own: two tabs can save at the same time.
	const root = await navigator.storage.getDirectory(), file = await root.getFileHandle(`${STAGE}${crypto.randomUUID()}`, { create: true });
	try {
		await write(file);
	} catch (e) {
		await root.removeEntry(file.name).catch(() => {});
		throw e;
	}
	const a = document.createElement("a");
	a.href = URL.createObjectURL(await file.getFile());
	a.download = name;
	a.click();
	return true;
}

/** Remove the files that downloads of earlier visits left. */
export async function dropStages(): Promise<void> {
	const root = await navigator.storage.getDirectory(), old = Date.now() - 24 * 3600_000;
	for await (const [n, f] of root as unknown as AsyncIterable<[string, FileSystemFileHandle]>) {
		if (n.startsWith(STAGE) && (await f.getFile()).lastModified < old) await root.removeEntry(n).catch(() => {});
	}
}
