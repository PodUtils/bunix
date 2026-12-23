// SPDX-License-Identifier: 0BSD
// A real OPFS disk and a native copy directory for the worker restart test.

import { openDisk, switchDisk } from "../../../disk/src/home.ts";
import { stageCopy } from "../../../disk/src/folder-copy.ts";
import { diskHome } from "../../../disk/src/place.ts";
import type { CachedImage } from "../../../mem/src/image.ts";
import { imageText } from "../../src/machines.ts";
import { digestOf } from "../../src/release.ts";
import { FolderWriter } from "../../src/share/folder-writer.ts";
import { userDir } from "../../src/user-files.ts";

interface Job {
	dir: FileSystemDirectoryHandle;
	value: number;
	action: "write" | "interrupt" | "restore";
}
const scope = globalThis as unknown as {
	onmessage: (e: MessageEvent<Job>) => void;
	postMessage(value: unknown): void;
};

async function run({ dir, value, action }: Job): Promise<number> {
	const block = new Uint8Array(4096), ref = { machine: action === "restore" ? `check-${value}` : "writer" };
	const home = await diskHome(ref, { create: true, flushWorker: false });
	if (action === "restore") {
		const staged = await stageCopy(home, ref, userDir(dir));
		await switchDisk(home, ref, staged.dir);
		const { disk } = await openDisk(home, { ...ref, size: 0, waitMs: 5000 });
		try {
			await disk.read(0, [block]);
			if (!block.every((v) => v === value) || staged.older) throw new Error(`expected newest block ${value}, got ${block[0]}, fallback ${staged.older}`);
			return staged.index.seq;
		} finally {
			disk.close();
		}
	}
	const system = Uint8Array.of(31), digest = await digestOf(system);
	const { disk } = await openDisk(home, { ...ref, create: true, size: 1 << 20, identity: imageText(digest), segment: 192 << 10, waitMs: 5000 });
	try {
		block.fill(value);
		await disk.write(0, [block]);
		await disk.flush();
		if (action === "interrupt") {
			const create = FileSystemFileHandle.prototype.createWritable;
			FileSystemFileHandle.prototype.createWritable = async function (o) {
				const out = await create.call(this, o);
				if (this.name === "index-a.json" || this.name === "index-b.json") {
					const close = out.close.bind(out);
					out.close = async () => {
						const pending = close();
						scope.postMessage({ t: "submitted" });
						await pending;
						// The page terminates this worker before publication can be acknowledged.
						await new Promise<void>(() => {});
					};
				}
				return out;
			};
		}
		const image = {
			size: system.length, store: { id: { sha256: digest } },
			read: (_at: number, [out]: Uint8Array[]) => { out!.set(system); },
		} as unknown as CachedImage;
		const writer = new FolderWriter({ id: "same-choice", dir, about: { value } }, null);
		await writer.update(dir, disk, image, new AbortController().signal, async () => {});
		return value;
	} finally {
		await disk.stop();
	}
}

scope.onmessage = ({ data }) => {
	void run(data).then((value) => scope.postMessage({ t: "done", value }), (e) => scope.postMessage({ t: "error", message: String(e?.stack ?? e) }));
};
