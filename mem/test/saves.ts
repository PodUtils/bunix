// SPDX-License-Identifier: 0BSD
// Test saved guest memory through random writes, failures and restarts.
// Run node mem/test/saves.ts [seconds] [first-seed] (defaults: 30 and 1).
// PLANT=1..4 skips flushes, flips a frame bit, mixes frame writes, or saves a head without its frames.
// NAMES=1 makes file names durable before the baseline save. Each plant also does this.
// Exit 0 if all cases pass, including a frame error diagnosed for PLANT=2. Exit 1 on failure or bad arguments.

import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { setImmediate as nextTurn } from "node:timers/promises";
import { ChunkStore, CHUNK } from "../src/chunkstore.ts";
import { Codec, PAGE } from "../src/codec.ts";
import { CodedError } from "../src/codes.ts";
import { SnapFile } from "../src/snapfile.ts";
import { codecWasm, rng } from "./util.ts";
import { Drive, Failure, aborted, closed, flushError, interrupted, noSpace, snapshotName, writeError } from "./saves-disk.ts";
import type { Event } from "./saves-disk.ts";

type Result = { error?: string; page?: number; detected?: boolean };
type Notice = { step: string } | { result: Result };
type Guest = { pages: Uint16Array; free: Uint8Array };
type RecordOfSave = { guest: Guest; done: boolean };
type Mode = "plain" | "abort" | "write" | "short" | "flush" | "full" | "kill" | "power" | "close";
type Second = "none" | "save" | "load" | "trim" | "clear" | "dropOthers";
const pick = (r: () => number, n: number) => Math.floor(r() * n);
const message = (e: unknown) => e instanceof Error ? `${e.name}: ${e.message}` : String(e);

async function runCase(seed: number, plant: number): Promise<Result> {
	const step = (s: string) => parentPort!.postMessage({ step: s } satisfies Notice);
	step("initialize");
	const r = rng(seed), disk = new Drive(rng(seed ^ 0x47d5ab));
	const ids = rng(seed ^ 0x319c21);
	// Random IDs and the points where breathe() yields must repeat for each seed.
	Object.defineProperty(crypto, "getRandomValues", {
		value(b: Uint8Array) {
			for (let i = 0; i < b.length; i++) b[i] = pick(ids, 256);
			return b;
		},
	});
	let clock = 0;
	let onTurn: (() => void) | undefined;
	let scheduled = false;
	let asyncError: Failure | undefined;
	Object.defineProperty(performance, "now", { value() {
		const job = onTurn;
		if (job && !scheduled) {
			scheduled = true;
			queueMicrotask(() => {
				try { if (onTurn === job) job(); }
				catch (e) { asyncError ??= new Failure(message(e)); }
				finally { scheduled = false; }
			});
		}
		return clock += 9;
	} });
	process.on("unhandledRejection", e => { asyncError ??= new Failure(`unhandled rejection: ${message(e)}`); });
	process.env.OUT ??= fileURLToPath(new URL("../dist/", import.meta.url));
	const wasm = codecWasm();
	const count = 300 + pick(r, 701);
	const palette = [Buffer.alloc(PAGE), Buffer.alloc(PAGE, 37)];
	for (let k = 2; k < 192; k++) {
		const b = Buffer.alloc(PAGE);
		if (k % 3 === 0) b.fill(`guest page ${k}\n`, "utf8");
		else if (k % 3 === 1) b.fill(k);
		else for (let i = 0; i < PAGE; i += 4) b.writeUInt32LE(pick(r, 0x100000000), i);
		palette.push(b);
	}
	const makePage = () => r() < 0.2 ? 0 : r() < 0.2 ? 1 : pick(r, palette.length);
	let guest: Guest = { pages: Uint16Array.from({ length: count }, makePage), free: new Uint8Array(Math.ceil(count / 8)) };
	for (let p = 0; p < count; p++) if (r() < 0.12) guest.free[p >> 3]! |= 1 << (p & 7);
	const past = [guest];
	const change = (kind: string) => {
		if (kind === "old") {
			guest = past[pick(r, past.length)]!;
			return;
		}
		const pages = guest.pages.slice(), free = guest.free.slice();
		const n = kind === "all" ? count : kind === "many" ? Math.ceil(count / 2) : 1 + pick(r, 9);
		const first = pick(r, count);
		for (let i = 0; i < n; i++) {
			const p = (first + i) % count;
			pages[p] = makePage();
			const bit = 1 << (p & 7);
			if (r() < 0.15) free[p >> 3]! |= bit;
			else free[p >> 3]! &= ~bit;
		}
		guest = { pages, free };
		past.push(guest);
	};
	const unpack = (g: Guest) => {
		const b = Buffer.allocUnsafe(count * PAGE);
		for (let p = 0; p < count; p++) palette[g.pages[p]!]!.copy(b, p * PAGE);
		return b;
	};
	const firstWrong = (dst: Buffer, g: Guest) => {
		for (let p = 0; p < count; p++) {
			const free = g.free[p >> 3]! & (1 << (p & 7));
			if (!dst.subarray(p * PAGE, (p + 1) * PAGE).equals(palette[free ? 0 : g.pages[p]!]!)) return p;
		}
		return -1;
	};

	let snap!: SnapFile, image!: ChunkStore, own = false;
	const imageRandom = rng(seed ^ 0x372e15);
	const chunkBytes = Array.from({ length: 12 }, (_, c) => Buffer.alloc(CHUNK, 173 + c));
	const open = async () => {
		const codec = new Codec(wasm);
		snap = await SnapFile.open(disk, codec, 0);
		const shared = pick(r, 2) === 0;
		image = await ChunkStore.open(disk, shared ? codec : new Codec(wasm), {
			id: { sha256: "a".repeat(64), size: chunkBytes.length * CHUNK }, waitMs: 0,
		});
		own = false;
	};
	const arrive = () => {
		const c = pick(imageRandom, chunkBytes.length);
		const raw = image.codec.raw;
		if (image.load(c)) {
			if (!chunkBytes[c]!.equals(raw)) throw new Failure(`image chunk ${c} contains wrong bytes`);
		} else {
			raw.set(chunkBytes[c]!);
			image.store(c);
		}
	};
	let serial = 0, floor = 0;
	const history = new Map<number, RecordOfSave>();
	const forget = () => {
		history.clear();
		disk.headCandidates.clear();
		floor = 0;
	};
	let detected = false;
	const check = async (acceptFlippedFrame = false, rejected = 0): Promise<void> => {
		const dst = Buffer.alloc(count * PAGE);
		const end = pick(r, dst.length + 1);
		dst.fill(0xad, 0, end);
		const present = snap.present, tag = snap.meta<number>();
		try {
			await snap.load(dst, end);
		} catch (e) {
			if (!present && tag === null && !floor && (e as Error)?.message === "snapshot: the file has none") return;
			if (acceptFlippedFrame && tag === floor && present &&
				/^snapshot: frame \d+ of [0-9a-f]+ is damaged \(hash\)$/.test((e as Error)?.message)) {
				detected = true;
				return;
			}
			// Recovery may discard a damaged save if it never reported success.
			if (present && tag !== null && !history.get(tag)?.done && /damaged/.test(message(e)) && rejected < 4) {
				rejected++;
				await snap.reject();
				return check(false, rejected);
			}
			throw new Failure(`load of ${tag} (last successful ${floor}): ${message(e)}`);
		}
		const rec = tag === null ? undefined : history.get(tag);
		if (!present || !rec || tag! < floor || (!rec.done && !disk.headCandidates.has(tag!))) {
			const expected = history.get(floor);
			throw new Failure(`unexpected save ${tag}, last successful ${floor}`, expected ? firstWrong(dst, expected.guest) : -1);
		}
		const p = firstWrong(dst, rec.guest);
		if (p >= 0) throw new Failure(`wrong bytes from save ${tag}`, p);
	};
	const save = (g: Guest, quick: boolean, signal?: AbortSignal) => {
		const id = ++serial, rec = { guest: g, done: false };
		history.set(id, rec);
		const gen = disk.generation;
		return snap.save(unpack(g), g.free, id, { quick, signal }).then(() => {
			if (disk.generation === gen) {
				rec.done = true;
				floor = id;
				own = true;
			}
		});
	};

	const batch = async (mode: Mode, second: Second, quick: boolean, point: number) => {
		const ac = new AbortController();
		let left = point, died = false, didClose = false, fired = false;
		const triggerAfter = pick(r, 2) === 0;
		const target = (e: Event) => {
			if (fired || !snapshotName(e.name)) return;
			if (mode === "flush" && e.op !== "flush") return;
			if (mode === "write" && e.op !== "write") return;
			if (left-- > 0) return;
			fired = true;
			switch (mode) {
				case "abort": ac.abort(aborted); break;
				case "write": throw writeError;
				case "flush": disk.later(e.name); throw flushError;
				case "kill": case "power":
					died = true;
					disk.restart(mode === "power");
					throw interrupted;
				case "close":
					didClose = true;
					snap.close();
					throw closed;
			}
		};
		if (mode === "kill" || mode === "power" || mode === "close" || mode === "abort") {
			if (triggerAfter) disk.after = target;
			else disk.before = target;
		} else if (mode === "flush" || mode === "write") disk.before = target;
		disk.short = mode === "short";
		disk.outOfSpace = mode === "full";
		onTurn = () => { if (!died) arrive(); };
		const tasks: Promise<unknown>[] = [];
		try {
			tasks.push(save(guest, quick, ac.signal));
			if (second === "save") {
				change("few");
				tasks.push(save(guest, !quick));
			} else if (second === "load") {
				// Only the queued load knows which save it reached.
				const dst = Buffer.alloc(count * PAGE, 0x73);
				tasks.push(snap.load(dst, dst.length).then(() => {
					const tag = snap.meta<number>(), rec = history.get(tag!);
					if (!rec || tag! < floor || (!rec.done && !disk.headCandidates.has(tag!))) {
						const expected = history.get(floor);
						throw new Failure(`queued load selected ${tag}, last successful ${floor}`, expected ? firstWrong(dst, expected.guest) : -1);
					}
					const p = firstWrong(dst, rec.guest);
					if (p >= 0) throw new Failure(`queued load of ${tag}`, p);
				}));
			} else if (second === "clear") tasks.push(snap.clear().then(forget));
			else if (second === "trim") tasks.push(snap.trim());
			else if (second === "dropOthers") tasks.push(snap.dropOthers().then(() => { if (!own) forget(); }));
			const outcomes = await Promise.allSettled(tasks);
			for (const [i, outcome] of outcomes.entries()) {
				if (outcome.status === "fulfilled") continue;
				const e = outcome.reason;
				// A read after a cut reports the storage failure with the injected cause.
				const cause = e instanceof CodedError && e.code === "disk-failed" ? e.cause : e;
				if ((died && cause === interrupted) || (didClose && (cause === closed || /files of the saves are closed/.test(e?.message))) ||
					(mode === "abort" && ac.signal.aborted && e === aborted) ||
					(mode === "write" && fired && e === writeError) ||
					(mode === "flush" && fired && e === flushError) ||
					(mode === "full" && e === noSpace)) continue;
				if (i === 1 && second === "load" && !floor && !snap.present &&
					e?.message === "snapshot: the file has none") continue;
				throw e;
			}
		} finally {
			onTurn = undefined;
			disk.before = disk.after = undefined;
			disk.short = disk.outOfSpace = false;
		}
		if (didClose) {
			image.close();
			await snap.close();
		}
		if (died || didClose) {
			await open();
			await check();
		}
		if (asyncError) throw asyncError;
	};

	await open();
	await check();
	const total = 10 + pick(r, 31);
	if (plant || process.env.NAMES) disk.syncNames();
	step("save baseline");
	await batch("plain", "none", false, 0);
	let used = 1;
	if (plant) {
		step(`change all pages for plant ${plant}`);
		change("all");
		guest.pages.fill(1);
		guest.free.fill(0);
		const earlierPayload = disk.baselinePayload();
		step(`save with plant ${plant}`);
		disk.startPlant(plant);
		await batch("plain", "none", true, 0);
		disk.finishPlant(plant, earlierPayload);
		step(`recover after plant ${plant}`);
		disk.restart(true, true);
		await open();
		await check(plant === 2);
		if (!detected) throw new Failure(`recovery oracle missed plant ${plant}`);
		step("clear diagnosed corruption");
		await snap.clear();
		forget();
		used += 4;
	}

	const modes: Mode[] = ["plain", "plain", "abort", "write", "short", "flush", "full", "kill", "power", "close"];
	const seconds: Second[] = ["none", "save", "load", "trim", "clear", "dropOthers"];
	for (; used < total - 1; used++) {
		clock += pick(r, 80_001);
		const choice = pick(r, 12);
		if (choice < 3) {
			const kind = ["few", "many", "all", "old"][pick(r, 4)]!;
			step(`change ${kind}`);
			change(kind);
		} else if (choice === 3) {
			step("directory names reach disk");
			disk.syncNames();
		} else if (choice === 4 || choice === 5) {
			step(choice === 4 ? "kill and recover" : "power cut and recover");
			disk.restart(choice === 5);
			await open();
			await check();
		} else {
			const mode = modes[pick(r, modes.length)]!;
			// A clear interrupted by a failure has its own recovery rules.
			const second = mode === "plain" || mode === "short" ? seconds[pick(r, seconds.length)]! :
				(["none", "save", "load"] as const)[pick(r, 3)]!;
			const quick = r() < 0.5, point = pick(r, mode === "flush" ? 2 : 9);
			step(`save ${quick ? "quick" : "verified"} ${mode}@${point} + ${second}`);
			await batch(mode, second, quick, point);
		}
	}
	step("final power cut and load");
	disk.restart(true);
	await open();
	await check();
	await nextTurn();
	if (asyncError) throw asyncError;
	return { detected };
}

function supervise(seed: number, plant: number): Promise<{ result: Result; steps: string[] }> {
	return new Promise(resolve => {
		const worker = new Worker(new URL(import.meta.url), { workerData: { seed, plant } });
		const steps: string[] = [];
		let finished = false;
		let timer: ReturnType<typeof setTimeout>;
		const finish = (result: Result) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			void worker.terminate().then(() => resolve({ result, steps }));
		};
		const arm = (ms = 10_000) => {
			clearTimeout(timer);
			timer = setTimeout(() => finish({ error: `step exceeded ${ms / 1000} seconds` }), ms);
		};
		// On a busy machine the thread itself needs some time.
		arm(60_000);
		worker.on("message", (m: Notice) => {
			if (finished) return;
			if ("step" in m) { steps.push(m.step); arm(); }
			else finish(m.result);
		});
		worker.on("error", e => finish({ error: message(e) }));
		worker.on("exit", n => finish({ error: `worker exited ${n} without a result` }));
	});
}

if (!isMainThread) {
	let result: Result;
	try {
		result = await runCase(workerData.seed, workerData.plant);
	} catch (e) {
		result = { error: message(e), page: e instanceof Failure ? e.page : -1 };
	}
	parentPort!.postMessage({ result } satisfies Notice);
} else {
	const seconds = Number(process.argv[2] ?? 30);
	const first = Number(process.argv[3] ?? 1);
	const plant = Number(process.env.PLANT ?? 0);
	if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isInteger(first) || first < 0 ||
		first > 0xffffffff || !Number.isInteger(plant) || plant < 0 || plant > 4 || process.argv.length > 4) {
		throw new Error("usage: node mem/test/saves.ts [positive seconds] [uint32 first seed], PLANT=0..4");
	}
	let cases = 0, failed = 0, diagnosed = 0;
	const start = performance.now();
	do {
		const seed = (first + cases) >>> 0;
		const { result, steps } = await supervise(seed, plant);
		cases++;
		if (result.detected) diagnosed++;
		if (result.error) {
			failed++;
			console.log(JSON.stringify({ seed, steps, firstWrongPage: result.page ?? -1, error: result.error }));
		}
	} while (performance.now() - start < seconds * 1000);
	console.log(`${cases} cases, ${failed} failed, ${diagnosed} planted frame corruptions reported by load`);
	if (failed) process.exitCode = 1;
}
