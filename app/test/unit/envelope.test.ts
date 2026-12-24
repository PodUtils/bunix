// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SegDisk } from "../../../disk/src/disk.ts";
import { importDisk } from "../../../disk/src/image.ts";
import { nodeFiles } from "../../../disk/src/node-files.ts";
import { PackFile, partOfFile } from "../../../disk/src/pack-file.ts";
import type { CachedImage } from "../../../mem/src/image.ts";
import { ALIGN, readEnvelope, saveTo, sectionOf, writeEnvelope, type About } from "../../src/envelope.ts";
import { describe } from "../../src/image-hash.ts";
import { imageText } from "../../src/machines.ts";
import { saveFile } from "../../src/store.ts";
import { forge, places } from "../forge.ts";

const root = mkdtempSync(join(tmpdir(), "envelope-"));
const place = (name: string) => (mkdirSync(join(root, name)), nodeFiles(join(root, name)));
const picture = randomBytes(3_000_000), I = createHash("sha256").update(picture).digest("hex"), R = "2".repeat(64), M = "a".repeat(32);
const about: About = { saved: 5, machine: { id: M, created: 3, memoryMiB: 768 }, system: "debian", image: I, release: R };
let disk: SegDisk;
before(async () => {
	disk = await SegDisk.open(place("a"), { create: true });
	await disk.format({ size: 1 << 26, segment: 1 << 20, identity: imageText(I) });
	for (let i = 0; i < 20; i++) await disk.write(i * 131072, [randomBytes(4096)]);
	await disk.flush();
});
after(async () => {
	await disk.stop();
	rmSync(root, { recursive: true });
});

const image = (complete: boolean) => ({ size: picture.length, store: { complete }, async read(at: number, [v]: [Uint8Array]) { v.set(picture.subarray(at, at + v.length)); } }) as unknown as CachedImage;
async function save(whole: boolean, complete = true): Promise<Uint8Array<ArrayBuffer>> {
	const parts: Uint8Array[] = [];
	await writeEnvelope({ write: async (b) => void parts.push(b.slice()) }, about, disk, whole ? [image(complete)] : []);
	return new Uint8Array(Buffer.concat(parts));
}
const look = (b: Uint8Array<ArrayBuffer>) => readEnvelope(new Blob([b]));
const code = (want: string) => ({ code: want });

test("a file opens again with its disk, its index and its image, each at a place of its own", async () => {
	for (const whole of [false, true]) {
		const file = new Blob([await save(whole)]), h = await readEnvelope(file), { disk: d, index, image: im } = h.sections;
		assert.deepEqual(h.about, about);
		for (const s of [d, index!, ...(whole ? [im!] : [])]) assert.equal(s.at % ALIGN, 0);
		assert.equal(!!im, whole);
		if (whole) assert.deepEqual(Buffer.from(await sectionOf(file, im!).arrayBuffer()), picture);
		const copy = await SegDisk.open(place(whole ? "c" : "b"), { create: true });
		await importDisk(copy, sectionOf(file, d).stream(), {});
		for (let i = 0; i < 20; i++) {
			const a = new Uint8Array(4096), b = new Uint8Array(4096);
			await disk.read(i * 131072, [a]);
			await copy.read(i * 131072, [b]);
			assert.deepEqual(a, b);
		}
		assert.notEqual(copy.super.id, disk.super.id, "a copy is a disk of its own");
		await copy.stop();
		// The same file, read in place.
		const inPlace = await PackFile.open(partOfFile(file, d.at, d.bytes), partOfFile(file, index!.at, index!.bytes));
		assert.equal(inPlace.head.identity, imageText(I));
	}
});

test("the whole system is saved only when it is here", async () => {
	await assert.rejects(save(true, false), code("content-offline"));
});

test("a file that is cut, longer, changed, or something else is refused", async () => {
	const f = await save(false);
	for (const n of [0, 5, 8, 4096, 4200, f.length >> 1, f.length - 64, f.length - 1]) await assert.rejects(look(f.slice(0, n)), code("content-damaged"), `${n} bytes`);
	await assert.rejects(look(new Uint8Array(Buffer.concat([f, new Uint8Array(1)]))), code("content-damaged"));
	// The disk of another save of the same length, in the place of the right one.
	const other = f.slice(), { disk: d } = (await look(f)).sections;
	other[d.at + 100]! ^= 1;
	await assert.rejects(look(other), code("content-damaged"));
	await assert.rejects(look(new TextEncoder().encode("<!doctype html> some page of text")), code("content-damaged"));
	for (const from of [2, 30, 45, 60, 100, 200]) {
		const c = f.slice();
		c[f.length - from]! ^= 1;
		await assert.rejects(look(c), code("content-damaged"), `${from} before the end`);
	}
});

const body = [randomBytes(5000)], disks = [{ kind: "disk", ...places(body)[0]! }], good = { about, sections: disks };

test("a newer file and an old one say so", async () => {
	assert.ok(await look(forge({ head: good, body })));
	for (const f of [{ magic: "BUNIX-3\n" }, { magic: "BUNIX-99" }, { version: 2 }, { refuse: 2 }]) {
		await assert.rejects(look(forge({ head: good, body, ...f })), code(f.magic === "BUNIX-99" ? "content-damaged" : "protocol"), JSON.stringify(f));
	}
	await assert.rejects(look(forge({ head: good, body, magic: "BUNIX-1\n" })), code("release-old"));
	const more = [...body, randomBytes(10)], next = { kind: "later", ...places(more)[1]! };
	assert.deepEqual(Object.keys((await look(forge({ head: { about, sections: [...disks, next] }, body: more }))).sections), ["disk"]);
	await assert.rejects(look(forge({ head: { about, sections: [...disks, { ...next, must: true }] }, body: more })), code("protocol"));
});

test("a head that lies about its size, or about the sections, is refused before anything is read", async () => {
	for (const f of [{ headBytes: 0xffffffff }, { headBytes: 5000 }, { headBytes: 0 }, { fileBytes: 0n }, { fileBytes: 2n ** 63n }]) await assert.rejects(look(forge({ head: good, body, ...f })), code("content-damaged"));
	const s = disks[0]!;
	for (const sections of [
		[], {}, null, "disk", [null], [[]], [s, s], [{ ...s, at: 0 }], [{ ...s, at: 4097 }], [{ ...s, at: -4096 }], [{ ...s, at: 1e300 }], [{ ...s, at: "4096" }], [{ ...s, bytes: 0 }], [{ ...s, bytes: -1 }],
		[{ ...s, bytes: 2 ** 53 }], [{ ...s, bytes: 6000 }], [{ ...s, at: 2 ** 40 }], [{ ...s, kind: "image" }], [{ ...s, kind: 7 }], [{ ...s, kind: "__proto__" }], [{ ...s, must: "false" }], [{ ...s, start: undefined }], [{ ...s, start: "0".repeat(64) }], [{ ...s, start: 7 }], [s, { ...s, kind: "image" }], Array(65).fill(s),
	]) await assert.rejects(look(forge({ head: { about, sections }, body })), code("content-damaged"), JSON.stringify(sections)?.slice(0, 100));
	for (const head of [null, [], 7, new TextEncoder().encode("{"), new Uint8Array([...new TextEncoder().encode(JSON.stringify(good).slice(0, -1)), 0x2c, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]), new TextEncoder().encode("[".repeat(500_000)), new Uint8Array(100)]) await assert.rejects(look(forge({ head, body })), code("content-damaged"));
});

test("a file larger than a whole number can say is refused before it is read", async () => {
	const f = forge({ head: good, body }), blob = new Blob([f]);
	const huge = { size: 2 ** 53, slice: (a: number, b: number) => { assert.ok(b <= ALIGN, "a read after the first bytes"); return blob.slice(a, b); } } as unknown as Blob;
	await assert.rejects(readEnvelope(huge), code("content-damaged"));
	// Places after 4 GB are places as others: the file is mostly a hole.
	const at = 5 * 2 ** 30, disk = randomBytes(5000), image = randomBytes(4096), [d, i] = places([disk, image]) as [ReturnType<typeof places>[0], ReturnType<typeof places>[0]];
	const head = { about, sections: [{ kind: "disk", ...d }, { kind: "image", ...i, at }] }, near = forge({ head, body: [disk, image] }), shift = at - i.at, size = near.length + shift;
	const far = forge({ head, body: [disk, image], fileBytes: BigInt(size) }), holes = { size, slice: (a: number, b: number) => new Blob([a < i.at ? far.slice(a, b) : far.slice(a - shift, b - shift)]) } as unknown as Blob;
	assert.equal((await readEnvelope(holes)).sections.image!.at, at);
});

test("each field of the machine has its form, and nothing else comes out of the head", async () => {
	const m = about.machine, script = "<script>alert(1)</script>";
	for (const x of [
		null, {}, { ...about, saved: script }, { ...about, saved: -1 }, { ...about, saved: 1.5 }, { ...about, machine: null }, { ...about, machine: { ...m, id: "../../x" } }, { ...about, machine: { ...m, id: [M] } },
		{ ...about, machine: { ...m, created: script } }, { ...about, machine: { ...m, memoryMiB: "1024" } }, { ...about, system: "../x" }, { ...about, system: "__proto__" }, { ...about, system: script }, { ...about, system: ["debian"] },
		{ ...about, image: "x" }, { ...about, image: [I] }, { ...about, image: `${I}/..` }, { ...about, release: "../../../sw.js" }, { ...about, release: null },
	]) await assert.rejects(look(forge({ head: { about: x, sections: disks }, body })), code("content-damaged"), JSON.stringify(x));
	const h = await look(forge({ head: { ...good, release: { systems: {} }, about: { ...about, cmdline: "x", machine: { ...m, mac: "x" } }, sections: [{ ...disks[0]!, url: "x" }] }, body }));
	assert.deepEqual(h, { about, sections: { disk: places(body)[0] } });
	assert.deepEqual((await look(forge({ head: { about: { ...about, machine: { id: M, created: 3 } }, sections: disks }, body }))).about.machine.memoryMiB, null);
});

test("random damage never gives a head that is wrong", async () => {
	const f = forge({ head: good, body });
	for (let i = 0; i < 3000; i++) {
		const c = f.slice();
		// The place of the disk is not compared here: its own hashes find that.
		for (let k = 0; k <= i % 3; k++) c[c.length - 1 - Math.floor(Math.random() * 600)]! ^= 1 + Math.floor(Math.random() * 255);
		await look(c).then((h) => assert.deepEqual(h.about, about), (e) => assert.ok(["content-damaged", "protocol", "release-old"].includes(e.code), String(e)));
	}
});

test("the page computes the same facts of an image as the build", async () => {
	const { createHash } = await import("node:crypto"), sha = (b: Uint8Array) => createHash("sha256").update(b).digest(), list: Buffer[] = [];
	for (let at = 0; at < picture.length; at += 262144) list.push(sha(picture.subarray(at, at + 262144)).subarray(0, 16));
	const d = await describe(new Blob([new Uint8Array(picture)]));
	assert.deepEqual(d, { digest: sha(picture).toString("hex"), bytes: picture.length, chunks: Buffer.concat(list).toString("base64"), tree: sha(Buffer.concat(list)).toString("hex") });
});

function to(change: (b: Uint8Array<ArrayBuffer>) => void | Promise<void>): FileSystemFileHandle {
	let bytes = new Uint8Array(0);
	return { getFile: async () => new Blob([bytes]), createWritable: async () => {
		const parts: Uint8Array[] = [];
		return { write: async (b: Uint8Array) => void parts.push(b.slice()), abort: async () => {}, close: async () => {
			bytes = new Uint8Array(Buffer.concat(parts));
			await change(bytes);
		} };
	} } as unknown as FileSystemFileHandle;
}

test("a whole save rejects a changed image byte beyond the section prefix", async () => {
	const destination = to(async (bytes) => {
		const head = await look(bytes), start = head.sections.image!.at;
		bytes[start + 4096]! ^= 1;
	});
	await assert.rejects(saveTo({ to: destination, about, whole: true }, disk, [image(true)], () => {}), code("content-damaged"));
});

test("a whole save with damaged source bytes keeps the destination uncommitted", async () => {
	const source = image(true), read = source.read.bind(source);
	source.read = async (at, views) => {
		await read(at, views);
		if (at === 0) views[0]![4096]! ^= 1;
	};
	let closed = false;
	const destination = to(() => { closed = true; });
	await assert.rejects(saveTo({ to: destination, about, whole: true }, disk, [source], () => {}), code("content-damaged"));
	assert.equal(closed, false);
});

test("saving in a selected folder makes a fresh file beside an existing backup", async () => {
	const old = to(() => {}), fresh = to(() => {});
	await saveTo({ to: old, about, whole: false }, disk, [], () => {});
	const before = Buffer.from(await (await old.getFile()).arrayBuffer());
	const names = new Set<string>(), writes: FileSystemFileHandle[] = [], saved = new Map([["linux.bunix", old]]);
	const damaged = to(async (bytes) => { bytes[(await look(bytes)).sections.image!.at + 4096]! ^= 1; });
	const native = Object.getOwnPropertyDescriptor(globalThis, "showSaveFilePicker"), folders = Object.getOwnPropertyDescriptor(globalThis, "showDirectoryPicker");
	Object.defineProperty(globalThis, "showSaveFilePicker", { configurable: true, value: async () => assert.fail("an overwrite dialog can commit before the page checks the file") });
	Object.defineProperty(globalThis, "showDirectoryPicker", { configurable: true, value: async () => ({
		async getFileHandle(name: string, o?: { create?: boolean }) {
			names.add(name);
			const existing = saved.get(name);
			if (existing) return existing;
			if (!o?.create) throw new DOMException("absent", "NotFoundError");
			const file = name === "linux-2.bunix" ? fresh : damaged;
			saved.set(name, file);
			return file;
		},
	}) });
	try {
		assert.equal(await saveFile("linux.bunix", async (file) => {
			writes.push(file);
			await saveTo({ to: file, about: { ...about, saved: 6 }, whole: false }, disk, [], () => {});
		}, before.length), "saved");
		assert.deepEqual(writes, [fresh]);
		assert.deepEqual([...names], ["linux.bunix", "linux-2.bunix"]);
		assert.equal((await readEnvelope(await fresh.getFile())).about.saved, 6);
		const second = Buffer.from(await (await fresh.getFile()).arrayBuffer());
		await assert.rejects(saveFile("linux.bunix", (file) => saveTo({ to: file, about: { ...about, saved: 7 }, whole: true }, disk, [image(true)], () => {}), picture.length), code("content-damaged"));
		assert.ok((await damaged.getFile()).size > 0, "the injected byte changed after the new file was committed");
		assert.ok(before.equals(Buffer.from(await (await old.getFile()).arrayBuffer())));
		assert.ok(second.equals(Buffer.from(await (await fresh.getFile()).arrayBuffer())));
		assert.equal((await readEnvelope(await old.getFile())).about.saved, 5);
	} finally {
		if (native) Object.defineProperty(globalThis, "showSaveFilePicker", native);
		else Reflect.deleteProperty(globalThis, "showSaveFilePicker");
		if (folders) Object.defineProperty(globalThis, "showDirectoryPicker", folders);
		else Reflect.deleteProperty(globalThis, "showDirectoryPicker");
	}
});

test("a failed second save preserves every byte of the preceding backup", async () => {
	let damage = false;
	const destination = to(async (bytes) => {
		if (damage) bytes[(await look(bytes)).sections.image!.at + 4096]! ^= 1;
	});
	const order = { to: destination, about, whole: true };
	await saveTo(order, disk, [image(true)], () => {});
	const before = Buffer.from(await (await destination.getFile()).arrayBuffer());
	damage = true;
	await assert.rejects(saveTo({ ...order, about: { ...about, saved: 6 } }, disk, [image(true)], () => {}));
	const after = await destination.getFile();
	assert.equal((await readEnvelope(after)).about.saved, 5, "the preceding recovery point still opens");
	assert.ok(before.equals(Buffer.from(await after.arrayBuffer())), "all of its bytes survived");
});

test("a whole save rejects a different valid backup of the same length on readback", async () => {
	const original = to(() => {});
	await saveTo({ to: original, about, whole: true }, disk, [image(true)], () => {});
	const file = await original.getFile(), head = await readEnvelope(file);
	assert.equal((await describe(sectionOf(file, head.sections.image!))).digest, about.image);
	const destination = to(async (bytes) => {
		assert.equal(bytes.length, file.size);
		assert.equal((await look(bytes)).about.saved, 6);
		bytes.set(new Uint8Array(await file.arrayBuffer()));
	});
	await assert.rejects(saveTo({ to: destination, about: { ...about, saved: 6 }, whole: true }, disk, [image(true)], () => {}), code("content-damaged"));
});

test("a save is good only when the drive gives the same bytes back", async () => {
	await saveTo({ to: to(() => {}), about, whole: false }, disk, [], () => {});
	await assert.rejects(saveTo({ to: to((b) => { b[ALIGN + 30_000]! ^= 1; }), about, whole: false }, disk, [], () => {}), /damaged/);
});

test("each included layer has its own section and verified start", async () => {
	const layers = ["3".repeat(64), "4".repeat(64)];
	const body = [randomBytes(9000), randomBytes(9000), randomBytes(9000), randomBytes(9000)];
	const kinds = ["disk", "image", "layer", "layer"];
	const sections = places(body).map((s, i) => ({ ...s, kind: kinds[i] }));
	const make = () => forge({ head: { about: { ...about, layers }, sections }, body, refuse: 1 });
	const good = await look(make());
	assert.deepEqual(good.sections.layers?.map((s) => s.start), sections.slice(2).map((s) => s.start));
	for (const s of sections.slice(2)) {
		const changed = make();
		changed[s.at + 32]! ^= 1;
		await assert.rejects(look(changed), code("content-damaged"));
	}
	const second = sections[3]!;
	await assert.rejects(look(make().slice(0, second.at + 5000)), code("content-damaged"));
	await assert.rejects(look(forge({ head: { about: { ...about, layers }, sections }, body })), code("content-damaged"));
});
