// SPDX-License-Identifier: 0BSD
// A worker that only flushes files. A flush can take 100 ms on a slow disk,
// and the thread of the disk is also the thread of the guest's kernel. This
// worker has its own access handle for the same file (the mode
// readwrite-unsafe permits more than one); a flush of a file makes the
// writes of all handles durable, because the host does it for the file.

/** A flush of `file`, or the end of its use (the reply comes when its handle is closed). `key` is the same for all messages about one file. */
export interface FlushRequest {
	id: number;
	key: number;
	file?: FileSystemFileHandle;
	close?: boolean;
}

/** `error` is null after a flush. `absent` means that this browser cannot do it in a worker. */
export interface FlushReply {
	id: number;
	error: { name: string; message: string } | null;
	absent?: boolean;
	/** Milliseconds that the medium needed. */
	ms?: number;
}

/** The complete program of the worker. It starts from its own text, so it can use nothing from outside. */
function main(): void {
	type Access = { flush(): void; close(): void };
	type Openable = { createSyncAccessHandle(o: { mode: string }): Promise<Access> };
	const scope = globalThis as unknown as { onmessage: (e: { data: FlushRequest }) => void; postMessage(m: FlushReply): void };
	/**
	 * Open files, the least recently used first. The log is in one file for a
	 * long time, so few are sufficient. The file handle stays here while its
	 * access handle opens: Chromium does not complete the open without it.
	 */
	const files = new Map<number, { file: FileSystemFileHandle; access: Promise<Access> }>(), most = 4;
	/** Files whose open is not complete: a close can come before that and take the file from the map. */
	const opening = new Set<FileSystemFileHandle>();
	const open = async (file: FileSystemFileHandle): Promise<Access> => {
		opening.add(file);
		try {
			return await (file as unknown as Openable).createSyncAccessHandle({ mode: "readwrite-unsafe" });
		} finally {
			opening.delete(file);
		}
	};
	const drop = async (key: number): Promise<void> => {
		const f = files.get(key);
		files.delete(key);
		await f?.access.then((a) => a.close(), () => {});
	};
	const say = (id: number, e: unknown, absent = false, ms = 0): void => {
		scope.postMessage({ id, absent, ms, error: e ? { name: (e as Error).name, message: (e as Error).message } : null });
	};
	scope.onmessage = async ({ data: { id, key, file, close } }) => {
		if (close) return drop(key).then(() => say(id, null), (e) => say(id, e));
		const f = files.get(key) ?? { file: file!, access: open(file!) };
		files.delete(key);
		files.set(key, f);
		for (const k of files.keys()) if (files.size > most) void drop(k);
		let access: Access;
		try {
			access = await f.access;
		} catch (e) {
			files.delete(key);
			return say(id, e, true);
		}
		try {
			const t = performance.now();
			access.flush();
			say(id, null, false, performance.now() - t);
		} catch (e) {
			say(id, e);
		}
	};
}

/** Start the worker. It comes from a Blob: a bundle has no file for it. */
export function flushWorker(): Worker {
	const url = URL.createObjectURL(new Blob([`(${main})()`], { type: "text/javascript" }));
	const w = new Worker(url, { name: "web-disk flush" });
	setTimeout(() => URL.revokeObjectURL(url), 10000);
	return w;
}
