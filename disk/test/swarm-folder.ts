// SPDX-License-Identifier: 0BSD
import { createHash } from "node:crypto";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { CopyKeeper } from "../../app/src/copy-keeper.ts";
import type { SegDisk } from "../src/disk.ts";
import { stageCopy, updateCopy } from "../src/folder-copy.ts";
import type { CopyIndex, CopyReport, UserDir } from "../src/folder-copy.ts";
import { openDisk, switchDisk } from "../src/home.ts";
import { BLOCK, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

const blocks = 384;
const size = blocks * BLOCK;
const options = { batch: 4, waitMs: 0, maxOpen: 6, ckptBytes: 96 * 1024 };
const slots = ["index-a.json", "index-b.json"];
const plant = Number(process.env.PLANT ?? 0);
type Files = Map<string, Uint8Array>;
type Hook = (op: string, file: string) => Promise<void>;
const quiet: Hook = async () => {};
const failure = (name: string, message: string) => Object.assign(new Error(message), { name });

function requireThat(ok: unknown, why: string): asserts ok {
	if (!ok) throw new Error(why);
}

function equal(a: Uint8Array | undefined, b: Uint8Array | undefined) {
	if (!a || !b) return a === b;
	return a.length === b.length && Buffer.compare(a, b) === 0;
}

function compare(actual: Uint8Array, expected: Uint8Array, where: string) {
	requireThat(actual.length === expected.length, `${where} length ${actual.length}, expected ${expected.length}`);
	if (Buffer.compare(actual, expected) === 0) return;
	const i = actual.findIndex((v, at) => v !== expected[at]);
	throw new Error(`${where} block ${Math.floor(i / BLOCK)} byte ${i % BLOCK} gives ${actual[i]}, expected ${expected[i]}`);
}

// Values in these maps are immutable. A saved directory listing can therefore
// share them with the live drive, including while another handle has a swap open.
class Folder {
	files: Files = new Map();
	personal: Files = new Map();

	add(name: string, bytes: Uint8Array) {
		this.personal.set(name, bytes.slice());
		this.files.set(name, bytes.slice());
	}

	checkPersonal() {
		for (const [name, bytes] of this.personal) {
			requireThat(equal(this.files.get(name), bytes), `unrelated file changed or disappeared: ${name}`);
		}
	}

	snapshot() {
		const f = new Folder();
		f.files = new Map(this.files);
		f.personal = new Map(this.personal);
		return f;
	}

	handle(call: Hook = quiet): UserDir {
		const files = this.files;
		return {
			list: async () => {
				await call("list", "");
				return [...files.keys()];
			},
			size: async (name) => {
				await call("size", name);
				return files.get(name)?.length ?? null;
			},
			read: async (name, at, n) => {
				await call("read", name);
				const data = files.get(name);
				if (!data) throw failure("NotFoundError", name);
				return data.slice(at, at + n);
			},
			write: async (name, pieces) => {
				await call("createWritable", name);
				const swap: Uint8Array[] = [];
				for await (const bytes of pieces) {
					await call("write", name);
					swap.push(bytes.slice());
					if (plant === 4 && slots.includes(name)) files.set(name, Buffer.concat(swap));
				}
				await call("close", name);
				const bytes = Buffer.concat(swap);
				if (plant === 1 && slots.includes(name)) return;
				if (plant === 2 && name.startsWith("ckpt-") && bytes.length) bytes[0]! ^= 1;
				files.set(name, bytes);
				if (plant === 3) files.delete("seg-2024.bin");
			},
			remove: async (name) => {
				await call("remove", name);
				files.delete(name);
			},
		};
	}
}

// Check the on-medium bytes independently of copiesIn(), stageCopy() and
// their shared reader. In particular an omitted or damaged index does not
// occupy a place in stageCopy's list when it computes the "older" flag.
function chain(bytes: Uint8Array) {
	const h = createHash("sha256");
	for (let at = 0; at < bytes.length; at += 1048576) {
		h.update(createHash("sha256").update(bytes.subarray(at, at + 1048576)).digest());
	}
	return h.digest("hex");
}

function indices(f: Folder) {
	const found: CopyIndex[] = [];
	for (const slot of slots) {
		const bytes = f.files.get(slot);
		if (!bytes) continue;
		const newline = bytes.indexOf(10);
		if (newline < 0) continue;
		const body = bytes.subarray(newline + 1);
		if (Buffer.from(bytes.subarray(0, newline)).toString("utf8") !== `bunix copy ${chain(body)}`) continue;
		found.push(JSON.parse(Buffer.from(body).toString("utf8")));
	}
	return found.sort((a, b) => b.seq - a.seq);
}

function intact(f: Folder, x: CopyIndex) {
	const good = (file: string, bytes: number, hash: string) => {
		const b = f.files.get(file);
		return b !== undefined && b.length === bytes && chain(b) === hash;
	};
	return good(x.ckpt.file, x.ckpt.bytes, x.ckpt.hash) && x.segments.every(
		s => s.pieces.every(p => good(p.file, p.to - p.from, p.hash)),
	);
}

async function contents(d: SegDisk) {
	const out = new Uint8Array(d.size);
	await d.read(0, [out]);
	return out;
}

async function machine(machine: string) {
	const dir = new ModelDir();
	const { disk } = await openDisk(dir.home(), {
		machine, size, create: true, segment: 192 * 1024, identity: `image-${machine}`,
	}, options);
	return { machine, dir, disk, flat: new Uint8Array(size), changes: 0 };
}
type Machine = Awaited<ReturnType<typeof machine>>;
type Expected = { bytes: Uint8Array; id: string; uid: string; identity: string };
type Fault = "none" | "burst" | "away" | "abort" | "tab" | "before-index-close";

async function run(seed: number) {
	const rng = random(seed);
	const pick = (n: number) => Math.floor(rng() * n);
	const step = (description: string) => parentPort!.postMessage({ step: description });
	const detail = (description: string) => parentPort!.postMessage({ detail: description });

	// Isolate the schedule from the production random file suffixes and IDs.
	// No crypto operation or clock in the parent is changed.
	const ids = random(seed ^ 0xa5287134);
	const fill = (v: Uint8Array) => {
		for (let i = 0; i < v.length; i++) v[i] = Math.floor(ids() * 256);
	};
	Object.defineProperty(crypto, "getRandomValues", { value: (a: ArrayBufferView) => {
		fill(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
		return a;
	} });
	Object.defineProperty(crypto, "randomUUID", { value: () => {
		const b = Buffer.alloc(16);
		fill(b);
		b[6] = (b[6]! & 15) | 64;
		b[8] = (b[8]! & 63) | 128;
		const s = b.toString("hex");
		return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
	} });

	step("format the two sources");
	const a = await machine("alpha"), b = await machine("beta");
	const expected = new Map<number, Expected>();
	let next = 0, operation = 0, added = 0;

	async function guest(m: Machine, count: number) {
		for (let i = 0; i < count; i++) {
			const n = 1 + pick(12);
			const at = pick(i % 3 === 0 ? 24 : blocks - n + 1);
			const discard = ++operation % 5 === 0;
			if (discard) {
				await m.disk.discard(at * BLOCK, n * BLOCK);
				m.flat.fill(0, at * BLOCK, (at + n) * BLOCK);
			} else {
				const bytes = dataOf(operation, at, n);
				await m.disk.write(at * BLOCK, [bytes]);
				m.flat.set(bytes, at * BLOCK);
			}
			m.changes++;
		}
		await m.disk.flush();
		await m.disk.maintain(true);
	}

	async function source(m: Machine) {
		requireThat(m.disk.keeper.holds === 0, `${m.machine} retained a copy hold`);
		compare(await contents(m.disk), m.flat, `${m.machine} source`);
	}

	async function reopen(m: Machine) {
		m.disk = (await openDisk(m.dir.home(), { machine: m.machine, size: 0 }, options)).disk;
		await source(m);
	}

	async function inspect(f: Folder, report?: { tag: number; saved: number }) {
		f.checkPersonal();
		const all = indices(f);
		const pos = all.findIndex(x => intact(f, x));
		const want = all[pos];
		if (report) {
			requireThat(pos === 0 && want?.about === report.tag && want.saved === report.saved,
				`report ${report.tag} has no complete current index (newest ${all[0]?.about}, usable ${want?.about})`);
		}
		const browser = new ModelDir(), ref = { machine: "reader" };
		let staged: Awaited<ReturnType<typeof stageCopy>>;
		try {
			staged = await stageCopy(browser.home(), ref, f.handle());
		} catch (e) {
			if (!want && (e as Error).name === "CorruptDiskError") return undefined;
			throw e;
		}
		requireThat(want, `restore accepted damaged state ${staged.index.about}`);
		requireThat(staged.index.seq === want.seq && staged.index.about === want.about &&
			staged.older === (pos > 0), `restore selected ${staged.index.about}, older=${staged.older}, expected ${want.about} at position ${pos}`);
		const model = expected.get(want.about as number);
		requireThat(model, `unknown copy ${want.about}`);
		requireThat(want.disk.id === model.id && want.disk.uid === model.uid && want.disk.identity === model.identity,
			`copy ${want.about} has foreign source metadata`);
		await switchDisk(browser.home(), ref, staged.dir);
		browser.powerCut(random(seed ^ Number(want.about)));
		const { disk } = await openDisk(browser.home(), { ...ref, size: 0 }, options);
		try {
			requireThat(disk.super.machine === ref.machine && disk.super.id !== model.id &&
				disk.super.identity === model.identity, "wrong identity after switch");
			compare(await contents(disk), model.bytes, `restored copy ${want.about}`);
		} finally {
			disk.close();
		}
		return want.about as number;
	}

	async function refuse(f: Folder, other: Machine) {
		const before = new Map(f.files);
		let rejected = false;
		try {
			await updateCopy(f.handle(), other.disk, { about: "foreign attempt" });
		} catch (e) {
			if ((e as Error).name !== "OtherCopyError") throw e;
			rejected = true;
		}
		requireThat(rejected, "a foreign writer reported success without replacement");
		requireThat(before.size === f.files.size && [...before].every(([n, v]) => equal(f.files.get(n), v)),
			"a refused foreign writer changed the folder");
		await source(other);
	}

	async function copy(f: Folder, m: Machine, mode: Fault = "none", opts: {
		replace?: boolean; work?: boolean; compete?: Machine; afterGuest?: () => void;
	} = {}) {
		const tag = ++next;
		step(`copy ${tag} from ${m.machine}, ${mode}${opts.replace ? ", replace" : ""}`);
		const old = indices(f).find(x => intact(f, x));
		const oldSlots = slots.map(s => f.files.get(s));
		expected.set(tag, { bytes: m.flat.slice(), id: m.disk.super.id, uid: m.disk.super.uid, identity: m.disk.super.identity });
		const ctl = new AbortController();
		const target = mode === "tab" ? 1 + pick(8) : 1 + pick(40);
		const length = mode === "burst" ? 1 + pick(5) : Infinity;
		const err = failure(mode === "away" ? "NotFoundError" :
			["NotAllowedError", "QuotaExceededError", "NoModificationAllowedError", "NotFoundError"][pick(4)]!,
			`folder fault at copy ${tag}`);
		let calls = 0, fired = false, worked = false, killed = false, remaining = 0;
		let hookError: { error: unknown } | undefined;
		const sample = 1 + pick(25);
		const handle = f.handle(async (op, name) => {
			calls++;
			// No guest mutation is scheduled before fix(). The first output
			// stream and all its writes are after fix(), even for an empty disk.
			try {
				if (opts.work && !worked && op === "createWritable" && !killed) {
					worked = true;
					await guest(m, 3 + pick(6));
					opts.afterGuest?.();
					if (opts.compete) await refuse(f, opts.compete);
				}
				if (calls === sample) {
					const visible = await inspect(f.snapshot());
					requireThat(visible === tag || visible === old?.about, `copy ${tag} exposed ${visible} at ${op}`);
				}
			} catch (error) {
				hookError ??= { error };
				throw error;
			}
			if (!fired && mode !== "none" && (mode === "before-index-close"
				? op === "close" && slots.includes(name) : calls === target)) {
				detail(`copy ${tag} call ${calls} ${op} ${name} ${mode}`);
				fired = true;
				if (mode === "abort") ctl.abort(err);
				else remaining = length;
				if (mode === "tab") {
					m.dir.kill();
					killed = true;
				}
			}
			if (remaining > 0) {
				remaining--;
				throw err;
			}
		});

		let result: CopyReport | undefined;
		try {
			result = await updateCopy(handle, m.disk, {
				about: tag, replace: opts.replace ? indices(f)[0]?.disk.id : undefined, signal: ctl.signal,
			});
		} catch (e) {
			if (hookError) throw hookError.error;
			if (e !== err && !(killed && (e as Error).name === "PowerCut")) throw e;
		}
		if (hookError) throw hookError.error;
		if (mode === "before-index-close") {
			requireThat(fired && !result, "index close was supposed to fail");
			for (const [i, slot] of slots.entries()) {
				requireThat(equal(f.files.get(slot), oldSlots[i]), `${slot} changed before close completed`);
			}
		}
		const visible = await inspect(f, result && { tag, saved: result.saved });
		if (!result) {
			requireThat(fired && (visible === old?.about || visible === tag),
				`failed copy ${tag} changed last complete state ${old?.about} to ${visible}`);
		}
		if (killed) await reopen(m);
		else await source(m);
		return tag;
	}

	function newFolder() {
		const f = new Folder();
		f.add("seg-2024.bin", Uint8Array.of(3, 1, 4));
		f.add("ckpt-notes.bin.crswap", Uint8Array.of(9, 2));
		return f;
	}

	function power(f: Folder, durable: Folder) {
		// Files closed or removed since the last durability boundary persist
		// independently. Older bytes may survive replacement of an index.
		for (const name of new Set([...durable.files.keys(), ...f.files.keys()])) {
			const old = durable.files.get(name), now = f.files.get(name);
			if (equal(old, now)) continue;
			const fate = pick(3);
			if (fate === 0) {
				if (old) f.files.set(name, old);
				else f.files.delete(name);
			} else if (fate === 1 && now) f.files.set(name, new Uint8Array(now.length));
		}
	}

	let folder = newFolder();
	const foreign = newFolder();
	step("initial guest writes, discards and collection");
	await guest(a, 58);
	await guest(b, 35);
	await copy(foreign, b);
	await copy(folder, a);
	const backup = folder.snapshot();
	await copy(folder, a, "none", { work: true, compete: b });
	await copy(folder, a, "before-index-close", { work: true });

	// A second now() during a copy must account for guest writes made after
	// the first copy fixed its state. Observe both the report and the waiter.
	let waiter: Promise<void> | undefined, first = true;
	const keeper = new CopyKeeper(async () => {
		const overlap = first;
		first = false;
		await copy(folder, a, "none", { work: overlap, afterGuest: () => {
			waiter = keeper.now();
			void waiter.catch(() => {});
		} });
	}, () => a.changes);
	await keeper.now();
	requireThat(waiter, "no concurrent copy-now request ran");
	await waiter;
	const current = await inspect(folder);
	requireThat(current !== undefined, "copy-now returned with no copy");
	compare(expected.get(current)!.bytes, a.flat, "copy-now after concurrent guest writes");

	for (const mode of ["tab", "away", "burst", "abort"] as const) {
		await guest(a, 4 + pick(8));
		await copy(folder, a, mode, { work: true });
		if (mode === "away") {
			const returning = pick(4);
			step(`reattach drive ${["unchanged", "from backup", "empty", "foreign"][returning]}`);
			if (returning === 1) folder = backup.snapshot();
			if (returning === 2) folder = new Folder();
			if (returning === 3) folder = foreign.snapshot();
			await inspect(folder);
			if (returning === 3) await refuse(folder, a);
			await copy(folder, a, "none", { replace: returning === 3 });
		}
	}

	step("another program adds a file");
	folder.add(`notes-${++added}.txt`, dataOf(300, 0, 1));
	const durable = folder.snapshot();
	await guest(a, 16);
	await copy(folder, a);
	step("unordered power loss on the copy drive");
	power(folder, durable);
	await inspect(folder);
	await copy(folder, a);

	for (const damage of ["unlink", "truncate", "foreign bytes", "zeros"] as const) {
		await guest(a, 8);
		await copy(folder, a);
		step(`external ${damage}`);
		const x = indices(folder)[0]!;
		const pieces = x.segments.flatMap(s => s.pieces.map(p => p.file));
		const n = [...pieces, x.ckpt.file][pick(pieces.length + 1)]!;
		const before = folder.files.get(n)!;
		if (damage === "unlink") folder.files.delete(n);
		else if (damage === "truncate") folder.files.set(n, before.slice(0, pick(before.length)));
		else {
			const bytes = new Uint8Array(before.length);
			if (damage === "foreign bytes") {
				const y = indices(foreign)[0]!;
				const donor = foreign.files.get(y.segments[0]?.pieces[0]?.file ?? y.ckpt.file)!;
				bytes.set(donor.subarray(0, bytes.length));
			}
			if (equal(before, bytes)) bytes[0]! ^= 1;
			folder.files.set(n, bytes);
		}
		await inspect(folder);
		// A sampled reuse check may miss same-length damage. If updateCopy
		// returns success, its reported state still has to restore.
		await copy(folder, a);
	}

	step("foreign writer without consent");
	await refuse(folder, b);
	await copy(folder, b, "none", { replace: true, work: true });
	await guest(b, 6);
	await copy(folder, b);
	step("reopen the original tab and resume copying");
	a.dir.kill();
	await reopen(a);
	await refuse(folder, a);
	await copy(folder, a, "none", { replace: true });
	await a.disk.stop();
	await b.disk.stop();
}

type Outcome = { seed: number; steps: string[]; firstDifference: string } | null;

async function isolated(seed: number): Promise<Outcome> {
	const steps = ["start worker"];
	let worker: Worker;
	try {
		worker = new Worker(new URL(import.meta.url), { workerData: seed });
	} catch (e) {
		return { seed, steps, firstDifference: String(e) };
	}
	let timer: ReturnType<typeof setTimeout>;
	try {
		return await new Promise<Outcome>(resolve => {
			let finished = false;
			const finish = (why?: string) => {
				if (finished) return;
				finished = true;
				clearTimeout(timer);
				resolve(why === undefined ? null : { seed, steps, firstDifference: why });
			};
			const arm = () => {
				clearTimeout(timer);
				timer = setTimeout(() => finish(`step exceeded 10 seconds: ${active}`), 10_000);
			};
			let active = steps[0]!;
			arm();
			worker.on("message", msg => {
				if (finished) return;
				if (typeof msg.step === "string") {
					active = msg.step;
					steps.push(active);
					arm();
				} else if (typeof msg.detail === "string") steps.push(msg.detail);
				else if (msg.done === true) finish();
				else finish(String(msg.error ?? "invalid worker message"));
			});
			worker.once("error", e => finish(String(e)));
			worker.once("exit", code => finish(`worker exited ${code} before sending its result`));
		});
	} finally {
		await worker.terminate();
	}
}

if (isMainThread) {
	const seconds = Number(process.argv[2] ?? 30), first = Number(process.argv[3] ?? 1);
	if (!Number.isFinite(seconds) || seconds < 0 || !Number.isSafeInteger(first) ||
		!Number.isInteger(plant) || plant < 0 || plant > 4) {
		throw new Error("usage: node FILE [SECONDS >= 0] [integer FIRST SEED], PLANT=0..4");
	}
	const until = performance.now() + seconds * 1000;
	let cases = 0, failed = 0;
	do {
		const seed = (first + cases++) >>> 0;
		const result = await isolated(seed);
		if (result) {
			console.log(JSON.stringify(result));
			failed++;
		}
	} while (performance.now() < until);
	console.log(JSON.stringify({ cases, passed: cases - failed, failed }));
	process.exitCode = failed ? 1 : 0;
} else {
	try {
		await run(Number(workerData));
		parentPort!.postMessage({ done: true });
	} catch (e) {
		parentPort!.postMessage({ error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
	}
}
