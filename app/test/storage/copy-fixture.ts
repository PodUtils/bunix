// SPDX-License-Identifier: 0BSD
// A real worker disk with a folder whose file operations the tests can pause.

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BLOCK, dataOf } from "../../../disk/test/history.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import type { Vm } from "../../../mem/src/vm.ts";
import { imageText } from "../../src/machines.ts";
import { digestOf } from "../../src/release.ts";
import type { StorageNote } from "../../src/storage.ts";
import { userDir } from "../../src/user-files.ts";

const sdk = resolve(process.env.WORK ?? resolve(import.meta.dirname, "../../.work"), "sdk/js/core/fs.ts");
registerHooks({ resolve(id, context, next) {
	return id === "unkernel-sdk/core/fs.ts" ? { url: pathToFileURL(sdk).href, shortCircuit: true } : next(id, context);
} });
const { MachineStorage } = await import("../../src/storage-disk.ts");

class Folder {
	files = new Map<string, File>();
	beforeClose = async (_name: string) => {};

	async *entries() {
		for (const name of this.files.keys()) yield [name, await this.getFileHandle(name)];
	}

	async getFileHandle(name: string, { create = false } = {}) {
		if (!this.files.has(name)) {
			if (!create) throw new DOMException(name, "NotFoundError");
			this.files.set(name, new File([], name));
		}
		return {
			kind: "file",
			getFile: async () => this.files.get(name)!,
			createWritable: async () => {
				const parts: Uint8Array<ArrayBuffer>[] = [];
				return {
					write: async (b: Uint8Array) => { parts.push(b.slice()); },
					close: async () => {
						await this.beforeClose(name);
						this.files.set(name, new File(parts, name));
					},
					abort: async () => {},
				};
			},
		};
	}

	async removeEntry(name: string) {
		if (!this.files.delete(name)) throw new DOMException(name, "NotFoundError");
	}
}

export async function machine(base: FileSystemFileHandle | null = null, home = new ModelDir().home()) {
	const folder = new Folder(), dir = folder as unknown as FileSystemDirectoryHandle;
	const parent = { getDirectoryHandle: async () => dir } as unknown as FileSystemDirectoryHandle;
	const notes: StorageNote[] = [];
	const storage = new MachineStorage("0011223344556677", {
		limit: null, diskBytes: 0, base, place: null, folders: [],
		copy: base ? null : { id: "choice", dir: parent, about: {} },
	}, (n) => notes.push(n));
	const size = 256 * BLOCK, data = new Uint8Array(BLOCK).fill(19), digest = await digestOf(data);
	await storage.open(home, { machine: "source", size, identity: imageText(digest), segment: 192 * 1024, create: true }, { batch: 4, ckptBytes: 96 * 1024, waitMs: 0 });
	const device = storage.device(() => {});
	storage.started({
		images: [{ size: data.length, store: { id: { sha256: digest } }, read: (at: number, [out]: Uint8Array[]) => { out!.set(data.subarray(at, at + out!.length)); } }],
		session: (fn: () => Promise<void>) => fn(),
	} as unknown as Vm, false);
	const expected = new Uint8Array(size);
	const write = async (op: number, first: number, count: number) => {
		const b = dataOf(op, first, count);
		await device.write(first * BLOCK, [b]);
		await device.flush();
		expected.set(b, first * BLOCK);
	};
	const copy = async () => {
		notes.length = 0;
		await storage.call("storage-copy-now", undefined);
		const last = notes.at(-1);
		assert.ok(last?.what === "copy" && last.state === "done");
		return last.saved;
	};
	return { folder, dir: userDir(dir), parent, storage, notes, device, expected, write, copy };
}
