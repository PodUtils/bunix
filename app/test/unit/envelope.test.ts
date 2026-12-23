// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SegDisk } from "../../../disk/src/disk.ts";
import { importDisk } from "../../../disk/src/image.ts";
import { nodeFiles } from "../../../disk/src/node-files.ts";
import type { CachedImage } from "../../../mem/src/image.ts";
import { openEnvelope, saveTo, WHOLE, type SaveOrder } from "../../src/envelope.ts";
import { imageText } from "../../src/machines.ts";
import { MemDir, release } from "./fakes.ts";

const root = mkdtempSync(join(tmpdir(), "envelope-"));
const place = (name: string) => (mkdirSync(join(root, name)), nodeFiles(join(root, name)));
let disk: SegDisk, r: Awaited<ReturnType<typeof release>>;
before(async () => {
	r = await release();
	disk = await SegDisk.open(place("a"), { create: true });
	await disk.format({ size: 1 << 26, segment: 1 << 20, identity: imageText(r.release.systems.test!.image) });
	for (let i = 0; i < 20; i++) await disk.write(i * 131072, [randomBytes(4096)]);
	await disk.flush();
});
after(async () => {
	await disk.stop();
	rmSync(root, { recursive: true });
});

const stream = (b: Uint8Array, piece = 1000) => {
	let at = 0;
	return new ReadableStream<Uint8Array>({ pull(c) { if (at >= b.length) return c.close(); c.enqueue(b.slice(at, at += piece)); } });
};
const picture = randomBytes(3_000_000);
const image = (complete: boolean) => ({ size: picture.length, store: { complete }, async read(at: number, [v]: [Uint8Array]) { v.set(picture.subarray(at, at + v.length)); } }) as unknown as CachedImage;

async function save(whole: boolean, complete = true): Promise<Uint8Array> {
	const d = new MemDir(), to = await d.getFileHandle("f", { create: true }) as FileSystemFileHandle, s = r.release.systems.test!;
	const parts: SaveOrder["parts"] = whole ? [{ digest: s.kernel, files: [["unkernel.wasm", new TextEncoder().encode("kernel 1").buffer as ArrayBuffer]] }, { digest: s.runtime, files: [["codec.wasm", new TextEncoder().encode("runtime 1").buffer as ArrayBuffer]] }] : null;
	await saveTo({ to, parts, head: { saved: 5, machine: { id: "a".repeat(32), created: 1, memoryMiB: 768 }, system: "test", release: r.release } }, disk, image(complete), () => {});
	return d.files.get("f")!;
}

test("a file says what is in it and what it needs, and gives the same bytes back", async () => {
	const s = r.release.systems.test!;
	for (const whole of [false, true]) {
		const { head, rest } = await openEnvelope(stream(await save(whole), 70_000));
		assert.equal(head.machine.memoryMiB, 768);
		assert.deepEqual(head.needs, whole ? [] : [s.kernel, s.runtime, s.image]);
		if (whole) {
			assert.deepEqual(head.sections.slice(0, 3), [{ part: s.kernel, files: [["unkernel.wasm", 8]] }, { part: s.runtime, files: [["codec.wasm", 9]] }, { part: s.image, files: [[WHOLE, picture.length]] }]);
			assert.equal(new TextDecoder().decode(await rest.bytes(17)), "kernel 1runtime 1");
			assert.ok(Buffer.from(await rest.bytes(picture.length)).equals(picture));
		}
		const copy = await SegDisk.open(place(`copy-${whole}`), { create: true });
		await importDisk(copy, rest.section(), { machine: "b".repeat(32) });
		const a = new Uint8Array(4096), b = new Uint8Array(4096);
		for (let i = 0; i < 20; i++) {
			await disk.read(i * 131072, [a]);
			await copy.read(i * 131072, [b]);
			assert.deepEqual(a, b);
		}
		assert.notEqual(copy.super.id, disk.super.id, "a copy is a disk of its own");
		await copy.stop();
	}
});

test("a file that is no saved Linux, a cut one and a newer one have their codes", async () => {
	const f = await save(false);
	for (const n of [0, 5, 43, 200]) await assert.rejects(openEnvelope(stream(f.slice(0, n))), { code: "content-damaged" });
	await assert.rejects(openEnvelope(stream(new TextEncoder().encode("<!doctype html> some page of text"))), { code: "content-damaged" });
	const newer = f.slice();
	newer[6] = 50;
	await assert.rejects(openEnvelope(stream(newer)), { code: "protocol" });
	const head = f.slice();
	head[60]! ^= 1;
	await assert.rejects(openEnvelope(stream(head)), { code: "content-damaged" });
});

test("the whole system is saved only when it is here", async () => {
	await assert.rejects(save(true, false), { code: "content-offline" });
});
