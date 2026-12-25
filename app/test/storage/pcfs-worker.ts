// SPDX-License-Identifier: 0BSD
// For test/pc-fs.ts: random calls of the file system over a real folder and
// over a model in memory; both must give the same, and the folder must have
// the result at the end.

import { FsError, type FsAttr, type FsDirEntry, type FsFile } from "unkernel-sdk/core/fs.ts";
import { MemoryFs } from "unkernel-sdk/core/memfs.ts";
import { PcFolder } from "../../src/pc-fs.ts";

type Msg = { root: FileSystemDirectoryHandle; own: FileSystemDirectoryHandle; seed: number; steps: number; /** One of CASES; "?" gives their names. */ name?: string };
const scope = globalThis as unknown as { postMessage(m: unknown): void; onmessage: (e: MessageEvent<Msg>) => void };

function random(seed: number): () => number {
	return () => {
		seed = seed + 0x6d2b79f5 | 0;
		let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
		t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
		return ((t ^ t >>> 14) >>> 0) / 4294967296;
	};
}

const text = (b: Uint8Array) => { let h = 0; for (const x of b) h = Math.imul(h, 31) + x | 0; return `${b.length}:${h}`; };
const outcome = async (fn: () => unknown): Promise<string> => {
	try {
		const r = await fn();
		return r instanceof Uint8Array ? text(r) : r === undefined ? "ok" : JSON.stringify(r);
	} catch (e) {
		// Linux has no rule which of these comes first.
		return e instanceof FsError ? e.code.replace("ENOTDIR", "ENOENT") : `not an FsError: ${(e as Error).stack}`;
	}
};

async function run({ root, own, seed, steps }: Msg): Promise<{ calls: Record<string, number>; files: number }> {
	const r = random(seed), troubles: unknown[] = [], pc = new PcFolder({ own: async () => own, onTrouble: (t) => troubles.push(t), onLost: (t) => troubles.push(t) }), mem = new MemoryFs();
	await pc.connect(root);
	const names = ["a", "b.txt", "c~", "d", "d e", "ü"], editor = (p: string) => p.endsWith("~"), calls: Record<string, number> = {}, open: { p: FsFile; m: FsFile; path: string }[] = [];
	/** Only a file can have a name with "~". */
	const path = () => "/" + Array.from({ length: 1 + Math.floor(r() * 3) }, () => names[Math.floor(r() * names.length)]!).join("/").replace(/~(?=\/)/g, "");
	const log: string[] = [], ids = new Map<unknown, number>();
	let now = "";
	const both = async (what: string, a: () => unknown, b: () => unknown) => {
		calls[what] = (calls[what] ?? 0) + 1;
		const [x, y] = [await outcome(a), await outcome(b)];
		log.push(`${what} ${now} = ${x}`.slice(0, 120));
		if (x !== y) throw new Error(`${what}: the folder gives ${x}, the model ${y}`);
		return x;
	};
	const how = (write: boolean, truncate: boolean) => ({ read: true, write, truncate, append: false });
	/** Open on both sides; the files stay open when both have one. */
	const opened = async (what: string, at: string, a: () => FsFile | Promise<FsFile>, b: () => FsFile | Promise<FsFile>) => {
		let p: FsFile | null = null, m: FsFile | null = null;
		await both(what, async () => { p = await a(); }, async () => { m = await b(); });
		if (p && m) open.push({ p, m, path: at });
	};
	const attr = (a: FsAttr) => [a.type, a.type === "file" ? a.size : 0];
	const list = (l: FsDirEntry[]) => l.map((e) => `${e.name} ${e.type}`).sort();
	for (let i = 0; i < steps; i++) {
		const k = r(), at = path(), to = path(), f = open[Math.floor(r() * open.length)], wr = f?.p.write && f;
		now = `${i}: ${at} ${to} [${f?.path} #${f ? ids.get(f) ?? (ids.set(f, ids.size), ids.get(f)) : ""}]`;
		try {
			if (k < 0.1 && editor(at)) continue;
			if (k < 0.1) await both("mkdir", () => pc.mkdir(at, 0o755), () => mem.mkdir(at, 0o755));
			else if (k < 0.2) await opened("create", at, () => pc.create(at, 0o644), () => mem.create(at, 0o644));
			else if (k < 0.27) {
				const o = how(true, r() < 0.3);
				await opened("open", at, () => pc.open(at, o), () => mem.open(at, o));
			} else if (k < 0.32) await opened("open-read", at, () => pc.open(at, how(false, false)), async () => ({ ...await mem.open(at, how(false, false)), write: undefined }));
			else if (k < 0.48) {
				const n = r() < 0.1 ? 700_000 : 1 + Math.floor(r() * 5000), off = Math.floor(r() * (r() < 0.1 ? 3_000_000 : 20_000)), seedOf = r() * 251 | 0, b = new Uint8Array(n).map((_, x) => x * 7 + seedOf);
				if (wr) await both("write", () => wr.p.write!(off, b), () => wr.m.write!(off, b));
			} else if (k < 0.6 && f) {
				const off = Math.floor(r() * 30_000), n = 1 + Math.floor(r() * 100_000);
				await both("read", () => f.p.read(off, n), async () => (await f.m.read(off, n)).slice());
			} else if (k < 0.64) {
				const size = Math.floor(r() * 400_000);
				if (wr) await both("truncate", () => wr.p.setattr!({ size }), () => wr.m.setattr!({ size }));
			} else if (k < 0.68 && f) await both("fsync", () => f.p.fsync!(), () => undefined);
			else if (k < 0.76 && f) {
				open.splice(open.indexOf(f), 1);
				await both("close", () => f.p.close!(), () => undefined);
			} else if (k < 0.82) {
				const dir = mem.stat(at)?.type === "dir";
				await both("remove", () => pc.remove(at, dir), () => mem.remove(at, dir));
			} else if (k < 0.88) {
				// A folder cannot be renamed; mv then copies it.
				if (mem.stat(at)?.type === "dir") await both("rename-folder", () => pc.rename(at, to), () => { throw new FsError("EXDEV"); });
				else if (at !== to && editor(at) === editor(to)) await both("rename", () => pc.rename(at, to), () => mem.rename(at, to));
			} else if (k < 0.94) await both("getattr", async () => attr(await pc.getattr(at)), () => attr(mem.getattr(at)));
			else await both("readdir", async () => list(await pc.readdir(at)), () => list(mem.readdir(at)));
			const file = f && await both("file-size", async () => (await f.p.getattr!()).size, async () => (await f.m.getattr!()).size);
			void file;
		} catch (e) {
			throw new Error(`step ${i}, ${at} ${to}${f ? `, open ${f.path}` : ""}: ${(e as Error).message}\n${log.slice(-90).join("\n")}`);
		}
	}
	for (const f of open) await f.p.close!();
	if (pc.waiting.length || troubles.length) throw new Error(`not in place: ${pc.waiting} ${JSON.stringify(troubles)}`);
	// Another start of the page sees the same tree.
	const again = new PcFolder({ own: async () => own });
	await again.connect(root);
	let files = 0;
	const walk = async (at: string): Promise<void> => {
		await both("walk", async () => list(await again.readdir(at)), () => list(mem.readdir(at)));
		for (const e of mem.readdir(at)) {
			const p = `${at === "/" ? "" : at}/${e.name}`;
			if (e.type === "dir") await walk(p);
			else {
				files++;
				const n = mem.stat(p)!.size!, a = await again.open(p, how(false, false)), b = mem.open(p, how(false, false));
				if (await outcome(() => a.read(0, n + 1)) !== await outcome(async () => (await b.read(0, n + 1)).slice())) throw new Error(`${p} has other content`);
			}
		}
	};
	await walk("/");
	return { calls, files };
}

const flags = { read: { read: true, write: false, truncate: false, append: false }, write: { read: true, write: true, truncate: false, append: false }, cut: { read: true, write: true, truncate: true, append: false } };
const bytes = (s: string) => new TextEncoder().encode(s);
const eq = (what: string, a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)}, not ${JSON.stringify(b)}`); };

/** Single sequences that a program or the PC makes. Each gets a new folder. */
const CASES: Record<string, (c: { pc: PcFolder; root: FileSystemDirectoryHandle; put(n: string, s: string): Promise<void>; get(n: string): Promise<string>; code(fn: () => unknown): Promise<string>; troubles: { path: string }[]; other: FileSystemDirectoryHandle }) => Promise<void>> = {
	/** sed -i, git, rsync: write another file, close it, rename it over the good one. The drive is full at the close. */
	async "a save that fails never takes the place of a good file"({ pc, put, get, code, troubles }) {
		await put("good", "GOOD");
		const proto = FileSystemFileHandle.prototype, real = proto.createWritable;
		const t = await pc.create("/temp", 0o600);
		await t.write!(0, bytes("NEW"));
		proto.createWritable = async function (this: FileSystemFileHandle, o) {
			const w = await real.call(this, o);
			w.close = async () => { await w.abort(); throw new DOMException("full", "QuotaExceededError"); };
			return w;
		};
		try {
			eq("close", await code(() => t.close!()), "ENOSPC");
			eq("rename", await code(() => pc.rename("/temp", "/good")), "ENOSPC");
			eq("open", await code(() => pc.open("/temp", flags.read)), "ENOSPC");
			eq("append", await code(() => pc.open("/temp", flags.write)), "ENOSPC");
			const u = await pc.open("/good", flags.write);
			await u.write!(0, bytes("BAD!"));
			eq("fsync", await code(() => u.fsync!()), "ENOSPC");
			eq("fsync again", await code(() => u.fsync!()), "ENOSPC");
			eq("read", await code(() => u.read(0, 4)), "ENOSPC");
			eq("close after fsync failed", await code(() => u.close!()), "ENOSPC");
		} finally {
			proto.createWritable = real;
		}
		eq("the good file", await get("good"), "GOOD");
		eq("troubles", troubles.map((x) => x.path), ["/temp", "/good"]);
		// A program can write it anew, or remove it.
		const v = await pc.open("/good", flags.cut);
		await v.write!(0, bytes("BETTER"));
		await v.close!();
		eq("written anew", await get("good"), "BETTER");
		await pc.remove("/temp", false);
		eq("removed", await code(() => pc.getattr("/temp")), "ENOENT");
	},
	async "two programs make one lock file at the same time"({ pc, code }) {
		for (let i = 0; i < 20; i++) eq("results", (await Promise.all([0, 1, 2].map(() => code(() => pc.create(`/lock${i}`, 0o600))))).sort(), ["EEXIST", "EEXIST", "ok"]);
	},
	async "an open that cuts and one that does not, at the same time"({ pc, put, get }) {
		await put("f", "old content");
		const [a, b] = await Promise.all([pc.open("/f", flags.write), pc.open("/f", flags.cut)]);
		await a.write!(0, bytes("new"));
		await a.fsync!();
		await new Promise((r) => setTimeout(r, 2500));
		eq("after the pause", await get("f"), "new");
		await a.close!();
		await b.close!();
		eq("at the end", await get("f"), "new");
	},
	/** rsync --delete must not see an empty folder. */
	async "a folder that is not connected is an error, and another one is not a mix"({ pc, root, put, code, other }) {
		await put("f", "of A");
		const r = await pc.open("/f", flags.read), w = await pc.create("/g", 0o600);
		await w.write!(0, bytes("for A"));
		await pc.connect(null);
		eq("list", await code(() => pc.readdir("/")), "ENOTCONN");
		eq("read", await code(() => r.read(0, 9)), "ESTALE");
		await pc.connect(other);
		eq("another folder", [await pc.readdir("/"), await code(() => r.read(0, 9)), await code(() => w.write!(0, bytes("x"))), await code(() => pc.getattr("/g"))], [[], "ESTALE", "ESTALE", "ENOENT"]);
		await pc.connect(root);
		eq("what was written", await (await (await root.getFileHandle("g")).getFile()).text(), "for A");
	},
	async "the PC changes a file that a program reads or writes"({ pc, put, get, code }) {
		await put("f", "a".repeat(200_000));
		const r = await pc.open("/f", flags.read);
		eq("first part", (await r.read(0, 5)).length, 5);
		await put("f", "b".repeat(200_000));
		eq("second part", await code(() => r.read(100_000, 5)), "ESTALE");
		eq("another open", new TextDecoder().decode(await (await pc.open("/f", flags.read)).read(0, 3)), "bbb");
		// tail -f: the file only grew.
		await put("log", "one\n");
		const l = await pc.open("/log", flags.read);
		eq("log", (await l.read(0, 100)).length, 4);
		await put("log", "one\ntwo\n");
		eq("log grew", new TextDecoder().decode(await l.read(4, 100)), "two\n");
		const w = await pc.open("/f", flags.write);
		await w.write!(5, bytes("LINUX"));
		await put("f", "c".repeat(1000));
		eq("both wrote", await code(() => w.fsync!()), "ESTALE");
		eq("close after conflict", await code(() => w.close!()), "ESTALE");
		eq("the PC wins", await get("f"), "c".repeat(1000));
	},
	async "a file that the PC does not give away stays as it is"({ pc, put, get, code }) {
		await put("f", "one");
		const w = await pc.open("/f", flags.write), r = await pc.open("/f", flags.read), proto = FileSystemDirectoryHandle.prototype, real = proto.removeEntry;
		await w.write!(3, bytes(" two"));
		proto.removeEntry = async () => { throw new DOMException("in use", "NoModificationAllowedError"); };
		eq("remove", await code(() => pc.remove("/f", false)), "EBUSY");
		proto.removeEntry = real;
		await w.write!(7, bytes(" three"));
		await w.fsync!();
		eq("content", await get("f"), "one two three");
		await pc.remove("/f", false);
		await w.write!(0, bytes("ONE"));
		eq("a removed file that is open", new TextDecoder().decode(await r.read(0, 100)), "ONE two three");
		const n = await pc.create("/f", 0o600);
		eq("a new one", [(await n.getattr!()).size, (await r.getattr!()).size], [0, 13]);
		await n.write!(0, bytes("new"));
		for (const f of [w, r, n]) await f.close!();
		eq("the new content", await get("f"), "new");
	},
	/** vim: a copy "f~", write "f", remove the copy. git: a folder .git. */
	async "names that the PC cannot have"({ pc, root, put, code }) {
		await put("f", "text");
		const c = await pc.create("/f~", 0o600);
		await c.write!(0, bytes("copy"));
		await c.close!();
		eq("list", (await pc.readdir("/")).map((e) => e.name).sort(), ["f", "f~"]);
		eq("read", new TextDecoder().decode(await (await pc.open("/f~", flags.read)).read(0, 9)), "copy");
		eq("mv", await code(() => pc.rename("/f", "/g~")), "EXDEV");
		await pc.rename("/f~", "/h~");
		await pc.remove("/h~", false);
		eq("list after it", (await pc.readdir("/")).map((e) => e.name), ["f"]);
		eq(".git", await code(() => pc.mkdir("/.git", 0o755)), "EACCES");
		eq("a:b", [await code(() => pc.create("/a:b", 0o600)), await code(() => pc.getattr("/a:b"))], ["EINVAL", "ENOENT"]);
		const names: string[] = [];
		for await (const n of (root as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(n);
		eq("on the PC", names, ["f"]);
	},
	async "the PC removes, and replaces a file with a folder"({ pc, root, put, code }) {
		await pc.mkdir("/d", 0o755);
		await put("x", "file");
		eq("before", [(await pc.getattr("/d")).type, (await pc.getattr("/x")).type], ["dir", "file"]);
		await root.removeEntry("d");
		await root.removeEntry("x");
		await root.getDirectoryHandle("x", { create: true });
		await put("keep.crswap", "a file of the user");
		eq("list", (await pc.readdir("/")).map((e) => e.name).sort(), ["keep.crswap", "x"]);
		eq("after", [await code(() => pc.getattr("/d")), (await pc.getattr("/x")).type], ["ENOENT", "dir"]);
	},
	async "a large file that grows, with reads of what was written"({ pc, get }) {
		const f = await pc.create("/big", 0o600), n = 40, one = 1 << 20;
		for (let i = 0; i < n; i++) await f.write!(i * one, new Uint8Array(one).fill(i + 1));
		eq("read back", [(await f.read(3 * one, 1))[0], (await f.read(39 * one, 1))[0]], [4, 40]);
		await f.write!(5 * one + 7, bytes("x"));
		await f.close!();
		const all = await get("big");
		eq("size", [all.length, all.charCodeAt(5 * one + 7), all.charCodeAt(5 * one + 8), all.charCodeAt(39 * one)], [n * one, 120, 6, 40]);
	},
};

async function one(name: string, root: FileSystemDirectoryHandle, own: FileSystemDirectoryHandle): Promise<void> {
	const dir = async (n: string) => root.getDirectoryHandle(n, { create: true }), a = await dir("A"), troubles: { path: string }[] = [];
	const pc = new PcFolder({ own: async () => own, onTrouble: (t) => troubles.push(t) });
	await pc.connect(a);
	await CASES[name]!({
		pc, root: a, other: await dir("B"), troubles, code: (fn) => outcome(async () => { await fn(); }),
		// As another program of the PC does it.
		async put(n, s) { const w = await (await a.getFileHandle(n, { create: true })).createWritable(); await w.write(s); await w.close(); },
		async get(n) { return (await (await a.getFileHandle(n)).getFile()).text(); },
	});
}

scope.onmessage = ({ data }) => {
	const work: Promise<unknown> = data.name === "?" ? Promise.resolve(Object.keys(CASES)) : data.name ? one(data.name, data.root, data.own) : run(data);
	work.then((ok) => scope.postMessage({ ok: ok ?? null }), (e) => scope.postMessage({ error: String((e as Error).message ?? e) }));
};
