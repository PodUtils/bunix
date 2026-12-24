// SPDX-License-Identifier: 0BSD
// The private files of an import, between the maker and the image store. An
// import that is cut leaves them, and the next visit removes them.

import { CodedError } from "../../mem/src/codes.ts";
import { storageRoot } from "../../mem/src/files.ts";
import { BUCKET } from "./content.ts";
import type { Sink } from "./import-run.ts";

/** Only workers have it. */
interface Handle {
	truncate(size: number): void;
	write(b: Uint8Array, o: { at: number }): number;
	flush(): void;
	close(): void;
}

const TOP = "imports", lock = (place: string) => `bunix-import-${place}`;
const top = async (create: boolean) => (await storageRoot(BUCKET) as unknown as FileSystemDirectoryHandle).getDirectoryHandle(TOP, { create });

/** Work with the place `place`. No other tab removes it in this time. */
export const holdImport = <T>(place: string, work: () => Promise<T>): Promise<T> => navigator.locks.request(lock(place), work) as Promise<T>;

/** In a worker: the file for volume `n`. */
export async function volumeSink(place: string, n: number): Promise<Sink> {
	const dir = await (await top(true)).getDirectoryHandle(place, { create: true }), f = await (await dir.getFileHandle(String(n), { create: true }) as unknown as { createSyncAccessHandle(): Promise<Handle> }).createSyncAccessHandle();
	let at = 0;
	f.truncate(0);
	return {
		write: (b) => {
			try {
				if (f.write(b, { at }) !== b.length) throw new Error("a short write");
			} catch (e) {
				f.close();
				throw new CodedError("disk-full", (e as Error).message);
			}
			at += b.length;
		},
		end: () => {
			f.flush();
			f.close();
		},
	};
}

export async function volumeFile(place: string, n: number): Promise<File> {
	return (await (await (await top(false)).getDirectoryHandle(place)).getFileHandle(String(n))).getFile();
}

export async function dropImport(place: string): Promise<void> {
	await (await top(true)).removeEntry(place, { recursive: true }).catch((e: Error) => { if (e.name !== "NotFoundError") throw e; });
}

/** Remove what cut imports left. */
export async function dropImports(): Promise<void> {
	const dir = await top(false).catch(() => null);
	if (!dir) return;
	for await (const place of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) {
		await navigator.locks.request(lock(place), { ifAvailable: true }, async (l) => { if (l) await dropImport(place).catch(() => {}); });
	}
}
