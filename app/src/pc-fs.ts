// SPDX-License-Identifier: 0BSD
// A folder that the user picked, as a file system of Linux (the interface Fs
// of the SDK; its 9p server does the rest).
//
// What the browser cannot do, and what a program sees then:
//   owner, mode, time   all files belong to the user and are rwx; a change is
//                       accepted and does nothing, as on a FAT drive
//   links               "operation not supported"; git and tar go on without
//   rename of a folder  EXDEV, so mv copies it and removes the old one
//   notices of changes  none; what another program of the PC changes shows
//                       after a second
//   free space          not known; a full drive is ENOSPC at the write
//   some names          the browser refuses to make them on the PC: a folder
//                       .git, names with a ":" and others. That is EACCES or
//                       EINVAL. Only for "name~" and "~name", the copies that
//                       editors make, there is a place in the browser (`own`)
//
// Three rules keep the data of the user safe:
//   1. A drive that is away gives EIO, and a folder that is not connected
//      ENOTCONN, also for a list of files. No program may think that files
//      were deleted.
//   2. A reader sees one version of a file. If the PC changes it, that is
//      ESTALE, except for a file that only grew.
//   3. A step that changes names runs alone (#names), and it changes nothing
//      here before the PC has done it.

import { FsError, type Fs, type FsAttr, type FsDirEntry, type FsFile, type FsOpenFlags, type FsSetAttr } from "unkernel-sdk/core/fs.ts";
import { Body, MOST_GONE } from "./pc-body.ts";
import { fsError, missing, nameOf, trouble, type PcOptions } from "./pc-errors.ts";

type Dir = FileSystemDirectoryHandle & { entries(): AsyncIterableIterator<[string, FileSystemHandle]> };
type Movable = FileSystemFileHandle & { move?(to: FileSystemDirectoryHandle, name: string): Promise<void> };

interface OpenFile {
	path: string;
	/** The folder that was connected at the open. */
	gen: number;
	body: Body | null;
	file: Blob | null;
	/** How the file looked when the program read from it first. */
	stamp: { size: number; mtime: number } | null;
	/** The file was removed: `file` has its content. */
	gone: boolean;
}

/** Handles to keep. */
const HANDLES = 20_000;
/** Names of the copies that editors make. */
const EDITOR = /~$|^~/;
/** In `own`: an entry, and a folder of the PC on the way to one. */
const OWN = "=", WAY = "+";

const split = (path: string): { dir: string; name: string } => {
	const i = path.lastIndexOf("/");
	return { dir: path.slice(0, i) || "/", name: path.slice(i + 1) };
};
const under = (path: string, dir: string): boolean => path === dir || path.startsWith(dir === "/" ? "/" : `${dir}/`);

export class PcFolder implements Fs {
	#root: Dir | null = null;
	#gen = 0;
	#o: PcOptions;
	/** What is known about paths. A wrong one is found at its use. */
	#handles = new Map<string, FileSystemHandle>();
	#bodies = new Map<string, Body>();
	#open = new Set<OpenFile>();
	#queue: Promise<unknown> = Promise.resolve();
	#ownRoot: Dir | null = null;
	#since = Date.now();

	constructor(o: PcOptions = {}) {
		this.#o = o;
	}

	get connected(): boolean {
		return this.#root !== null;
	}

	/** Connect the folder; null: take it away. After another folder, files that are open belong to nothing. */
	connect(root: FileSystemDirectoryHandle | null): Promise<void> {
		// The first one counts at once: a saved machine opens its files again before anything else runs.
		if (!this.#root && !this.#gen) this.#root = root as Dir | null;
		return this.#names(async () => {
			const before = this.#root, same = !!before && !!root && await before.isSameEntry(root).catch(() => false);
			if (before && !same) await this.sync().catch(() => {});
			this.#root = root as Dir | null;
			this.#handles.clear();
			if (same || !before) return;
			this.#gen++;
			for (const b of this.#bodies.values()) await b.stop(new FsError("ESTALE", "another folder is connected"));
			this.#bodies.clear();
		});
	}

	/** Put all that Linux wrote in place on the PC. */
	async sync(): Promise<void> {
		const all = await Promise.allSettled([...this.#bodies.values()].filter((b) => !b.failed).map((b) => b.commit()));
		for (const r of all) if (r.status === "rejected") throw fsError(r.reason);
	}

	/** Paths whose content the PC does not have yet, and those that could not be saved. */
	get waiting(): string[] {
		return [...this.#bodies].filter(([, b]) => b.dirty || b.failed).map(([p]) => p);
	}

	/** Steps that change names, and those that look before they change. */
	#names<T>(fn: () => Promise<T>): Promise<T> {
		const p = this.#queue.then(fn);
		this.#queue = p.catch(() => {});
		return p;
	}

	// --- handles ---------------------------------------------------------------------

	#forget(path: string): void {
		for (const p of this.#handles.keys()) if (under(p, path)) this.#handles.delete(p);
	}

	#know(path: string, h: FileSystemHandle): void {
		if (this.#handles.size >= HANDLES) this.#handles.clear();
		this.#handles.set(path, h);
	}

	/** Run a call of the browser. If something is not found, look if the folder itself is still there. */
	async #call<T>(path: string, fn: () => Promise<T>): Promise<T> {
		try {
			return await fn();
		} catch (e) {
			if (e instanceof FsError) throw e;
			if (["NotFoundError", "NotAllowedError", "NotReadableError"].includes(nameOf(e))) {
				this.#forget(path);
				await this.#alive(path);
			}
			throw fsError(e, path);
		}
	}

	async #alive(path: string): Promise<void> {
		try {
			await this.#root?.entries().next();
		} catch (e) {
			this.#o.onLost?.(trouble(path, e));
			throw new FsError("EIO", `the folder is not there: ${nameOf(e)}`);
		}
	}

	async #dir(path: string): Promise<Dir> {
		if (!this.#root) throw new FsError("ENOTCONN", "the folder is not connected");
		if (path === "/") return this.#root;
		const have = this.#handles.get(path);
		if (have?.kind === "file") throw new FsError("ENOTDIR", path);
		return (have ?? await this.#get(path, "directory", false)) as Dir;
	}

	async #file(path: string): Promise<FileSystemFileHandle> {
		const have = this.#handles.get(path);
		if (have?.kind === "directory") throw new FsError("EISDIR", path);
		return (have ?? await this.#get(path, "file", false)) as FileSystemFileHandle;
	}

	/** Get or make an entry: on the PC, or in the browser if it is the copy of an editor. */
	async #get(path: string, kind: "file" | "directory", create: boolean): Promise<FileSystemHandle> {
		const { dir, name } = split(path), d = await this.#dir(dir), of = (x: FileSystemDirectoryHandle, n: string): Promise<FileSystemHandle> => (kind === "file" ? x.getFileHandle(n, { create }) : x.getDirectoryHandle(n, { create }));
		let h: FileSystemHandle;
		if (EDITOR.test(name) && kind === "file") {
			const own = await this.#own(dir, create);
			if (!own) throw missing(path);
			h = await of(own, OWN + name);
		} else try {
			h = await of(d, name);
		} catch (e) {
			// A name that the PC cannot have is not there. Only a program that wants to make it hears why not.
			throw !create && nameOf(e) === "TypeError" ? missing(path) : e;
		}
		this.#know(path, h);
		return h;
	}

	/** The place in the browser for the copies of editors in a folder of the PC. */
	async #own(dir: string, create: boolean): Promise<Dir | null> {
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
	async #any(path: string): Promise<FileSystemHandle> {
		const have = path === "/" ? await this.#dir(path) : this.#handles.get(path);
		if (have) return have;
		try {
			return await this.#get(path, "file", false);
		} catch (e) {
			if (nameOf(e) !== "TypeMismatchError") throw e;
			return this.#get(path, "directory", false);
		}
	}

	// --- reads -------------------------------------------------------------------------

	#attr(type: "file" | "dir", size: number, mtimeMs: number): FsAttr {
		return { type, size, mtimeMs, ctimeMs: mtimeMs, atimeMs: mtimeMs, mode: 0o755, nlink: type === "dir" ? 2 : 1, uid: this.#o.owner?.uid, gid: this.#o.owner?.gid };
	}

	getattr(path: string): FsAttr | Promise<FsAttr> {
		// The folder itself is always there, or Linux could not keep it mounted.
		if (path === "/") return this.#attr("dir", 0, this.#since);
		const b = this.#bodies.get(path);
		if (b) return this.#attr("file", b.size, b.mtime);
		return this.#call(path, async () => {
			for (let again = false; ; again = true) {
				const known = this.#handles.has(path), h = await this.#any(path);
				try {
					if (h.kind === "directory") {
						// A handle does not know that its folder is gone. So ask for the name again.
						if (known) await this.#get(path, "directory", false);
						return this.#attr("dir", 0, this.#since);
					}
					const f = await (h as FileSystemFileHandle).getFile();
					return this.#attr("file", f.size, f.lastModified);
				} catch (e) {
					// Another program of the PC replaced it, perhaps with an entry of the other kind.
					if (again || !["NotFoundError", "TypeMismatchError"].includes(nameOf(e))) throw e;
					this.#forget(path);
				}
			}
		});
	}

	readdir(path: string): Promise<FsDirEntry[]> {
		return this.#call(path, async () => {
			const out = new Map<string, FsDirEntry>(), at = path === "/" ? "" : path;
			const add = (name: string, h: FileSystemHandle) => {
				this.#know(`${at}/${name}`, h);
				out.set(name, { name, type: h.kind === "directory" ? "dir" : "file" });
			};
			for await (const [name, h] of (await this.#dir(path)).entries()) if (!this.#isWriter(at, name) && !(EDITOR.test(name) && h.kind === "file")) add(name, h);
			const own = await this.#own(path, false);
			if (own) for await (const [name, h] of own.entries()) if (name.startsWith(OWN)) add(name.slice(OWN.length), h);
			return [...out.values()];
		});
	}

	/** The file in which the browser collects the new content of a file that Linux writes now. */
	#isWriter(dir: string, name: string): boolean {
		const m = /^(.*?)(\.\d+)?\.crswap$/.exec(name);
		return !!m && !!this.#bodies.get(`${dir}/${m[1]}`)?.dirty;
	}

	statfs() {
		// The browser does not tell the free space. A small number would stop programs that ask first.
		const blocks = 2 ** 28;
		return { bsize: 4096, blocks, bfree: blocks, bavail: blocks, files: 2 ** 31, ffree: 2 ** 31, namelen: 255 };
	}

	// --- open files ----------------------------------------------------------------------

	open(path: string, flags: FsOpenFlags): Promise<FsFile> {
		if (flags.write || flags.truncate) return this.#names(() => this.#call(path, async () => this.#writer(path, await this.#file(path), flags.truncate)));
		return this.#call(path, async () => {
			const f = this.#opened(path, null), b = this.#bodies.get(path);
			if (b?.failed) throw b.failed;
			if (!b) f.file = await this.#fresh(path);
			return this.#handle(f);
		});
	}

	#opened(path: string, body: Body | null): OpenFile {
		return { path, gen: this.#gen, body, file: null, stamp: null, gone: false };
	}

	/** The file as the PC has it now. */
	async #fresh(path: string): Promise<File> {
		try {
			return await (await this.#file(path)).getFile();
		} catch (e) {
			if (nameOf(e) !== "NotFoundError") throw e;
			this.#forget(path);
			return (await this.#file(path)).getFile();
		}
	}

	/** Open for writes. Only from a step of #names. */
	async #writer(path: string, h: FileSystemFileHandle, truncate: boolean): Promise<FsFile> {
		this.#mayWrite();
		let body = this.#bodies.get(path) ?? await this.#alias(path, h);
		if (body?.failed) {
			// The program that writes it anew may do so. Any other one must know that the content is not there.
			if (!truncate) throw body.failed;
			body = undefined;
		}
		if (!body) this.#bodies.set(path, body = await Body.open(h, (e) => this.#o.onTrouble?.(trouble(path, e))));
		body.users++;
		const f = this.#handle(this.#opened(path, body));
		if (truncate) await body.truncate(0);
		return f;
	}

	/** On a drive that does not see case, "A" and "a" are one file, and it has one body. */
	async #alias(path: string, h: FileSystemFileHandle): Promise<Body | undefined> {
		for (const [p, b] of this.#bodies) if (p !== path && p.toLowerCase() === path.toLowerCase() && await (await this.#file(p)).isSameEntry(h)) return b;
		return undefined;
	}

	#mayWrite(): void {
		if (this.#o.readOnly) throw new FsError("EROFS", "the folder is read-only");
	}

	/** Read from the PC. All bytes that one program gets are from one version of the file. */
	async #readFile(f: OpenFile, at: number, n: number): Promise<Uint8Array> {
		for (let again = false; ; again = true) {
			if (!f.file) {
				const now = await this.#fresh(f.path), s = f.stamp;
				if (s && (now.size !== s.size || now.lastModified !== s.mtime) && !(now.size > s.size && at >= s.size)) throw new FsError("ESTALE", "another program of the PC changed the file");
				f.file = now;
				f.stamp = s && { size: now.size, mtime: now.lastModified };
			}
			try {
				const b = new Uint8Array(await f.file.slice(at, at + n).arrayBuffer());
				// At the end: the file can be longer now.
				if (b.length < n && !f.gone && !again && (await this.#fresh(f.path)).size !== f.file.size) {
					f.file = null;
					continue;
				}
				if (b.length && !f.gone) f.stamp ??= { size: f.file.size, mtime: (f.file as File).lastModified };
				return b;
			} catch (e) {
				// The browser gives no part of a file that changed after it was opened.
				if (again || f.gone || !["NotReadableError", "NotFoundError"].includes(nameOf(e))) throw e;
				f.file = null;
			}
		}
	}

	#handle(f: OpenFile): FsFile {
		this.#open.add(f);
		const body = () => {
			if (f.gen !== this.#gen) throw new FsError("ESTALE", "another folder is connected");
			return f.body ?? (f.gone ? null : this.#bodies.get(f.path) ?? null);
		};
		return {
			read: (at, n) => this.#call(f.path, async () => body()?.read(at, n) ?? this.#readFile(f, at, n)),
			...(f.body ? { write: (at: number, data: Uint8Array) => this.#call(f.path, async () => body()!.write(at, data)) } : {}),
			getattr: () => this.#call(f.path, async () => {
				const b = body();
				if (b) return this.#attr("file", b.size, b.mtime);
				if (f.gone) return this.#attr("file", f.file!.size, f.stamp?.mtime ?? this.#since);
				const now = await this.#fresh(f.path);
				return this.#attr("file", now.size, now.lastModified);
			}),
			setattr: async (a) => {
				if (a.size === undefined) return;
				if (f.body) await this.#call(f.path, async () => body()!.truncate(a.size!));
				else await this.setattr(f.path, a);
			},
			// Also through a file that is open for reads only: the program wants the content of the file to be safe.
			fsync: () => this.#call(f.path, async () => body()?.commit()),
			close: () => this.#close(f),
		};
	}

	/** The program does not hear of an error here. The page does (onTrouble), and the failed body stays at its path. */
	async #close(f: OpenFile): Promise<void> {
		this.#open.delete(f);
		const b = f.body;
		if (!b) return;
		await b.commit().catch(() => {});
		await this.#names(async () => {
			if (--b.users || b.dirty || b.failed || this.#bodies.get(f.path) !== b) return;
			this.#bodies.delete(f.path);
			// Programs that only read had the content from there.
			for (const x of this.#open) if (x.path === f.path && !x.gone) x.file = x.stamp = null;
		});
	}

	// --- changes ---------------------------------------------------------------------------

	async #there(path: string): Promise<boolean> {
		if (this.#bodies.has(path)) return true;
		try {
			await this.getattr(path);
			return true;
		} catch (e) {
			if (fsError(e).code === "ENOENT") return false;
			throw e;
		}
	}

	#change<T>(path: string, fn: () => Promise<T>): Promise<T> {
		return this.#names(() => this.#call(path, async () => {
			this.#mayWrite();
			return fn();
		}));
	}

	create(path: string, _mode: number): Promise<FsFile> {
		return this.#change(path, async () => {
			if (await this.#there(path)) throw new FsError("EEXIST", path);
			return this.#writer(path, await this.#get(path, "file", true) as FileSystemFileHandle, false);
		});
	}

	mkdir(path: string, _mode: number): Promise<void> {
		return this.#change(path, async () => {
			if (await this.#there(path)) throw new FsError("EEXIST", path);
			await this.#get(path, "directory", true);
		});
	}

	remove(path: string, dir: boolean): Promise<void> {
		return this.#change(path, async () => {
			const h = await this.#any(path), at = split(path);
			if (dir !== (h.kind === "directory")) throw new FsError(dir ? "ENOTDIR" : "EISDIR", path);
			if (dir) {
				// The PC does not know what the browser has of this folder.
				if ((await this.readdir(path)).length) throw new FsError("ENOTEMPTY", path);
				await (await this.#dir(at.dir)).removeEntry(at.name);
				await (await this.#own(at.dir, false))?.removeEntry(WAY + at.name, { recursive: true }).catch(() => {});
			} else {
				const leave = await this.#prepare(path);
				if (EDITOR.test(at.name)) await (await this.#own(at.dir, false))!.removeEntry(OWN + at.name);
				else await (await this.#dir(at.dir)).removeEntry(at.name);
				await leave();
			}
			this.#forget(path);
		});
	}

	/** Before the file at a path goes away: keep the content for the programs that have it open. The result does the switch, after the PC did its part. */
	async #prepare(path: string): Promise<() => Promise<void>> {
		const body = this.#bodies.get(path), readers = [...this.#open].filter((f) => f.path === path && !f.body && !f.gone), kept = new Map<OpenFile, Blob>();
		if (body?.users && !body.failed) await body.pin();
		if (!body) for (const f of readers) {
			const file = f.file ?? await this.#fresh(path);
			if (file.size > MOST_GONE) throw new FsError("EBUSY", "a program has this large file open");
			kept.set(f, new Blob([await file.arrayBuffer()]));
		}
		return async () => {
			if (this.#bodies.get(path) === body) this.#bodies.delete(path);
			for (const f of readers) {
				f.gone = true;
				f.body = body ?? null;
				f.file = kept.get(f) ?? null;
				if (body) body.users++;
			}
			await body?.leave();
		};
	}

	rename(from: string, to: string): Promise<void> {
		return this.#change(from, async () => {
			const src = await this.#any(from) as Movable, a = split(from), b = split(to), body = this.#bodies.get(from);
			if ((src.kind as string) === "directory") throw new FsError("EXDEV", "the browser cannot rename a folder");
			// The new content did not come to the PC. It must not take the place of a good file.
			if (body?.failed) throw body.failed;
			const dir = await this.#dir(b.dir), old = await this.#any(to).catch((e) => { if (nameOf(e) !== "NotFoundError") throw e; return null; });
			if (old?.kind === "directory") throw new FsError("EISDIR", to);
			// Between the PC and the browser nothing can move. mv and the editors then copy.
			if (EDITOR.test(a.name) !== EDITOR.test(b.name) || !src.move) throw new FsError("EXDEV", "the browser cannot move the file there");
			await body?.commit();
			const same = !!old && await old.isSameEntry(src);
			// Two names of one file: Linux does nothing. On a drive that does not see case, it is a change of the name.
			if (same && from.toLowerCase() !== to.toLowerCase()) return;
			const leave = old && !same ? await this.#prepare(to) : null;
			if (EDITOR.test(b.name)) await src.move((await this.#own(b.dir, true))!, OWN + b.name);
			else await src.move(dir, b.name);
			await leave?.();
			this.#forget(from);
			this.#forget(to);
			if (body) {
				await body.moved(await this.#file(to));
				this.#bodies.delete(from);
				this.#bodies.set(to, body);
			}
			for (const f of this.#open) if (f.path === from && !f.gone) {
				f.path = to;
				f.file = null;
			}
		});
	}

	async setattr(path: string, a: FsSetAttr): Promise<void> {
		// Modes, owners and times: the PC has no place for them.
		if (a.size === undefined || path === "/") return;
		const f = await this.open(path, { read: true, write: true, truncate: false, append: false });
		try {
			await f.setattr!(a);
			await f.fsync!();
		} finally {
			await f.close!();
		}
	}
}
