// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { readEnvelope } from "../../src/envelope.ts";
import { forge, places } from "../forge.ts";

const seed = Number(process.env.BUNIX_SEED ?? randomBytes(4).readUInt32LE()) >>> 0;
function generator(initial: number) {
	let state = initial;
	return (limit: number) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return Math.floor((state / 2 ** 32) * limit);
	};
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
class Invalid extends Error {}
function requireFormat(condition: unknown): asserts condition {
	if (!condition) throw new Invalid();
}

// Decide integrality and range on the decimal spelling, before binary64 rounding.
function exactInteger(token: string): boolean {
	const [, whole, fraction = "", exponent = "0"] =
		/^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token)!;
	const digits = (whole + fraction).replace(/^0+/, "");
	if (!digits) return true;
	const significant = digits.replace(/0+$/, "");
	const power = BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - significant.length);
	if (power < 0n || BigInt(significant.length) + power > 16n) return false;
	return BigInt(significant) * 10n ** power < 2n ** 53n;
}

function checkedJSON(bytes: Uint8Array) {
	let text: string, value;
	try {
		text = decoder.decode(bytes);
		value = JSON.parse(text);
	} catch {
		throw new Invalid();
	}
	// JSON.parse establishes the grammar. Scan original tokens for information
	// that conversion to a JS object loses. A string followed by ':' is a key.
	const token = /"(?:\\[\s\S]|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}]/g;
	const objects: Set<string>[] = [];
	for (const match of text.matchAll(token)) {
		const s = match[0];
		if (s === "{") objects.push(new Set());
		else if (s === "}") objects.pop();
		else if (s.startsWith('"')) {
			let i = match.index + s.length;
			while (" \r\n\t".includes(text[i] ?? "\0")) i++;
			if (text[i] === ":") {
				const names = objects.at(-1)!, name = JSON.parse(s) as string;
				requireFormat(!names.has(name));
				names.add(name);
			}
		} else requireFormat(exactInteger(s));
	}
	return value;
}

const object = (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
const hex = (v: unknown, n: number) => typeof v === "string" && v.length === n && !/[^a-f0-9]/.test(v);
const known = ["image", "disk", "index"];

// This reader uses absolute byte offsets and Node's digest implementation.
// It returns only the information that this version of the page may consume.
function model(input: Uint8Array) {
	const b = Buffer.from(input), tail = b.length - 64;
	requireFormat(tail >= 4096 && b.subarray(0, 8).equals(Buffer.from("BUNIX-2\n")));
	requireFormat(b.subarray(8, 4096).every(x => x === 0));
	requireFormat(b.subarray(tail, tail + 8).equals(Buffer.from("BUNIXEND")));
	requireFormat(b.readBigUInt64LE(tail + 24) === BigInt(b.length));
	requireFormat(b.readUInt32LE(tail + 8) === 1 && b.readUInt32LE(tail + 12) === 0);
	const size = b.readUInt32LE(tail + 20), end = tail - size;
	requireFormat(size <= 1048576 && end >= 4096);
	const json = b.subarray(end, tail);
	requireFormat(sha(Buffer.concat([b.subarray(tail, tail + 32), json])) === b.subarray(tail + 32).toString("hex"));
	const h = checkedJSON(json);
	requireFormat(object(h) && object(h.about) && object(h.about.machine));
	const { saved, system, image, release } = h.about;
	const { id, created, memoryMiB = null } = h.about.machine;
	requireFormat(count(saved) && count(created) && (memoryMiB === null || count(memoryMiB)));
	requireFormat(hex(id, 32) && hex(image, 64) && hex(release, 64));
	requireFormat(typeof system === "string" && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(system));

	requireFormat(Array.isArray(h.sections) && h.sections.length <= 64);
	const sections: Record<string, { at: number; bytes: number; start: string }> = {};
	let previousEnd = 4096;
	for (const s of h.sections) {
		requireFormat(object(s));
		const { kind, at, bytes, start, must } = s;
		requireFormat(typeof kind === "string" && (must === undefined || typeof must === "boolean"));
		requireFormat(count(at) && at % 4096 === 0 && count(bytes) && bytes > 0);
		requireFormat(at >= previousEnd && BigInt(at) + BigInt(bytes) <= BigInt(end));
		previousEnd = at + bytes;
		if (!known.includes(kind)) {
			requireFormat(must !== true);
			continue;
		}
		requireFormat(!Object.hasOwn(sections, kind) && hex(start, 64));
		requireFormat(sha(b.subarray(at, at + Math.min(bytes, 4096))) === start);
		sections[kind] = { at, bytes, start };
	}
	requireFormat(Object.hasOwn(sections, "disk"));
	return { about: { saved, system, image, release, machine: { id, created, memoryMiB } }, sections };
}

function sample(draw: ReturnType<typeof generator>) {
	const kinds = ["disk"];
	for (const k of ["image", "index", "extra", "constructor"]) if (draw(2)) kinds.push(k);
	for (let i = kinds.length - 1; i > 0; i--) {
		const j = draw(i + 1);
		[kinds[i], kinds[j]] = [kinds[j]!, kinds[i]!];
	}
	const bytes = (n: number) => Uint8Array.from({ length: n }, () => draw(256));
	const number = () => [0, draw(2 ** 32), Number.MAX_SAFE_INTEGER - draw(256)][draw(3)]!;
	const body = kinds.map(() => bytes([1, 4095, 4096, 4097, 1 + draw(9000)][draw(5)]!));
	const sections = places(body).map((s, i) => ({
		...s, kind: kinds[i]!, future: { values: [number(), "x"] },
		...(draw(2) ? { must: known.includes(kinds[i]!) && !!draw(2) } : {}),
	}));
	const machine = {
		id: Buffer.from(bytes(16)).toString("hex"), created: number(), future: true,
		...([{}, { memoryMiB: null }, { memoryMiB: number() }][draw(3)]!),
	};
	const about = {
		machine, saved: number(), system: `linux-${draw(1000)}`, release: sha(bytes(20)),
		image: sha(bytes(20)), extra: "ignored",
	};
	return { body, head: { about, sections, future: [{ value: 3 }] } };
}

const families = [
	"valid", "flip", "cut", "insert", "swap disk", "changed saved", "bad extent", "overlap",
	"required extension", "ignore feature", "refuse feature", "duplicate kind", "duplicate key",
	"duplicate extension key", "huge extension number", "rounded fraction", "bad UTF-8", "prefix zeros",
] as const;

for (const [index, family] of families.entries()) {
	test(`envelope / ${family} / BUNIX_SEED=${seed}`, async () => {
		const draw = generator(seed ^ Math.imul(index + 1, 2654435761));
		for (let trial = 0; trial < 32; trial++) {
			const { head, body } = sample(draw);
			const disk = head.sections.find(s => s.kind === "disk")!;
			let file = forge({ head, body });
			const json = JSON.stringify(head);
			const raw = (s: string) => forge({ body, head: Buffer.from(s, "utf8") });
			let expected: boolean | undefined;
			switch (family) {
				case "valid": expected = true; break;
				case "flip": file[draw(file.length)]! ^= 1 << draw(8); break;
				case "cut": file = file.slice(0, draw(file.length)); expected = false; break;
				case "insert": {
					const at = draw(file.length + 1);
					file = Uint8Array.from([...file.subarray(0, at), draw(256), ...file.subarray(at)]);
					expected = false;
					break;
				}
				case "swap disk": {
					const replacement = Uint8Array.from({ length: disk.bytes }, () => draw(256));
					replacement[0] = body[head.sections.indexOf(disk)]![0]! ^ 255;
					const [s] = places([replacement]);
					const other = forge({ body: [replacement], head: { about: head.about, sections: [{ kind: "disk", ...s }] } });
					file.set(other.subarray(s!.at, s!.at + disk.bytes), disk.at);
					expected = false;
					break;
				}
				case "changed saved":
					file = raw(json.replace(/"saved":\d+/, `"saved":${1 + draw(999)}`));
					expected = true;
					break;
				case "bad extent":
					disk.bytes = Number.MAX_SAFE_INTEGER;
					file = forge({ head, body }); expected = false; break;
				case "overlap":
				case "duplicate kind": {
					const extra = Uint8Array.of(17), appended = [...body, extra];
					const s = places(appended).at(-1)!;
					const last = family === "overlap" ? { ...s, at: disk.at, kind: "extra" } : { ...s, kind: "disk" };
					file = forge({ body: appended, head: { ...head, sections: [...head.sections, last] } });
					expected = false;
					break;
				}
				case "required extension":
					disk.kind = "later"; disk.must = true;
					// Keep a valid disk so that the required extension alone decides the result.
					file = forge({ body: [...body, Uint8Array.of(7)], head: { ...head, sections: [
						...head.sections, { kind: "disk", ...places([...body, Uint8Array.of(7)]).at(-1)! },
					] } });
					expected = false; break;
				case "ignore feature": {
					const tail = file.length - 64;
					new DataView(file.buffer).setUint32(tail + 16, 1 << draw(32), true);
					file.set(createHash("sha256").update(file.subarray(tail, tail + 32))
						.update(file.subarray(tail - Buffer.byteLength(json), tail)).digest(), tail + 32);
					expected = true; break;
				}
				case "refuse feature":
					file = forge({ head, body, refuse: 1 << draw(32) }); expected = false; break;
				case "duplicate key":
					file = raw(json.replace('"saved":', '"sa\\u0076ed":0,"saved":')); expected = false; break;
				case "duplicate extension key":
					file = raw(json.replace('"value":3', '"value":2,"value":3')); expected = false; break;
				case "huge extension number":
					file = raw(json.replace('"value":3', '"value":1e999')); expected = false; break;
				case "rounded fraction":
					file = raw(json.replace(/"saved":\d+/, '"saved":1.00000000000000001')); expected = false; break;
				case "bad UTF-8": {
					const b = Buffer.from(json);
					b[b.indexOf("ignored")] = 0xff;
					file = forge({ body, head: b }); expected = false; break;
				}
				case "prefix zeros":
					file[8 + draw(4088)] = 1; expected = false; break;
			}

			let want, got;
			try { want = model(file); } catch (e) { if (!(e instanceof Invalid)) throw e; }
			try { got = await readEnvelope(new Blob([file])); } catch (e) {
				assert.ok(["content-damaged", "protocol", "release-old"].includes((e as { code: string }).code), String(e));
			}
			const label = `${family}, trial ${trial}, BUNIX_SEED=${seed}`;
			if (expected !== undefined) assert.equal(want !== undefined, expected, `model: ${label}`);
			assert.deepStrictEqual(got, want, label);
		}
	});
}
