// SPDX-License-Identifier: 0BSD
// The small notes of the page: the settings of the user, which image the
// machine has, and the last screen. All can be lost without harm: the disk
// itself says which image it needs.
//
// The browser writes localStorage some seconds late, so a killed browser
// loses the newest notes. The screen must be as new as the saved machine, so
// it is a file.

import { DIR, DISK_PATH, type Site } from "./site.ts";
import type { FilesOrder, FilesReport } from "./files-worker.ts";
import { DiskControl } from "../../disk/src/control.ts";

export interface Notes {
	/** Wisp servers that the user set; null: those of the site. */
	relay: string[] | null;
	/** The image of the machine on the disk. */
	image: Site["image"] | null;
	/** Memory of the machine in MiB; null: the size of the site. */
	memory: number | null;
	/** Questions that the user answered. */
	asked: Record<string, true>;
}

const KEY = "bunix.";
const DEFAULTS: Notes = { relay: null, image: null, memory: null, asked: {} };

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

const screenFile = async (): Promise<FileSystemFileHandle> =>
	(await (await navigator.storage.getDirectory()).getDirectoryHandle(DIR, { create: true })).getFileHandle("screen", { create: true });

/** Store the text of the terminal, for a page that goes on with the saved machine. */
export async function keepScreen(text: string): Promise<void> {
	const w = await (await screenFile()).createWritable();
	await w.write(text);
	await w.close();
}

export async function keptScreen(): Promise<string> {
	return screenFile().then(async (f) => (await f.getFile()).text()).catch(() => "");
}

type Order = { t: "look"; file: Blob } | { t: "import"; file: Blob } | { t: "erase" };

/** Run one order of files-worker.ts. */
export async function onFiles(base: string, o: Order, onProgress: (done: number, all: number) => void = () => {}): Promise<Extract<FilesReport, { t: "looked" | "done" }>> {
	const codec = await (await fetch(new URL("codec.wasm", base))).arrayBuffer();
	return new Promise((resolve, reject) => {
		const w = new Worker(new URL("files-worker.js", base), { type: "module", name: "files" });
		const end = () => w.terminate();
		w.onerror = (e) => {
			end();
			reject(new Error(e.message || "the worker for files did not start"));
		};
		w.onmessage = ({ data: m }: MessageEvent<FilesReport>) => {
			if (m.t === "progress") return onProgress(m.done, m.all);
			end();
			if (m.t === "error") reject(Object.assign(new Error(m.message), { name: m.name }));
			else resolve(m);
		};
		w.postMessage((o.t === "look" ? o : { ...o, codec }) satisfies FilesOrder);
	});
}

type SavePicker = (o: object) => Promise<FileSystemFileHandle>;

/**
 * Write the machine to a file of the user, while it runs. False: the user
 * stopped it. Browsers without a file picker (Brave) get a download, which
 * needs the space two times for a short while.
 */
export async function saveMachine(name: string, onProgress: (done: number, all: number) => void): Promise<boolean> {
	const picker = (globalThis as { showSaveFilePicker?: SavePicker }).showSaveFilePicker, disk = new DiskControl(DISK_PATH);
	disk.onReport = (r) => { if (r.type === "export") onProgress(r.done, r.all); };
	try {
		if (picker) {
			let file: FileSystemFileHandle;
			try {
				file = await picker({ suggestedName: name, types: [{ description: "Saved Linux", accept: { "application/octet-stream": [".bunix"] } }] });
			} catch (e) {
				if ((e as Error).name === "AbortError") return false;
				throw e;
			}
			await disk.export(file);
			return true;
		}
		const root = await navigator.storage.getDirectory(), file = await root.getFileHandle("export.bunix", { create: true });
		await disk.export(file);
		const url = URL.createObjectURL(await file.getFile()), a = document.createElement("a");
		a.href = url;
		a.download = name;
		a.click();
		// The download reads the file after this. The next start of the page removes it.
		return true;
	} finally {
		disk.close();
	}
}

/** Remove the file that a download left. */
export async function dropExport(): Promise<void> {
	await (await navigator.storage.getDirectory()).removeEntry("export.bunix").catch(() => {});
}
