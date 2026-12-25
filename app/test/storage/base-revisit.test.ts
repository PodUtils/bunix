// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { BLOCK, CLUSTER } from "../../../disk/src/format.ts";
import type { Source } from "../../../disk/src/moment.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { writeEnvelope, type About } from "../../src/envelope.ts";
import { imageText } from "../../src/machines.ts";

const sdk = resolve(process.env.WORK ?? resolve(import.meta.dirname, "../../.work"), "sdk/js/core/fs.ts");
registerHooks({ resolve(id, context, next) {
	return id === "unkernel-sdk/core/fs.ts" ? { url: pathToFileURL(sdk).href, shortCircuit: true } : next(id, context);
} });
const { MachineStorage } = await import("../../src/storage-disk.ts");

class CountedFile extends File {
	readBytes = 0;
	override slice(start?: number, end?: number, type?: string): Blob {
		const part = super.slice(start, end, type);
		this.readBytes += part.size;
		return part;
	}
}

test("a fresh worker reopens an accepted base without rereading the entire disk", async () => {
	const about: About = {
		saved: 1, machine: { id: "a".repeat(32), created: 1, memoryMiB: null },
		system: "debian", image: "b".repeat(64), release: "c".repeat(64),
	};
	const count = 128, size = count * CLUSTER;
	const source: Source = { async moment() {
		return {
			point: { id: about.machine.id, gen: 1 }, identity: imageText(about.image),
			size, blocks: size / BLOCK, end() {},
			async *clusters() {
				for (let c = 0; c < count; c++) {
					const data = crypto.getRandomValues(new Uint8Array(CLUSTER));
					data[0] = c;
					yield { c, mask: 0xffff, data };
				}
			},
		};
	} };
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	await writeEnvelope({ write: async (b) => { chunks.push(b.slice()); } }, about, source, null);
	const file = new CountedFile(chunks, "linux.bunix");
	const handle: FileSystemFileHandle = {
		kind: "file", name: file.name, getFile: async () => file,
		isSameEntry: async (other) => other === handle,
		createWritable: async () => { throw new Error("startup requested a writer for the base"); },
	};
	const home = new ModelDir().home();
	const open = (create: boolean) => {
		const storage = new MachineStorage("revisit", { limit: null, diskBytes: 0, base: handle, copy: null, place: null, folders: [] }, () => {});
		return storage.open(home, { machine: "revisit", create, size, segment: 192 << 10 }, { waitMs: 0 });
	};
	const first = await open(true);
	await first.stop();
	const initial = file.readBytes;
	assert.ok(initial >= size, "the first admission must establish the content identity");
	file.readBytes = 0;
	const next = await open(false);
	try {
		const startup = file.readBytes;
		assert.ok(startup < size / 4, `startup requested ${startup} native bytes after initial admission requested ${initial}`);
		const out = new Uint8Array(BLOCK);
		await next.read((count - 1) * CLUSTER, [out]);
		assert.equal(out[0], count - 1);
		console.log(`Base size ${size}, initial native reads ${initial}, revisit native reads ${startup}`);
	} finally {
		next.close();
	}
});
