// SPDX-License-Identifier: 0BSD
// What an error of the browser's file calls means for a program in Linux, and
// what the page hears of it.

import { FsError } from "unkernel-sdk/core/fs.ts";

const CODES: Record<string, string> = {
	NotFoundError: "ENOENT", TypeMismatchError: "ENOTDIR", NotAllowedError: "EACCES", SecurityError: "EACCES", QuotaExceededError: "ENOSPC",
	InvalidModificationError: "ENOTEMPTY", NoModificationAllowedError: "EBUSY", InvalidStateError: "EIO", NotReadableError: "EIO", AbortError: "EIO",
	// The browser refuses a name: a character that the PC does not allow, or a kind of file that it blocks.
	TypeError: "EINVAL",
};

export const nameOf = (e: unknown): string => (e as Error)?.name ?? "";

export function fsError(e: unknown, path = ""): FsError {
	if (e instanceof FsError) return e;
	return new FsError(CODES[nameOf(e)] ?? "EIO", `${path}: ${nameOf(e)}: ${(e as Error)?.message ?? e}`);
}

export type Trouble = { path: string; name: string; message: string };
export const trouble = (path: string, e: unknown): Trouble => ({ path, name: nameOf(e), message: (e as Error)?.message ?? String(e) });
export const missing = (path: string) => Object.assign(new Error(path), { name: "NotFoundError" });

export interface PcOptions {
	readOnly?: boolean;
	/** The PC does not have what Linux wrote to this file. */
	onTrouble?: (t: Trouble) => void;
	/** The folder is not there, or the browser may not use it. */
	onLost?: (t: Trouble) => void;
	owner?: { uid: number; gid: number };
	/** A directory in the storage of the browser for the copies of editors. */
	own?: () => Promise<FileSystemDirectoryHandle>;
}
