// SPDX-License-Identifier: 0BSD
// A folder with atomic file close, native edits, removable media and open handles.

import { setImmediate as nextTurn } from "node:timers/promises";

export const faults = ["NotFoundError", "NoModificationAllowedError", "NotAllowedError", "QuotaExceededError", "InvalidStateError"];
function fail(name: string): never { throw new DOMException(name, name); }
export type Image = Record<string, string>;
export type Call = { op: string; api: string; target?: string };
type EventAt = { at: number; event: string };
export type Plan = EventAt & { after?: EventAt };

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

export class Disk {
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
	afterHit = false;
	check = () => {};
	edit = (_remove: boolean) => {};
	constructor(fold: boolean) {
		this.fold = fold;
		this.put("a", "abcdef"); this.put("guard", "leave me alone");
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
			const at = this.calls.length;
			const event = this.plan?.at === at ? this.plan.event : this.plan?.after?.at === at ? this.plan.after.event : undefined;
			if (event) {
				if (this.plan?.at === at) this.hit = true;
				else this.afterHit = true;
				if (faults.includes(event)) fail(event);
				await nextTurn();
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
