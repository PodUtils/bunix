// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { MachineRecord, Machines } from "../../src/machines.ts";
import type { Release } from "../../src/release.ts";
import type { Session } from "../../src/session.ts";
import type { CopyOrder, StorageChoice, StorageNote } from "../../src/storage.ts";
import { handleOf, keepHandle } from "./page-handles.ts";

const source = new URL("../../src/storage-page.ts", import.meta.url).href;
const hooks = registerHooks({ resolve(id, context, next) {
	if (id === "./storage.ts" && context.parentURL === source) return { url: new URL("./page-handles.ts", import.meta.url).href, shortCircuit: true };
	return next(id, context);
} });
const { StoragePage } = await import("../../src/storage-page.ts");
hooks.deregister();

const release = { systems: { debian: { image: "image", abilities: [] } } } as unknown as Release;
const file = (name: string) => ({ kind: "file", name, queryPermission: async () => "granted" }) as unknown as FileSystemFileHandle;
const folder = (name: string) => ({ kind: "directory", name, queryPermission: async () => "granted" }) as unknown as FileSystemDirectoryHandle;

class Visit extends EventTarget {
	record: MachineRecord;
	release = release;
	machine = { ask: async (_op: string, _arg: unknown): Promise<unknown> => undefined };
	beforeSet = async (_change: Partial<MachineRecord>) => {};
	#last = Promise.resolve();

	constructor(id: string, storage: StorageChoice) {
		super();
		this.record = { id, storage, system: "debian", memoryMiB: null, created: 1, release: "release" } as MachineRecord;
	}

	set(change: Partial<MachineRecord>): Promise<void> {
		const p = this.#last.then(async () => {
			await this.beforeSet(change);
			this.record = { ...this.record, ...change };
		});
		this.#last = p.catch(() => {});
		return p;
	}

	note(n: StorageNote): void {
		this.dispatchEvent(new CustomEvent("storage", { detail: n }));
	}
}

const page = () => new StoragePage({} as Machines);
const watch = (p: InstanceType<typeof StoragePage>, v: Visit) => p.watch(v as unknown as Session);

test("a file accepted by an earlier session cannot replace the base handle of the current session", async () => {
	const p = page(), old = new Visit("one", { base: { name: "first.bunix", whole: true } });
	const current = new Visit("two", { base: { name: "second.bunix", whole: false } });
	const second = file("second.bunix");
	await keepHandle("one", "base", file("first.bunix"));
	await keepHandle("two", "base", second);
	watch(p, old);
	await p.order(old.record, release);
	const entered = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>();
	old.machine.ask = async () => { entered.resolve(); await reply.promise; };
	const acceptance = p.setBase(old.record, file("moved-first.bunix"));
	await entered.promise;
	watch(p, current);
	await p.order(current.record, release);
	reply.resolve();
	await acceptance.catch(() => {});
	assert.equal(await handleOf("two", "base"), second);
	assert.deepEqual(current.record.storage?.base, { name: "second.bunix", whole: false });
	assert.equal((await p.order(current.record, release)).base, second);
});

test("a saved mount keeps its name while its native folder is unavailable", async () => {
	const f = { id: "work", name: "Work", readOnly: false };
	const v = new Visit("saved-mount", { folders: [f] }), p = page();
	const handle = {
		name: "Work", kind: "directory", queryPermission: async () => "prompt",
	} as unknown as FileSystemDirectoryHandle;
	await keepHandle(v.record.id, "folder/work", handle);
	watch(p, v);
	const place = { path: "/home/user/PC", uid: 1000, gid: 1000 };
	for (const abilities of [["close-errors"], []]) {
		const system = { ...release.systems.debian!, folders: place, abilities };
		const r = { ...release, systems: { debian: system } } as Release;
		const order = await p.order(v.record, r);
		assert.deepEqual(order.folders, [{ ...f, dir: null }], "the saved kernel still needs the mount");
		assert.deepEqual(order.place, place);
		assert.equal(p.waiting.length, abilities.length, "offer Connect only when the kernel supports it");
	}
});

test("a late completion during a folder switch cannot restore the previous choice", async () => {
	const p = page(), v = new Visit("switch", { copy: { id: "old", folder: "First", saved: 1 } });
	await keepHandle("switch", "copy/old", folder("First"));
	watch(p, v);
	await p.order(v.record, release);
	const writing = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
	v.beforeSet = async (change) => {
		if (change.storage?.copy?.folder === "Second") {
			writing.resolve();
			await finish.promise;
		}
	};
	const second = folder("Second"), change = p.setCopy(second);
	await writing.promise;
	v.note({ t: "storage", what: "copy", to: "old", state: "done", saved: 99 });
	finish.resolve();
	await change;
	await nextTurn();
	assert.equal(v.record.storage?.copy?.folder, "Second");
	assert.equal(v.record.storage?.copy?.saved, null);
	assert.equal((await p.order(v.record, release)).copy?.dir, second);
});

test("a failed folder choice commit leaves the previous handle and saved time together", async () => {
	const p = page(), v = new Visit("cut", { copy: { id: "original", folder: "First", saved: 17 } });
	const first = folder("First");
	await keepHandle("cut", "copy/original", first);
	watch(p, v);
	await p.order(v.record, release);
	v.beforeSet = async () => { throw new Error("record write failed"); };
	await assert.rejects(p.setCopy(folder("Second")), /record write failed/);
	const restarted = page();
	watch(restarted, v);
	assert.equal((await restarted.order(v.record, release)).copy?.dir, first);
	assert.deepEqual(v.record.storage?.copy, { id: "original", folder: "First", saved: 17 });
});

test("a delayed permission grant cannot pair the old handle with the new choice", async () => {
	const entered = Promise.withResolvers<void>(), grant = Promise.withResolvers<PermissionState>();
	const first = {
		name: "First", kind: "directory", queryPermission: async () => "prompt",
		requestPermission: async () => { entered.resolve(); return grant.promise; },
	} as unknown as FileSystemDirectoryHandle;
	const p = page(), v = new Visit("permission", { copy: { id: "old", folder: "First", saved: 23 } });
	await keepHandle(v.record.id, "copy/old", first);
	const sent: CopyOrder[] = [];
	v.machine.ask = async (op, arg) => { if (op === "storage-copy" && arg) sent.push(arg as CopyOrder); };
	watch(p, v);
	assert.equal((await p.order(v.record, release)).copy, null);
	const allowing = p.allow();
	await entered.promise;
	const second = folder("Second");
	await p.setCopy(second);
	grant.resolve("granted");
	await allowing;
	assert.deepEqual(sent.map((o) => [o.id, o.dir]), [[v.record.storage!.copy!.id, second]]);
	assert.equal(p.waiting.length, 0);
	assert.equal(v.record.storage?.copy?.saved, null);
});

test("a failed folder switch leaves Connect available for the current copy", async () => {
	const first = {
		name: "First", kind: "directory", queryPermission: async () => "prompt",
		requestPermission: async () => "granted",
	} as unknown as FileSystemDirectoryHandle;
	const p = page(), v = new Visit("failed-switch", { copy: { id: "old", folder: "First", saved: 23 } });
	await keepHandle(v.record.id, "copy/old", first);
	watch(p, v);
	const order = await p.order(v.record, release), destination = () => order.copy?.dir ?? null;
	assert.equal(destination(), null);
	assert.equal(p.waiting.length, 1);

	v.beforeSet = async () => { throw new Error("record write failed"); };
	await assert.rejects(p.setCopy(folder("Second")), /record write failed/);
	assert.deepEqual(v.record.storage?.copy, { id: "old", folder: "First", saved: 23 });
	assert.equal(p.waiting.length, 1);
	const connected: CopyOrder[] = [];
	v.machine.ask = async (op, arg) => { if (op === "storage-copy") connected.push(arg as CopyOrder); };
	await p.allow();
	assert.deepEqual(connected.map((o) => [o.id, o.dir]), [["old", first]]);
	assert.equal(destination(), first);
});

test("Connect can retry when the worker is busy after permission is granted", async () => {
	let permission: PermissionState = "prompt";
	const first = {
		name: "First", kind: "directory", queryPermission: async () => permission,
		requestPermission: async () => { permission = "granted"; return permission; },
	} as unknown as FileSystemDirectoryHandle;
	const p = page(), v = new Visit("busy-connect", { copy: { id: "old", folder: "First", saved: 23 } });
	await keepHandle(v.record.id, "copy/old", first);
	watch(p, v);
	await p.order(v.record, release);
	const calls: CopyOrder[] = [];
	v.machine.ask = async (op, arg) => {
		assert.equal(op, "storage-copy");
		calls.push(arg as CopyOrder);
		if (calls.length === 1) throw new Error("the machine is saving");
	};
	await p.allow();
	assert.equal(p.waiting.length, 1, "the running worker still needs the folder");
	await p.allow();
	assert.equal(p.waiting.length, 0);
	assert.deepEqual(calls.map((o) => [o.id, o.dir]), [["old", first], ["old", first]]);
});

test("an interrupted first copy with a missing handle cannot report working or saved", async () => {
	const p = page(), v = new Visit("interrupted", { copy: { id: "missing", folder: "Drive", saved: null } });
	watch(p, v);
	assert.equal((await p.order(v.record, release)).copy, null);
	const note = p.notes.get("copy");
	assert.ok(note?.what === "copy" && note.state === "failed" && note.error?.name === "NotFoundError");
	assert.equal(v.record.storage?.copy?.saved, null);
	const { machine } = await import("./copy-fixture.ts"), worker = await machine();
	try {
		await worker.storage.call("storage-copy", null);
		v.machine.ask = (op, arg) => worker.storage.call(op, arg);
		await assert.rejects(p.copyNow(), { code: "disk-away" });
		assert.equal(p.notes.get("copy"), note);
	} finally {
		worker.device.close();
	}
});
