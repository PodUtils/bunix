// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { setTimeout as realTimeout } from "node:timers";
import { CACHE, Content } from "../../src/content.ts";
import type { Named } from "../../src/release.ts";

const seed = Number(process.env.BUNIX_SEED ?? randomBytes(4).readUInt32LE()) >>> 0;
const hosts = ["mirror.example", "site.example", "spare.example"];
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const faults = ["wrong", "short", "404", "500", "html", "silent", "body error"] as const;
type Answer = typeof faults[number] | "right" | "stalled body";
type Operation = "keep" | "bytes" | "release" | "wasm";
type Layout = "single" | "named" | "pieces";
type Entry = [string, Buffer];
type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

function rng(initial: number) {
	let s = initial;
	return (limit: number) => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return Math.floor((s / 2 ** 32) * limit);
	};
}

// A deadline is a harness failure even in cases where Content should reject.
async function finish<T>(p: Promise<T>): Promise<Outcome<T>> {
	let timer: ReturnType<typeof realTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = realTimeout(() => reject(new Error("Content did not settle")), 1500);
	});
	try {
		return await Promise.race([deadline, p.then(
			(value): Outcome<T> => ({ ok: true, value }),
			(error): Outcome<T> => ({ ok: false, error }),
		)]);
	} finally { clearTimeout(timer); }
}

function fixture(op: Operation, layout: Layout, draw: ReturnType<typeof rng>) {
	const random = (n: number) => Buffer.from(Uint8Array.from({ length: n }, () => draw(256)));
	let entries: Entry[];
	let marker = 0;
	if (op === "wasm") {
		// A valid module with a custom section named "id" and a one-byte payload.
		marker = draw(256);
		entries = [["kernel.wasm", Buffer.from([0,97,115,109,1,0,0,0,0,4,2,105,100,marker])]];
	} else if (op === "release") {
		const d = sha("component");
		const system = {
			title: "Test", family: "linux", guest: { cpu: "test", page: 4096 }, kernel: d, runtime: d, image: d,
			variant: { width: 32, smp: false }, golden: null, packs: [], protocol: 1, restoreAbi: "r", packAbi: "p",
			disks: ["base", "changes"], abilities: [], agent: { path: "/agent", version: 1, limits: {} }, cmdline: "",
			cpus: 1, memoryMiB: 512, diskGiB: 1, firstBytes: 9,
		};
		const r = { format: 1, title: `test-${draw(65536)}`, system: "linux", systems: { linux: system },
			parts: { [d]: { role: "runtime", need: "prompt", bytes: 9, files: ["component"] } } };
		entries = [["release.json", Buffer.from(JSON.stringify(r), "utf8")]];
	} else if (layout === "named") {
		entries = ["worker.js", "cpu.js", "codec.wasm"].map(f => [f, random(2 + draw(90))]);
	} else if (layout === "pieces") {
		entries = [["1k-0000", random(1024)], ["1k-0001", random(1 + draw(1024))]];
	} else entries = [["one.bin", random(1 + draw(100))]];
	const digest = layout === "named" ? sha(entries.map(([f, b]) => `${sha(b)}  ${f}\n`).sort().join(""))
		: sha(Buffer.concat(entries.map(([, b]) => b)));
	const p: Named = { digest, files: entries.map(([f]) => f), bytes: entries.reduce((n, [, b]) => n + b.length, 0),
		role: op === "wasm" ? "kernel" : "runtime", need: "prompt", ...(layout === "pieces" ? { piece: 1024 } : {}) };
	return { entries, p, marker };
}

function response(answer: Answer, bytes: Buffer, name: string, signal: AbortSignal): Promise<Response> | Response {
	const type = name.endsWith(".wasm") ? "application/wasm" : "application/octet-stream";
	const headers = { "content-type": type };
	if (answer === "silent") return new Promise((_, reject) => {
		if (signal.aborted) reject(signal.reason);
		else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
	});
	if (answer === "stalled body" || answer === "body error") {
		return new Response(new ReadableStream<Uint8Array>({
			start(c) {
				c.enqueue(Uint8Array.of(bytes[0]!));
				if (answer === "body error") queueMicrotask(() => c.error(new Error("read error")));
				else signal.addEventListener("abort", () => c.error(signal.reason), { once: true });
			},
		}), { headers });
	}
	if (answer === "404" || answer === "500") return new Response(null, { status: Number(answer) });
	if (answer === "html") return new Response("<html>missing</html>", { headers: { "content-type": "text/html" } });
	const b = Uint8Array.from(answer === "short" ? bytes.subarray(0, -1) : bytes);
	if (answer === "wrong") b[b.length - 1]! ^= 1;
	return new Response(b, { headers });
}

async function exercise(op: Operation, layout: Layout, trial: number, draw: ReturnType<typeof rng>, stalled = false) {
	const { entries, p, marker } = fixture(op, layout, draw);
	const winner = draw(hosts.length);
	const matrix: Answer[][] = hosts.map(() => entries.map(() => faults[draw(faults.length)]!));
	const good = trial % 3 !== 0 || stalled;
	if (good) matrix[winner]!.fill("right");
	// Exercise each fault ahead of a complete copy, independent of the seed.
	if (trial < faults.length || stalled) {
		matrix[0]!.fill(stalled ? "stalled body" : faults[trial]!);
		if (good) matrix[1]!.fill("right");
	}
	const label = JSON.stringify({ op, layout, trial, seed, matrix });
	const writes: [string, Buffer][] = [], cache = new Map<string, Response>();
	const urls = entries.map(([f]) => `https://site.example/app/c/${p.digest}/${f}`);
	const mistakes: string[] = [];
	const caches = {
		async open(name: string) {
			if (name !== CACHE) mistakes.push(`cache ${name}`);
			return {
				async match(key: string) { return cache.get(key)?.clone(); },
				async put(key: string, r: Response) {
					const b = Buffer.from(await r.clone().arrayBuffer());
					writes.push([key, b]);
					cache.set(key, r);
				},
			};
		},
	};
	let offline = false;
	const content = new Content({
		page: new URL("https://site.example/app/"), mirrors: ["https://mirror.example/app/"], spare: ["https://spare.example/app/"],
		caches: caches as unknown as Pick<CacheStorage, "open">,
		fetch: async (url, init) => {
			const u = new URL(String(url)), row = hosts.indexOf(u.host);
			const col = urls.indexOf(`https://site.example${u.pathname}`);
			if (row < 0 || col < 0 || !init?.signal) {
				mistakes.push(String(url));
				throw new Error("unexpected fetch");
			}
			const [name, bytes] = entries[col]!;
			return response(offline ? "404" : matrix[row]![col]!, bytes, name, init.signal);
		},
	});
	const which = draw(entries.length);
	async function call() {
		switch (op) {
			case "release": return content.release(p.digest);
			case "wasm": return content.wasm(p);
			case "bytes": return content.bytes(p, entries[which]![0]);
			case "keep": return content.keep(p);
		}
	}
	const result = await finish(call());
	assert.deepEqual(mistakes, [], label);
	// Check *every* put, including writes later overwritten or made before rejection.
	for (const [key, bytes] of writes) {
		const i = urls.indexOf(key);
		assert.ok(i >= 0, `${label} unexpected cache key ${key}`);
		assert.deepEqual(bytes, entries[i]![1], label);
	}
	assert.equal(result.ok, good, `${label} ${result.ok ? "" : result.error}`);
	if (!result.ok) {
		assert.equal(writes.length, 0, label);
		return;
	}
	if (op === "wasm") {
		const sections = WebAssembly.Module.customSections(result.value as WebAssembly.Module, "id");
		assert.deepEqual(sections.map(b => [...new Uint8Array(b)]), [[marker]], label);
		return;
	}
	if (op === "release") assert.deepEqual(result.value, JSON.parse(entries[0]![1].toString("utf8")), label);
	if (op === "bytes") assert.deepEqual(Buffer.from(result.value as ArrayBuffer), entries[which]![1], label);
	assert.deepEqual([...cache.keys()].sort(), [...urls].sort(), label);
	offline = true;
	if (op === "release") {
		const hit = await finish(content.release(p.digest));
		assert.deepEqual(hit, result, label);
	} else {
		for (const [name, bytes] of entries) {
			const hit = await finish(content.bytes(p, name));
			assert.ok(hit.ok, label);
			assert.deepEqual(Buffer.from(hit.value), bytes, label);
		}
	}
}

const cases: [Operation, Layout][] = [
	["keep", "single"], ["bytes", "single"], ["keep", "named"], ["bytes", "named"],
	["keep", "pieces"], ["bytes", "pieces"], ["release", "single"], ["wasm", "single"],
];
for (const [i, [op, layout]] of cases.entries()) {
	for (const stalled of [false, true]) {
		test(`${op} / ${layout} / ${stalled ? "body stalls" : "mirror matrix"} / BUNIX_SEED=${seed}`, async t => {
			// Compress application deadlines. The independent watchdog uses node:timers.
			t.mock.method(globalThis, "setTimeout", (fn: (...args: any[]) => void, ms?: number, ...args: any[]) =>
				realTimeout(fn, Math.min(ms ?? 0, 25), ...args));
			const draw = rng(seed ^ Math.imul(i + 1, 2654435761));
			for (let trial = 0; trial < (stalled ? 1 : 24); trial++) await exercise(op, layout, trial, draw, stalled);
		});
	}
}
