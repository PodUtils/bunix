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
//   2. A reader sees one version of a file, and a writer changes only the
//      version that it knows. If the PC changes it, that is ESTALE, except
//      for a reader at the end of a file that grew. This holds also for a
//      saved machine that goes on some days later (state(), restore()).
//   3. A step that changes names runs alone (#names), and it changes nothing
//      here before the PC has done it.

import { FsError, type Fs, type FsAttr, type FsDirEntry, type FsFile, type FsOpenFlags, type FsSetAttr } from "unkernel-sdk/core/fs.ts";
import { Body, MOST_GONE } from "./pc-body.ts";
import { fsError, nameOf, trouble, type PcOptions } from "./pc-errors.ts";
import { EDITOR, OWN, PcNames, WAY, split, type Dir } from "./pc-names.ts";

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

/** What a saved machine must know about its open files. Plain data. */
export interface FolderState {
	/** How each open file looked when Linux saw it last. */
	seen: Record<string, string>;
	/** Files that could not be saved. */
	lost: string[];
}

export class PcFolder implements Fs {
	#gen = 0;
	#o: PcOptions;
	#at: PcNames;
	#bodies = new Map<string, Body>();
	#open = new Set<OpenFile>();
	#queue: Promise<unknown> = Promise.resolve();
	#since = Date.now();
	/** Of a saved machine, until it runs. */
	#expect = new Map<string, string>();

	constructor(o: PcOptions = {}) {
		this.#o = o;
		this.#at = new PcNames(o);
	}

	get connected(): boolean {
		return this.#at.root !== null;
	}

	/** Connect the folder; null: take it away. After another folder, files that are open belong to nothing. */
	connect(root: FileSystemDirectoryHandle | null): Promise<void> {
		// The first one counts at once: a saved machine opens its files again before anything else runs.
		if (!this.#at.root && !this.#gen) this.#at.root = root as Dir | null;
		return this.#names(async () => {
			const before = this.#at.root, same = !!before && !!root && await before.isSameEntry(root).catch(() => false);
			if (before && !same) await this.#commit().catch(() => {});
			this.#at.root = root as Dir | null;
			this.#at.clear();
			if (same || !before) return;
			this.#gen++;
			for (const b of this.#bodies.values()) await b.stop(new FsError("ESTALE", "another folder is connected"));
			this.#bodies.clear();
		});
	}

	/** Put all that Linux wrote in place on the PC. */
	async sync(): Promise<void> {
		// A step that runs now can still open a file, or give one another name.
		await this.#names(async () => {});
		await this.#commit();
	}

	async #commit(): Promise<void> {
		const all = await Promise.allSettled([...this.#bodies.values()].filter((b) => !b.failed).map((b) => b.commit()));
		for (const r of all) if (r.status === "rejected") throw fsError(r.reason);
	}

	/** For a saved machine, after sync(). */
	state(): FolderState {
		const seen: FolderState["seen"] = {}, lost = [...this.#bodies].filter(([, b]) => b.failed).map(([p]) => p);
		for (const f of this.#open) if (!f.gone && f.gen === this.#gen) {
			const s = f.body ? f.body.seen ?? "" : f.stamp && `${f.stamp.size} ${f.stamp.mtime}`;
			if (s !== null) seen[f.path] = s;
		}
		return { seen, lost };
	}

	/** Before a saved machine opens its files again. */
	restore(s: FolderState): void {
		this.#expect = new Map(Object.entries(s.seen));
		for (const p of s.lost) this.#bodies.set(p, Body.lost(new FsError("EIO", "this file was not saved")));
	}

	/** The files of the saved machine are open again. */
	started(): void {
		this.#expect.clear();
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

	// --- reads -------------------------------------------------------------------------

	#attr(type: "file" | "dir", size: number, mtimeMs: number): FsAttr {
		return { type, size, mtimeMs, ctimeMs: mtimeMs, atimeMs: mtimeMs, mode: 0o755, nlink: type === "dir" ? 2 : 1, uid: this.#o.owner?.uid, gid: this.#o.owner?.gid };
	}

	getattr(path: string): FsAttr | Promise<FsAttr> {
		// The folder itself is always there, or Linux could not keep it mounted.
		if (path === "/") return this.#attr("dir", 0, this.#since);
		const b = this.#bodies.get(path);
		if (b) return this.#attr("file", b.size, b.mtime);
		return this.#at.call(path, async () => {
			const other = await this.#body(path);
			if (other) return this.#attr("file", other.body.size, other.body.mtime);
			for (let again = false; ; again = true) {
				const known = this.#at.has(path), h = await this.#at.any(path);
				try {
					if (h.kind === "directory") {
						// A handle does not know that its folder is gone. So ask for the name again.
						if (known) await this.#at.get(path, "directory", false);
						return this.#attr("dir", 0, this.#since);
					}
					const f = await (h as FileSystemFileHandle).getFile();
					return this.#attr("file", f.size, f.lastModified);
				} catch (e) {
					// Another program of the PC replaced it, perhaps with an entry of the other kind.
					if (again || !["NotFoundError", "TypeMismatchError"].includes(nameOf(e))) throw e;
					this.#at.forget(path);
				}
			}
		});
	}

	readdir(path: string): Promise<FsDirEntry[]> {
		return this.#at.call(path, async () => {
			const out = new Map<string, FsDirEntry>(), at = path === "/" ? "" : path;
			const add = (name: string, h: FileSystemHandle) => {
				this.#at.know(`${at}/${name}`, h);
				out.set(name, { name, type: h.kind === "directory" ? "dir" : "file" });
			};
			for await (const [name, h] of (await this.#at.dir(path)).entries()) if (!this.#isWriter(at, name) && !(EDITOR.test(name) && h.kind === "file")) add(name, h);
			const own = await this.#at.own(path, false);
			if (own) for await (const [name, h] of own.entries()) if (name.startsWith(OWN)) add(name.slice(OWN.length), h);
			return [...out.values()];
		});
	}

	/** The file in which the browser collects the new content of a file that Linux writes now. */
	#isWriter(dir: string, name: string): boolean {
		const m = /^(.*?)(\.\d+)?\.crswap$/.exec(name);
		return !!m && !!this.#bodies.get(`${dir}/${m[1]}`)?.writing;
	}

	statfs() {
		// The browser does not tell the free space. A small number would stop programs that ask first.
		const blocks = 2 ** 28;
		return { bsize: 4096, blocks, bfree: blocks, bavail: blocks, files: 2 ** 31, ffree: 2 ** 31, namelen: 255 };
	}

	// --- open files ----------------------------------------------------------------------

	open(path: string, flags: FsOpenFlags): Promise<FsFile> {
		if (flags.write || flags.truncate) return this.#names(() => this.#at.call(path, async () => this.#writer(path, await this.#at.file(path), flags.truncate)));
		return this.#at.call(path, async () => {
			const at = await this.#body(path), f = this.#opened(at?.path ?? path, null), was = this.#expect.get(path)?.split(" ").map(Number);
			if (at?.body.failed) throw at.body.failed;
			if (!at) f.file = await this.#fresh(path);
			if (was) {
				// The next read compares it.
				f.file = null;
				f.stamp = { size: was[0]!, mtime: was[1]! };
			}
			return this.#handle(f);
		});
	}

	#opened(path: string, body: Body | null): OpenFile {
		return { path, gen: this.#gen, body, file: null, stamp: null, gone: false };
	}

	/** The file as the PC has it now. */
	async #fresh(path: string): Promise<File> {
		try {
			return await (await this.#at.file(path)).getFile();
		} catch (e) {
			if (nameOf(e) !== "NotFoundError") throw e;
			this.#at.forget(path);
			return (await this.#at.file(path)).getFile();
		}
	}

	/** Open for writes. Only from a step of #names. */
	async #writer(path: string, h: FileSystemFileHandle, truncate: boolean, made = false): Promise<FsFile> {
		this.#mayWrite();
		const at = await this.#body(path), key = at?.path ?? path, was = this.#expect.get(path);
		let body = at?.body;
		if (body?.failed) {
			// The program that writes it anew may do so. Any other one must know that the content is not there.
			if (!truncate) throw body.failed;
			body = undefined;
		}
		if (!body) {
			const b: Body = await Body.open(h, (e) => this.#o.onTrouble?.(trouble(this.#pathOf(b) ?? key, e)), made);
			if (was !== undefined && !truncate && b.seen !== was) throw new FsError("ESTALE", "the PC changed the file while Linux was saved");
			this.#bodies.set(key, body = b);
		}
		body.users++;
		const f = this.#handle(this.#opened(key, body));
		if (truncate) await body.truncate(0);
		return f;
	}

	#pathOf(b: Body): string | undefined {
		for (const [p, x] of this.#bodies) if (x === b) return p;
		return undefined;
	}

	/** The body of a file, and its path there: on a drive that does not see case, "A" and "a" are one file. */
	async #body(path: string): Promise<{ path: string; body: Body } | null> {
		const own = this.#bodies.get(path), low = path.toLowerCase();
		if (own) return { path, body: own };
		for (const [p, body] of this.#bodies) if (p.toLowerCase() === low && await this.#at.one(p, path)) return { path: p, body };
		return null;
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
			read: (at, n) => this.#at.call(f.path, async () => body()?.read(at, n) ?? this.#readFile(f, at, n)),
			...(f.body ? { write: (at: number, data: Uint8Array) => this.#at.call(f.path, async () => body()!.write(at, data)) } : {}),
			getattr: () => this.#at.call(f.path, async () => {
				const b = body();
				if (b) return this.#attr("file", b.size, b.mtime);
				if (f.gone) return this.#attr("file", f.file!.size, f.stamp?.mtime ?? this.#since);
				const now = await this.#fresh(f.path);
				return this.#attr("file", now.size, now.lastModified);
			}),
			setattr: async (a) => {
				if (a.size === undefined) return;
				if (f.body) await this.#at.call(f.path, async () => body()!.truncate(a.size!));
				else await this.setattr(f.path, a);
			},
			// Also through a file that is open for reads only: the program wants the content of the file to be safe.
			fsync: () => this.#at.call(f.path, async () => (body() ?? (f.gone ? null : (await this.#body(f.path))?.body))?.commit()),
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
			const path = this.#pathOf(b);
			if (--b.users || b.dirty || b.failed || path === undefined) return;
			this.#bodies.delete(path);
			// Programs that only read had the content from there.
			for (const x of this.#open) if (x.path === path && !x.gone) x.file = x.stamp = null;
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
		return this.#names(() => this.#at.call(path, async () => {
			this.#mayWrite();
			return fn();
		}));
	}

	create(path: string, _mode: number): Promise<FsFile> {
		return this.#change(path, async () => {
			if (await this.#there(path)) throw new FsError("EEXIST", path);
			return this.#writer(path, await this.#at.get(path, "file", true) as FileSystemFileHandle, false, true);
		});
	}

	mkdir(path: string, _mode: number): Promise<void> {
		return this.#change(path, async () => {
			if (await this.#there(path)) throw new FsError("EEXIST", path);
			await this.#at.get(path, "directory", true);
		});
	}

	remove(path: string, dir: boolean): Promise<void> {
		return this.#change(path, async () => {
			const h = await this.#at.any(path), at = split(path);
			if (dir !== (h.kind === "directory")) throw new FsError(dir ? "ENOTDIR" : "EISDIR", path);
			if (dir) {
				// The PC does not know what the browser has of this folder.
				if ((await this.readdir(path)).length) throw new FsError("ENOTEMPTY", path);
				await (await this.#at.dir(at.dir)).removeEntry(at.name);
				await (await this.#at.own(at.dir, false))?.removeEntry(WAY + at.name, { recursive: true }).catch(() => {});
			} else await this.#takeAway(path, async () => {
				if (EDITOR.test(at.name)) await (await this.#at.own(at.dir, false))!.removeEntry(OWN + at.name);
				else await (await this.#at.dir(at.dir)).removeEntry(at.name);
			});
			this.#at.forget(path);
		});
	}

	/** `go` removes or replaces the file at a path. The programs that have it open keep its content. */
	async #takeAway(path: string, go: () => Promise<void>): Promise<void> {
		const at = await this.#body(path), body = at?.body ?? null, key = at?.path ?? path, readers = [...this.#open].filter((f) => f.path === key && !f.body && !f.gone), kept = new Map<string, Blob>(), of = new Map<OpenFile, Blob>();
		if (!body) for (const f of readers) {
			const file = (f.file ?? await this.#fresh(path)) as File, id = `${file.size} ${file.lastModified}`;
			if (file.size > MOST_GONE) throw new FsError("EBUSY", "a program has this large file open");
			if (!kept.has(id)) kept.set(id, new Blob([await file.arrayBuffer()]));
			of.set(f, kept.get(id)!);
		}
		if (body && !body.failed) await body.leave(body.users + readers.length > 0, go);
		else await go();
		if (body) this.#bodies.delete(key);
		for (const f of readers) {
			f.gone = true;
			f.body = body;
			f.file = of.get(f) ?? null;
			if (body) body.users++;
		}
	}

	rename(from: string, to: string): Promise<void> {
		return this.#change(from, async () => {
			const src = await this.#at.any(from) as Movable, a = split(from), b = split(to), at = await this.#body(from), body = at?.body;
			if ((src.kind as string) === "directory") throw new FsError("EXDEV", "the browser cannot rename a folder");
			// The new content did not come to the PC. It must not take the place of a good file.
			if (body?.failed) throw body.failed;
			const dir = await this.#at.dir(b.dir), old = await this.#at.any(to).catch((e) => { if (nameOf(e) !== "NotFoundError") throw e; return null; });
			if (old?.kind === "directory") throw new FsError("EISDIR", to);
			// Between the PC and the browser nothing can move. mv and the editors then copy.
			if (EDITOR.test(a.name) !== EDITOR.test(b.name) || !src.move) throw new FsError("EXDEV", "the browser cannot move the file there");
			const spelling = from.toLowerCase() === to.toLowerCase(), same = !!old && (spelling ? await this.#at.one(from, to) : await old.isSameEntry(src));
			// Two names of one file: Linux does nothing. On a drive that does not see case, it is a change of the name.
			if (same && !spelling) return;
			const move = async (): Promise<FileSystemFileHandle> => {
				if (EDITOR.test(b.name)) await src.move!((await this.#at.own(b.dir, true))!, OWN + b.name);
				else await src.move!(dir, b.name);
				// It is done. Nothing after this is a failure of the rename.
				this.#at.forget(from);
				this.#at.forget(to);
				return this.#at.file(to).catch(() => src);
			}, go = async () => void await (body ? body.move(move) : move());
			await (old && !same ? this.#takeAway(to, go) : go());
			const key = at?.path ?? from;
			if (body) {
				this.#bodies.delete(key);
				this.#bodies.set(to, body);
			}
			for (const f of this.#open) if (f.path === key && !f.gone) {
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
