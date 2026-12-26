// SPDX-License-Identifier: 0BSD
// The small notes of the page for all machines of this browser, and the work
// with saved files. A lost note does no harm.
//
// The browser writes localStorage some seconds late, so a killed browser
// loses the newest notes. What a machine needs is in its own files
// (machines.ts), not here.

import { asError, CodedError } from "../../mem/src/codes.ts";
import type { FilesAnswer, FilesOrder, FilesReport } from "./files-worker.ts";

/** Each one is "bunix." and its name in localStorage. The desktop has its own settings there, as "bunix.desktop" (desktop/src/panel.ts). */
export interface Notes {
	/** Wisp servers that the user set; null: those of the site. */
	relay: string[] | null;
	/** What the user has chosen in setup so far, for a page that is loaded again (setup/recipe.ts checks it). */
	setup: unknown;
	/** Questions that the user answered. */
	asked: Record<string, true>;
	/** At the end of the last visit the terminal asked for a password: the page does not show what is typed before Linux goes on. */
	secret: boolean | null;
	/** The shortcut of the full screen (immersive.ts); null: the default. */
	full: string | null;
	/** The screen for it, by name and place; null: the one with the window. */
	screen: string | null;
	/** The machines whose desktop the user saw last (desktop.ts). `misses`: so many visits in a row began to open it, and did not get there. `off`: Linux was turned off or restarted by the user. */
	seen: Record<string, { misses: number; off?: true }>;
}

const KEY = "bunix.", DEFAULTS: Notes = { relay: null, setup: null, asked: {}, secret: null, full: null, screen: null, seen: {} };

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

/** Run one order of files-worker.ts. The signal ends the worker, wherever it is. */
export function onFiles<T extends FilesOrder["t"]>(base: string, o: FilesOrder & { t: T }, onProgress: (done: number, all: number) => void = () => {}, stop?: AbortSignal): Promise<FilesAnswer[T]> {
	const w = new Worker(new URL("files-worker.js", base), { type: "module", name: "files" });
	return new Promise<FilesAnswer[T]>((resolve, reject) => {
		const cut = () => reject(new CodedError("save-cancelled", "the user stopped it"));
		if (stop?.aborted) return cut();
		stop?.addEventListener("abort", cut);
		w.onerror = (e) => reject(new CodedError("worker-failed", e.message || "files-worker"));
		w.onmessageerror = () => reject(new CodedError("worker-failed", "a message of files-worker"));
		w.onmessage = ({ data: m }: MessageEvent<FilesReport>) => {
			if (m.t === "progress") onProgress(m.done, m.all);
			else if (m.t === "error") reject(asError(m.error));
			else resolve(m.answer as FilesAnswer[T]);
		};
		w.postMessage(o);
	}).finally(() => w.terminate());
}

type FolderPicker = (o: { id: string; mode: "readwrite" }) => Promise<FileSystemDirectoryHandle>;

async function freshFile(dir: FileSystemDirectoryHandle, name: string): Promise<FileSystemFileHandle> {
	// Reserve the name before a second tab looks. Even an empty file may belong to the user.
	return navigator.locks.request("bunix-backup-name", async () => {
		const stem = name.replace(/\.bunix$/i, "");
		for (let n = 1; ; n++) {
			const next = n === 1 ? name : `${stem}-${n}.bunix`;
			try {
				await dir.getFileHandle(next);
			} catch (e) {
				if ((e as Error).name === "NotFoundError") return dir.getFileHandle(next, { create: true });
				if ((e as Error).name !== "TypeMismatchError") throw e;
			}
		}
	});
}
const STAGE = "save-";

/**
 * Let `write` fill a file of the user. Null: the user stopped it. "saved": the
 * file is on the drive. Browsers without a file picker (Brave) get a
 * download, which needs the space two times for a short while. The page does
 * not hear how the download ends, so that is another answer.
 */
export async function saveFile(name: string, write: (to: FileSystemFileHandle) => Promise<void>, bytes: number): Promise<"saved" | "download" | null> {
	const picker = (globalThis as { showDirectoryPicker?: FolderPicker }).showDirectoryPicker;
	if (picker) {
		let dir: FileSystemDirectoryHandle;
		try {
			dir = await picker({ id: "bunix-backups", mode: "readwrite" });
		} catch (e) {
			if ((e as Error).name === "AbortError") return null;
			throw e;
		}
		await write(await freshFile(dir, name));
		return "saved";
	}
	// A download that began an hour ago has ended.
	await dropStages(3600_000);
	const { quota = Infinity, usage = 0 } = await navigator.storage.estimate();
	if (quota - usage < bytes * 1.1) throw new CodedError("disk-full", `a download needs ${bytes} bytes`);
	// A name of its own: two tabs can save at the same time.
	const root = await navigator.storage.getDirectory(), file = await root.getFileHandle(`${STAGE}${crypto.randomUUID()}`, { create: true });
	try {
		await write(file);
		const a = document.createElement("a");
		a.href = URL.createObjectURL(await file.getFile());
		a.download = name;
		a.click();
	} catch (e) {
		await root.removeEntry(file.name).catch(() => {});
		throw e;
	}
	return "download";
}

/** Remove the files that downloads left. */
export async function dropStages(ms = 24 * 3600_000): Promise<void> {
	const root = await navigator.storage.getDirectory(), old = Date.now() - ms;
	for await (const [n, f] of root as unknown as AsyncIterable<[string, FileSystemFileHandle]>) {
		if (n.startsWith(STAGE) && (await f.getFile()).lastModified < old) await root.removeEntry(n).catch(() => {});
	}
}
