// SPDX-License-Identifier: 0BSD
// Run with Node 24: node --test app/test/storage/pc-hostile.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { registerHooks } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";

// The SDK that the build made (app/build.sh sdk).
const sdk = pathToFileURL(join(process.env.WORK ?? join(import.meta.dirname, "../../.work"), "sdk/js/core/fs.ts"));
registerHooks({ resolve(id, context, next) {
	return id === "unkernel-sdk/core/fs.ts" ? { url: sdk.href, shortCircuit: true } : next(id, context);
} });
const { PcFolder } = await import("../../src/pc-fs.ts");
type Guest = InstanceType<typeof PcFolder>;
type Open = Awaited<ReturnType<Guest["open"]>>;
type Image = Record<string, string>;
type Patch = Record<string, string | null>;
const faults = ["NotFoundError", "NoModificationAllowedError", "NotAllowedError", "QuotaExceededError", "InvalidStateError"];
function fail(name: string): never { throw new DOMException(name, name); }
const flags = (truncate = false, append = false) => ({ read: true, write: true, truncate, append });
const reader = { ...flags(), write: false };
const old = "abcdef", fresh = "new contents", outside = "PC edit";
const stop = Symbol("program stopped");

class Entry {
	name: string;
	parent?: Entry;
	kind: "file" | "directory";
	children = new Map<string, Entry>();
	data = Buffer.alloc(0);
	mtime = 0;
	locks = new Map<object, { generation: number; exclusive: boolean }>();
	constructor(name: string, kind: Entry["kind"], parent?: Entry) {
		this.name = name; this.kind = kind; this.parent = parent;
	}
}
type Call = { op: string; api: string; target?: string };
type Plan = { at: number; event: string };
class Disk {
	root = new Entry("", "directory");
	own = new Entry("@", "directory");
	generation = 1;
	clock = 1;
	fold: boolean;
	calls: Call[] = [];
	op = "";
	target?: string;
	plan?: Plan;
	hit = false;
	check = () => {};
	edit = (_remove: boolean) => {};
	constructor(fold: boolean) {
		this.fold = fold;
		this.put("a", old); this.put("guard", "leave me alone");
	}
	key(name: string) { return this.fold ? name.toLowerCase() : name; }
	put(name: string, text: string) {
		const key = this.key(name), e = this.root.children.get(key) ?? new Entry(name, "file", this.root);
		e.data = Buffer.from(text, "latin1"); e.mtime = ++this.clock;
		this.root.children.set(key, e);
	}
	image(): Image {
		const out: Image = {};
		function walk(d: Entry, prefix: string) {
			for (const e of d.children.values()) {
				const path = prefix + e.name;
				if (e.kind === "file") out[path] = e.data.toString("latin1");
				else { out[path + "/"] = ""; walk(e, path + "/"); }
			}
		}
		walk(this.root, ""); walk(this.own, "@/");
		return out;
	}
	live(e: Entry): boolean {
		return !e.parent || (e.parent.children.get(this.key(e.name)) === e && this.live(e.parent));
	}
	handle(e: Entry, gen = this.generation): Handle { return new Handle(this, e, gen); }
	async call<T>(h: Handle, api: string, body: () => T): Promise<T> {
		if (h.gen !== this.generation) fail("InvalidStateError");
		if (this.op) {
			this.calls.push({ op: this.op, api, target: this.target });
			if (this.plan?.at === this.calls.length) {
				this.hit = true;
				const event = this.plan.event;
				if (faults.includes(event)) fail(event);
				await nextTurn(); // The call has started but has made no change yet.
				if (event === "kill") this.generation++;
				if (event === "edit" || event === "remove") this.edit(event === "remove");
			}
		}
		if (h.gen !== this.generation) fail("InvalidStateError");
		if (!this.live(h.e)) fail(api === "snapshot.read" ? "NotReadableError" : "NotFoundError");
		const value = body();
		this.check();
		return value;
	}
}

class Handle {
	d: Disk; e: Entry; gen: number;
	constructor(d: Disk, e: Entry, gen: number) { this.d = d; this.e = e; this.gen = gen; }
	get kind() { return this.e.kind; }
	get name() { return this.e.name; }
	call<T>(api: string, body: () => T) { return this.d.call(this, api, body); }
	isSameEntry(h: Handle) { return this.call("isSameEntry", () => this.e === h.e); }
	queryPermission() { return this.call("queryPermission", () => "granted"); }
	child(name: string, kind: Entry["kind"], create = false) {
		return this.call(`get ${kind} ${name}${create ? " create" : ""}`, () => {
			const key = this.d.key(name);
			let e = this.e.children.get(key);
			if (!e && create) {
				e = new Entry(name, kind, this.e); e.mtime = ++this.d.clock;
				this.e.children.set(key, e);
			}
			if (!e) fail("NotFoundError");
			if (e.kind !== kind) fail("TypeMismatchError");
			return this.d.handle(e, this.gen);
		});
	}
	getDirectoryHandle(n: string, o = { create: false }) { return this.child(n, "directory", o.create); }
	getFileHandle(n: string, o = { create: false }) { return this.child(n, "file", o.create); }
	locked(e: Entry) { return [...e.locks.values()].some(l => l.generation === this.gen); }
	removeEntry(name: string, o = { recursive: false }) {
		return this.call(`remove ${name}`, () => {
			const key = this.d.key(name), e = this.e.children.get(key);
			if (!e) fail("NotFoundError");
			if (e.children.size && !o.recursive) fail("InvalidModificationError");
			if (this.locked(e)) fail("NoModificationAllowedError");
			this.e.children.delete(key);
		});
	}
	async *entries() {
		const it = this.e.children.values();
		for (;;) {
			const n = await this.call("entries.next", () => it.next());
			if (n.done) return;
			yield [n.value.name, this.d.handle(n.value, this.gen)] as const;
		}
	}
	async *keys() { for await (const [name] of this.entries()) yield name; }
	async *values() { for await (const [, h] of this.entries()) yield h; }
	move(to: Handle | string, name?: string) {
		return this.call("move", () => {
			const dir = typeof to === "string" ? this.e.parent! : to.e;
			if (!this.d.live(dir)) fail("NotFoundError");
			const n = typeof to === "string" ? to : name!, k = this.d.key(n), dest = dir.children.get(k);
			if (dest?.kind === "directory") fail("TypeMismatchError");
			if (this.locked(this.e) || (dest && this.locked(dest))) fail("NoModificationAllowedError");
			this.e.parent!.children.delete(this.d.key(this.name));
			this.e.parent = dir; this.e.name = n; dir.children.set(k, this.e);
		});
	}
	getFile() {
		return this.call("getFile", () => {
			const stamp = this.e.mtime, h = this;
			function guard<T extends Blob>(blob: T): T {
				const slice = blob.slice.bind(blob), read = blob.arrayBuffer.bind(blob);
				const arrayBuffer = () => h.call("snapshot.read", () => {
					if (h.e.mtime !== stamp) fail("NotReadableError");
					return read();
				});
				return Object.assign(blob, {
					slice: (...args: Parameters<Blob["slice"]>) => guard(slice(...args)),
					arrayBuffer, bytes: async () => new Uint8Array(await arrayBuffer()),
					text: async () => new TextDecoder().decode(await arrayBuffer()),
					stream: () => new ReadableStream({ async start(c) {
						c.enqueue(new Uint8Array(await arrayBuffer())); c.close();
					} }),
				});
			}
			return guard(new File([this.e.data], this.name, { lastModified: stamp }));
		});
	}
	createWritable(o: { keepExistingData?: boolean; mode?: string } = {}) {
		return this.call("createWritable", () => {
			const e = this.e, token = {}, exclusive = o.mode === "exclusive";
			for (const l of e.locks.values())
				if (l.generation === this.gen && (exclusive || l.exclusive)) fail("NoModificationAllowedError");
			e.locks.set(token, { generation: this.gen, exclusive });
			let bytes = o.keepExistingData ? Buffer.from(e.data) : Buffer.alloc(0), pos = 0;
			const call = (api: string, fn: () => void) => this.call(api, () => {
				if (!e.locks.has(token)) fail("InvalidStateError");
				fn();
			});
			function resize(size: number) {
				const b = Buffer.alloc(size); bytes.copy(b); bytes = b; pos = Math.min(pos, size);
			}
			const seek = (n: number) => call("seek", () => { pos = n; });
			const truncate = (n: number) => call("truncate", () => resize(n));
			return { seek, truncate, async write(arg: any) {
				if (arg?.type === "truncate") return truncate(arg.size);
				if (arg?.type === "seek") return seek(arg.position);
				const cmd = arg?.type === "write", data = cmd ? arg.data : arg;
				const b = Buffer.from(data instanceof Blob ? await data.arrayBuffer() : data);
				return call("write", () => {
					const at = cmd ? arg.position ?? pos : pos;
					if (at + b.length > bytes.length) resize(at + b.length);
					b.copy(bytes, at); pos = at + b.length;
				});
			}, close: () => call("close", () => {
				e.data = bytes; e.mtime = ++this.d.clock; e.locks.delete(token);
			}), abort: () => call("abort", () => { e.locks.delete(token); }) };
		});
	}
}

function apply(base: Image, patch: Patch): Image {
	const next = { ...base };
	for (const [p, value] of Object.entries(patch)) {
		if (value === null) delete next[p]; else next[p] = value;
	}
	return next;
}
function same(a: Image, b: Image) {
	return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);
}
const programs = ["truncate", "temp", "backup", "append", "middle", "two writers", "unlink",
	"rename open", "reader fsync", "shrink and grow", "replace open", "read only"];
async function run(program: string, plan?: Plan, fold = false, context = "") {
	const d = new Disk(fold), reports: string[] = [];
	const mount = async () => {
		const gen = d.generation;
		const fs = new PcFolder({ readOnly: program === "read only",
			own: async () => d.handle(d.own, gen) as unknown as FileSystemDirectoryHandle,
			onTrouble: t => { if (gen === d.generation) reports.push(t.path); } });
		await fs.connect(d.handle(d.root, gen) as unknown as FileSystemDirectoryHandle);
		return fs;
	};
	let fs = await mount(), expected = d.image();
	d.plan = plan;
	// A guest call may publish one of these complete images. Inspect the tree
	// after every browser call, even when a later guest error would hide it.
	async function step<T>(op: string, action: () => T | PromiseLike<T>, patches: Patch[] = [], target?: string, errno?: string) {
		const states = [expected];
		for (const patch of patches) states.push(apply(states.at(-1)!, patch));
		const end = states.at(-1)!, gen = d.generation, count = reports.length, start = d.calls.length;
		let conflict = false, overlay: Patch = {}, violation = "";
		d.op = op; d.target = target;
		d.check = () => {
			const actual = d.image();
			if (!states.some(s => same(apply(s, overlay), actual)))
				violation ||= `unexpected tree during ${op}: ${JSON.stringify(actual)}`;
		};
		d.edit = remove => {
			assert.ok(target && !target.startsWith("@/"));
			conflict = !same(d.image(), end);
			overlay = { [target]: remove ? null : outside };
			if (remove) d.root.children.delete(d.key(target)); else d.put(target, outside);
			d.check();
		};
		let value: T | undefined, error: any;
		try { value = await action(); } catch (e) { error = e; }
		d.check(); d.check = () => {};
		assert.equal(violation, "");
		if (gen !== d.generation) throw stop; // No guest return survived the kill.
		const injected = !!plan && start < plan.at && d.hit;
		const reported = reports.length > count;
		if (error || reported) {
			if (error?.code === errno && errno && !reported) {
				assert.deepEqual(d.image(), expected);
				return undefined as T;
			}
			assert.ok(injected && plan!.event !== "slow", error?.stack ?? `unexpected report ${reports.slice(count)}`);
			if (error) assert.ok(error.code || error instanceof DOMException, String(error));
			// A rename first saves its source, and that can fail too.
			if (reported && target) assert.ok(reports.slice(count).some(r => r === "/" + target || op === "guest rename" && r === "/a"), String(reports));
			// A failed rename can have synced its source. Its old destination must survive.
			const rollback = states.length > 1 ? states.slice(0, -1) : states;
			assert.ok(rollback.some(s => same(apply(s, overlay), d.image())), `reported failure after publication in ${op}`);
			throw stop;
		}
		assert.ok(!errno, `${op} succeeded, expected ${errno}`);
		assert.ok(!conflict, `${op} silently accepted a conflicting PC change`);
		expected = apply(end, overlay);
		assert.deepEqual(d.image(), expected, `${op} returned success`);
		if (Object.keys(overlay).length) throw stop;
		return value as T;
	}
	const open = (n = "a", trunc = false, append = false) => step(`open ${n}`, () => fs.open("/" + n, flags(trunc, append)));
	const create = (n: string, physical = n) => step(`create ${n}`, () => fs.create("/" + n, 0o644), [{ [physical]: "" }]);
	const write = (f: Open, at: number, s: string) => step("guest write", async () => {
		assert.equal(await f.write!(at, Buffer.from(s)), s.length);
	});
	const close = (f: Open, patch?: Patch, target?: string) => step("guest close", () => f.close!(), patch ? [patch] : [], target);
	const sync = (f: Open, patch: Patch, target: string) => step("guest fsync", () => f.fsync!(), [patch], target);
	/** `physical`: the spelling of the name that the disk has. */
	const rename = (a: string, b: string, s: string, before: Patch[] = [], physical = a) =>
		step("guest rename", () => fs.rename("/" + a, "/" + b), [...before, { [physical]: null, [b]: s }], b);
	const read = (f: Open, s: string) => step("guest read", async () => {
		assert.equal(Buffer.from(await f.read(0, 64)).toString(), s);
	});
	try {
		try {
			if (program === "read only") {
				for (const action of [() => fs.open("/a", flags(true)), () => fs.create("/b", 0o600),
					() => fs.mkdir("/d", 0o755), () => fs.remove("/a", false), () => fs.rename("/a", "/b"),
					() => fs.setattr("/a", { size: 0 })])
					await step("read-only mutation", async () => { await action(); }, [], undefined, "EROFS");
				await read(await step("open reader", () => fs.open("/a", reader)), old);
			} else if (program === "temp" || program === "replace open") {
				const other = program === "replace open" ? await open() : null;
				const t = await create("tmp"); await write(t, 0, fresh);
				await sync(t, { tmp: fresh }, "tmp"); await close(t);
				await rename("tmp", "a", fresh);
				if (other) { await read(other, old); await write(other, 1, "!"); await close(other); }
			} else if (program === "backup") {
				// The two stores give EXDEV. Follow the editor's copy-and-unlink path.
				await step("backup rename", () => fs.rename("/a", "/a~"), [], undefined, "EXDEV");
				const src = await step("backup reader", () => fs.open("/a", reader));
				await read(src, old); await close(src);
				const b = await create("a~", "@/=a~"); await write(b, 0, old);
				await close(b, { "@/=a~": old });
				await step("unlink original", () => fs.remove("/a", false), [{ a: null }]);
				const f = await create("a"); await write(f, 0, fresh); await close(f, { a: fresh }, "a");
			} else {
				const f = await open("a", program === "truncate", program === "append");
				let result = fresh, path = "a";
				if (program === "append") { await write(f, old.length, "!"); result = old + "!"; }
				else if (program === "shrink and grow") {
					await step("shrink", () => f.setattr!({ size: 2 }));
					await step("grow", () => f.setattr!({ size: 9 })); result = "ab" + "\0".repeat(7);
				} else if (program === "unlink") {
					await step("unlink open", () => fs.remove("/a", false), [{ a: null }]);
					const replacement = await create("a"); await write(replacement, 0, fresh);
					await close(replacement, { a: fresh }, "a"); await read(f, old);
					await write(f, 0, "!"); await close(f); return d.calls;
				} else if (program === "truncate") await write(f, 0, fresh);
				else {
					await write(f, 2, "X"); result = "abXdef";
					if (program === "two writers" || program === "alias rename") {
						const g = await open(program === "alias rename" ? "A" : "a");
						await write(g, 4, "Y"); result = "abXdYf";
						if (program === "alias rename") { path = "b"; await rename("A", "b", result, [{ a: result }], "a"); }
						else await close(g, { a: result }, "a");
					} else if (program === "rename open") {
						await rename("a", "b", result, [{ a: result }]); path = "b";
						await write(f, 1, "!"); result = "a!Xdef";
					} else if (program === "reader fsync") {
						const r = await step("open reader", () => fs.open("/a", reader));
						await sync(r, { a: result }, "a"); await close(r);
					}
				}
				await close(f, { [path]: result }, path);
			}
		} catch (e) { if (e !== stop) throw e; }
		if (plan) assert.ok(d.hit, "injection position was never reached");
		if (plan?.event === "kill") {
			d.op = ""; const disk = d.image();
			await fs.connect(null); fs = await mount();
			const names = Object.keys(disk).map(n => n.replace(/^@\/=/, "")).sort();
			assert.deepEqual((await fs.readdir("/")).map(x => x.name).sort(), names);
			for (const n of names) {
				const f = await fs.open("/" + n, reader);
				assert.equal(Buffer.from(await f.read(0, 1024)).toString("latin1"), disk[n] ?? disk["@/=" + n]);
				await f.close!();
			}
			assert.deepEqual(d.image(), disk);
		}
		return d.calls;
	} catch (e) {
		throw new Error(`${context} ${program} ${JSON.stringify(plan)}\nlast calls ${JSON.stringify(d.calls.slice(-12))}\n${e}`, { cause: e });
	} finally {
		d.check = () => {}; d.generation++; d.op = ""; await fs.connect(null);
	}
}

// The browser has no step that compares and replaces at once. So a change by
// the PC between the last look and close() is not seen, and a rename replaces
// what is there at that moment, as on each file system.
const canSee = (c: { api: string; op: string }) => c.api !== "close" && c.op !== "guest rename";

for (const program of programs) test(`every browser call: ${program}`, async () => {
	const trace = await run(program), errors: string[] = [];
	for (let at = 1; at <= trace.length; at++) for (const event of [...faults, "kill"]) {
		try { await run(program, { at, event }); }
		catch (e) { errors.push(String(e)); }
	}
	// A failed getFile after writer.close or move can report failure after replacing the old file.
	assert.equal(errors.length, 0, errors.slice(0, 4).join("\n"));
});

test("seeded editor programs", async () => {
	const traces = await Promise.all(programs.map(p => run(p)));
	const first = Number(process.env.FIRST ?? 1), errors: string[] = [];
	for (let seed = first; seed < first + Number(process.env.SEEDS ?? 200); seed++) {
		let state = seed >>> 0;
		const pick = (n: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor(state / 2 ** 32 * n); };
		for (let i = 0; i < Number(process.env.STEPS ?? 60); i++) {
			const p = pick(programs.length), trace = traces[p]!, event = [...faults, "kill", "slow", "edit", "remove"][pick(9)]!;
			const positions = trace.flatMap((c, j) => !["edit", "remove"].includes(event) || c.target && canSee(c) ? [j + 1] : []);
			const plan = positions.length ? { at: positions[pick(positions.length)]!, event } : undefined;
			try { await run(programs[p]!, plan, !!pick(2), `seed=${seed} step=${i}`); }
			catch (e) { errors.push(String(e)); break; }
		}
	}
	assert.equal(errors.length, 0, errors.slice(0, 3).join("\n"));
});

for (const program of ["truncate", "middle"]) test(`PC edit during ${program}`, async () => {
	const trace = await run(program);
	// At each call of the save up to the last look at the file.
	const calls = trace.flatMap((c, i) => c.target && canSee(c) ? [i + 1] : []), last = trace.findIndex(c => c.api === "close");
	assert.ok(calls.length > 3);
	for (const at of calls.filter(i => i <= last)) await run(program, { at, event: "edit" });
});
test("rename through a second spelling flushes both writers", async () => {
	await run("alias rename", undefined, true);
});
