// SPDX-License-Identifier: 0BSD
// The paths of a folder of the PC (pc-fs.ts), and the handles of the browser
// for them. Also the place in the browser for the copies that editors make.

import { FsError } from "unkernel-sdk/core/fs.ts";
import { fsError, missing, nameOf, trouble, type PcOptions } from "./pc-errors.ts";

export type Dir = FileSystemDirectoryHandle & { entries(): AsyncIterableIterator<[string, FileSystemHandle]> };

/** Handles to keep. */
const HANDLES = 20_000;
/** Names of the copies that editors make. */
export const EDITOR = /~$|^~/;
/** In `own`: an entry, and a folder of the PC on the way to one. */
export const OWN = "=", WAY = "+";

export const split = (path: string): { dir: string; name: string } => {
	const i = path.lastIndexOf("/");
	return { dir: path.slice(0, i) || "/", name: path.slice(i + 1) };
};
const under = (path: string, dir: string): boolean => path === dir || path.startsWith(dir === "/" ? "/" : `${dir}/`);

export class PcNames {
	root: Dir | null = null;
	#o: PcOptions;
	/** What is known about paths. A wrong one is found at its use. */
	#handles = new Map<string, FileSystemHandle>();
	#ownRoot: Dir | null = null;

	constructor(o: PcOptions) {
		this.#o = o;
	}

	clear(): void {
		this.#handles.clear();
	}

	has(path: string): boolean {
		return this.#handles.has(path);
	}

	forget(path: string): void {
		for (const p of this.#handles.keys()) if (under(p, path)) this.#handles.delete(p);
	}

	know(path: string, h: FileSystemHandle): void {
		if (this.#handles.size >= HANDLES) this.#handles.clear();
		this.#handles.set(path, h);
	}

	/** Run a call of the browser. If something is not found, look if the folder itself is still there. */
	async call<T>(path: string, fn: () => Promise<T>): Promise<T> {
		try {
			return await fn();
		} catch (e) {
			if (e instanceof FsError) throw e;
			if (["NotFoundError", "NotAllowedError", "NotReadableError"].includes(nameOf(e))) {
				this.forget(path);
				await this.alive(path);
			}
			throw fsError(e, path);
		}
	}

	async alive(path: string): Promise<void> {
		try {
			await this.root?.entries().next();
		} catch (e) {
			this.#o.onLost?.(trouble(path, e));
			throw new FsError("EIO", `the folder is not there: ${nameOf(e)}`);
		}
	}

	async dir(path: string): Promise<Dir> {
		if (!this.root) throw new FsError("ENOTCONN", "the folder is not connected");
		if (path === "/") return this.root;
		const have = this.#handles.get(path);
		if (have?.kind === "file") throw new FsError("ENOTDIR", path);
		return (have ?? await this.get(path, "directory", false)) as Dir;
	}

	async file(path: string): Promise<FileSystemFileHandle> {
		const have = this.#handles.get(path);
		if (have?.kind === "directory") throw new FsError("EISDIR", path);
		return (have ?? await this.get(path, "file", false)) as FileSystemFileHandle;
	}

	/** Get or make an entry: on the PC, or in the browser if it is the copy of an editor. */
	async get(path: string, kind: "file" | "directory", create: boolean): Promise<FileSystemHandle> {
		const { dir, name } = split(path), d = await this.dir(dir), of = (x: FileSystemDirectoryHandle, n: string): Promise<FileSystemHandle> => (kind === "file" ? x.getFileHandle(n, { create }) : x.getDirectoryHandle(n, { create }));
		let h: FileSystemHandle;
		if (EDITOR.test(name) && kind === "file") {
			const own = await this.own(dir, create);
			if (!own) throw missing(path);
			h = await of(own, OWN + name);
		} else try {
			h = await of(d, name);
		} catch (e) {
			// A name that the PC cannot have is not there. Only a program that wants to make it hears why not.
			throw !create && nameOf(e) === "TypeError" ? missing(path) : e;
		}
		this.know(path, h);
		return h;
	}

	/** The place in the browser for the copies of editors in a folder of the PC. */
	async own(dir: string, create: boolean): Promise<Dir | null> {
		try {
			let d = this.#ownRoot ??= await this.#o.own?.() as Dir | undefined ?? null;
			for (const part of dir.split("/").filter(Boolean)) d = d && await d.getDirectoryHandle(WAY + part, { create }) as Dir;
			return d;
		} catch (e) {
			if (nameOf(e) === "NotFoundError") return null;
			throw e;
		}
	}

	/** The handle of a path, a file or a folder. */
	async any(path: string): Promise<FileSystemHandle> {
		const have = path === "/" ? await this.dir(path) : this.#handles.get(path);
		if (have) return have;
		try {
			return await this.get(path, "file", false);
		} catch (e) {
			if (nameOf(e) !== "TypeMismatchError") throw e;
			return this.get(path, "directory", false);
		}
	}

	/** Whether two paths that differ only in case are one file. The browser compares only the names, so look which of them the PC has. */
	async one(a: string, b: string): Promise<boolean> {
		const x = a.split("/"), y = b.split("/");
		try {
			await this.any(b);
			for (let i = 1; i < x.length; i++) if (x[i] !== y[i]) {
				const names = new Set<string>();
				for await (const [n] of (await this.dir(y.slice(0, i).join("/") || "/")).entries()) names.add(n);
				if (names.has(x[i]!) && names.has(y[i]!)) return false;
			}
			return true;
		} catch (e) {
			if (nameOf(e) === "NotFoundError") return false;
			throw e;
		}
	}
}
