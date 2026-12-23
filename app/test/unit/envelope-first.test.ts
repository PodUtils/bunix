// SPDX-License-Identifier: 0BSD
// Files of the first public version: their data is read, and their code is passed over.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { readSaved } from "../../src/envelope-first.ts";
import { sectionOf } from "../../src/envelope.ts";
import { forge, forgeFirst, places } from "../forge.ts";

const about = { saved: 5, machine: { id: "a".repeat(32), created: 3, memoryMiB: null }, system: "debian", image: "1".repeat(64) }, disk = randomBytes(9000), image = randomBytes(70_000), CODE = "globalThis.pwned = 1";
const look = (b: Uint8Array<ArrayBuffer>) => readSaved(new Blob([b])), bytes = async (b: Blob) => Buffer.from(await b.arrayBuffer());

test("the disk and the image of the first public version are found, and nothing else of the file is in the result", async () => {
	for (const whole of [false, true]) {
		const file = new Blob([forgeFirst(about, disk, CODE, whole ? image : undefined)]), h = await readSaved(file);
		assert.deepEqual({ ...h.about, release: "" }, { ...about, release: "" });
		assert.match(h.about.release, /^[0-9a-f]{64}$/);
		assert.deepEqual(await bytes(sectionOf(file, h.sections.disk)), disk);
		assert.equal(!!h.sections.image, whole);
		if (whole) assert.deepEqual(await bytes(sectionOf(file, h.sections.image!)), image);
		assert.deepEqual(Object.keys(h).sort(), ["about", "sections"]);
		assert.ok(!JSON.stringify(h).includes("vm-worker") && !JSON.stringify(h).includes("init="));
	}
});

test("a file of today is read as before", async () => {
	const h = await look(forge({ head: { about: { ...about, release: "2".repeat(64) }, sections: [{ kind: "disk", ...places([disk])[0] }] }, body: [disk] }));
	assert.equal(h.about.release, "2".repeat(64));
	await assert.rejects(look(new Uint8Array(randomBytes(9000))), { code: "content-damaged" });
	await assert.rejects(look(new Uint8Array(3)), { code: "content-damaged" });
});

test("a file of the first version that lies is refused", async () => {
	const good = forgeFirst(about, disk, CODE), long = good.slice();
	new DataView(long.buffer).setUint32(8, 0xffffffff, true);
	const list = (sections: unknown) => forgeFirst(about, disk, CODE, undefined, { sections }), part = "3".repeat(64);
	for (const [what, b] of [
		["a head of 4 GB", long], ["only the head", good.slice(0, 200)], ["no JSON", forgeFirst(about, disk, CODE).fill(0x20, 12, 60)],
		["a path as the image", forgeFirst({ ...about, image: "../../sw.js" }, disk, CODE)], ["a script as the system", forgeFirst({ ...about, system: "<script>" }, disk, CODE)],
		["a system of the prototype", forgeFirst(about, disk, CODE, undefined, { system: "constructor" })], ["a path as the machine", forgeFirst({ ...about, machine: { ...about.machine, id: "../x" } }, disk, CODE)],
		["another format", forgeFirst(about, disk, CODE, undefined, { format: 7 })], ["no release", forgeFirst(about, disk, CODE, undefined, { release: null })],
		["no disk", list([])], ["another disk", list([{ disk: "raw" }])], ["a section that is too long", list([{ part, files: [["x", 1e12]] }, { disk: "pack" }])],
		["a section of negative length", list([{ part, files: [["x", 500], ["y", -400]] }, { disk: "pack" }])], ["a length that is no number", list([{ part, files: [["x", "5"]] }, { disk: "pack" }])],
		["two images", list([{ part: about.image, files: [["x", 5]] }, { part: about.image, files: [["x", 5]] }, { disk: "pack" }])], ["a section without a part", list([{ files: [] }, { disk: "pack" }])],
		["nothing after the sections", list([{ part, files: [["x", CODE.length + disk.length]] }, { disk: "pack" }])],
	] as [string, Uint8Array<ArrayBuffer>][]) await assert.rejects(look(b), { code: "content-damaged" }, what);
});
