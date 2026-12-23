// SPDX-License-Identifier: 0BSD
// A worker that only flushes files. A flush can take 100 ms on a slow disk,
// and the thread of the disk is also the thread of the guest's kernel. This
// worker has its own access handle for the same file (the mode
// readwrite-unsafe permits more than one); a flush of a file makes the
// writes of all handles durable, because the host does it for the file.

/** A flush of `file`, or the end of its use. `key` is the same for all messages about one file. */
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
}

type Access = { flush(): void; close(): void };
type Openable = { createSyncAccessHandle(o: { mode: string }): Promise<Access> };

/** Open files, the least recently used first. The log is in one file for a long time, so few are sufficient. */
const files = new Map<number, { file: FileSystemFileHandle; access: Promise<Access> }>();
const MOST = 4;

function drop(key: number): void {
	const f = files.get(key);
	files.delete(key);
	f?.access.then((a) => a.close(), () => {});
}

async function run(m: FlushRequest): Promise<FlushReply | null> {
	if (m.close) {
		drop(m.key);
		return null;
	}
	const file = files.get(m.key) ?? { file: m.file!, access: (m.file as unknown as Openable).createSyncAccessHandle({ mode: "readwrite-unsafe" }) };
	files.delete(m.key);
	files.set(m.key, file);
	for (const key of files.keys()) if (files.size > MOST) drop(key);
	let access: Access;
	try {
		access = await file.access;
	} catch (e) {
		files.delete(m.key);
		return { id: m.id, error: { name: (e as Error).name, message: (e as Error).message }, absent: true };
	}
	try {
		access.flush();
		return { id: m.id, error: null };
	} catch (e) {
		return { id: m.id, error: { name: (e as Error).name, message: (e as Error).message } };
	}
}

const scope = globalThis as unknown as { onmessage: (e: { data: FlushRequest }) => void; postMessage(m: FlushReply): void };
scope.onmessage = ({ data }) => {
	run(data).then((r) => { if (r) scope.postMessage(r); });
};
