// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { registerHooks } from "node:module";
import { Disk, faults, type Image, type Plan } from "./pc-drive.ts";

const sdk = pathToFileURL(join(process.env.WORK ?? join(import.meta.dirname, "../../.work"), "sdk/js/core/fs.ts"));
registerHooks({ resolve(id, context, next) {
	return id === "unkernel-sdk/core/fs.ts" ? { url: sdk.href, shortCircuit: true } : next(id, context);
} });
const { PcFolder } = await import("../../src/pc-fs.ts");
type Guest = InstanceType<typeof PcFolder>;
type Open = Awaited<ReturnType<Guest["open"]>>;
type Patch = Record<string, string | null>;
const flags = (truncate = false, append = false) => ({ read: true, write: true, truncate, append });
const reader = { ...flags(), write: false };
const old = "abcdef", fresh = "new contents", outside = "PC edit";
const stop = Symbol("program stopped");

function apply(base: Image, patch: Patch): Image {
	const next = { ...base };
	for (const [p, value] of Object.entries(patch)) {
		if (value === null) delete next[p]; else next[p] = value;
	}
	return next;
}
function same(a: Image, b: Image) {
	return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);
}
const programs = ["truncate", "temp", "backup", "append", "middle", "two writers", "unlink",
	"rename open", "reader fsync", "shrink and grow", "replace open", "read only"];
async function run(program: string, plan?: Plan, fold = false, context = "") {
	const d = new Disk(fold), reports: string[] = [];
	const mount = async () => {
		const gen = d.generation;
		const fs = new PcFolder({ readOnly: program === "read only",
			own: async () => d.handle(d.own, gen) as unknown as FileSystemDirectoryHandle,
			onTrouble: t => { if (gen === d.generation) reports.push(t.path); } });
		await fs.connect(d.handle(d.root, gen) as unknown as FileSystemDirectoryHandle);
		return fs;
	};
	let fs = await mount(), expected = d.image();
	d.plan = plan;
	async function step<T>(op: string, action: () => T | PromiseLike<T>, patches: Patch[] = [], target?: string, errno?: string) {
		const states = [expected];
		for (const patch of patches) states.push(apply(states.at(-1)!, patch));
		const end = states.at(-1)!, gen = d.generation, count = reports.length, start = d.calls.length;
		let conflict = false, overlay: Patch = {}, violation = "", phase = 0;
		const recovery: Image[] = [];
		d.op = op; d.target = target;
		d.check = () => {
			const actual = d.image();
			if (recovery.length) {
				const i = recovery.findIndex(s => same(s, actual));
				if (i < phase || i > phase + 1) violation ||= `conflict save skipped or reversed a step: ${JSON.stringify(actual)}`;
				else phase = i;
			} else if (!states.some(s => same(apply(s, overlay), actual))) {
				violation ||= `unexpected tree during ${op}: ${JSON.stringify(actual)}`;
			}
		};
		d.edit = remove => {
			assert.ok(target && !target.startsWith("@/"));
			conflict = !same(d.image(), end);
			overlay = { [target]: remove ? null : outside };
			if (remove) d.root.children.delete(d.key(target)); else d.put(target, outside);
			if (conflict && !remove && program === "truncate" && op === "guest close") {
				assert.equal(target, "a");
				const edited = apply(expected, overlay), backup = "a (from this PC)";
				recovery.push(edited, apply(edited, { [backup]: "" }), apply(edited, { [backup]: outside }), apply(end, { [backup]: outside }));
			}
			d.check();
		};
		let value: T | undefined, error: any;
		try { value = await action(); } catch (e) { error = e; }
		d.check(); d.check = () => {};
		assert.equal(violation, "");
		if (gen !== d.generation) throw stop;
		const injected = !!plan && start < plan.at && d.hit;
		const reported = reports.length > count;
		if (error || reported) {
			if (error?.code === errno && errno && !reported) {
				assert.deepEqual(d.image(), expected);
				return undefined as T;
			}
			assert.ok(injected && plan!.event !== "slow", error?.stack ?? `unexpected report ${reports.slice(count)}`);
			if (error) assert.ok(error.code || error instanceof DOMException, String(error));
			if (reported && target) assert.ok(reports.slice(count).some(r => r === "/" + target || op === "guest rename" && r === "/a"), String(reports));
			if (recovery.length) {
				assert.ok(d.afterHit, "a complete rewrite must preserve both files when the drive works");
				assert.ok(phase < 3, "the guest heard of a failed publication after the Linux file replaced the PC edit");
				assert.equal(d.image().a, outside);
			} else {
				const rollback = states.length > 1 ? states.slice(0, -1) : states;
				assert.ok(rollback.some(s => same(apply(s, overlay), d.image())), `reported failure after publication in ${op}`);
			}
			throw stop;
		}
		assert.ok(!errno, `${op} succeeded, expected ${errno}`);
		if (recovery.length) {
			assert.equal(phase, 3, "success requires both complete files");
			expected = recovery[3]!;
		} else {
			assert.ok(!conflict, `${op} silently accepted a conflicting PC change`);
			expected = apply(end, overlay);
		}
		assert.deepEqual(d.image(), expected, `${op} returned success`);
		if (Object.keys(overlay).length) throw stop;
		return value as T;
	}
	const open = (n = "a", trunc = false, append = false) => step(`open ${n}`, () => fs.open("/" + n, flags(trunc, append)));
	const create = (n: string, physical = n) => step(`create ${n}`, () => fs.create("/" + n, 0o644), [{ [physical]: "" }]);
	const write = (f: Open, at: number, s: string) => step("guest write", async () => {
		assert.equal(await f.write!(at, Buffer.from(s)), s.length);
	});
	const close = (f: Open, patch?: Patch, target?: string) => step("guest close", () => f.close!(), patch ? [patch] : [], target);
	const sync = (f: Open, patch: Patch, target: string) => step("guest fsync", () => f.fsync!(), [patch], target);
	const rename = (a: string, b: string, s: string, before: Patch[] = [], physical = a) =>
		step("guest rename", () => fs.rename("/" + a, "/" + b), [...before, { [physical]: null, [b]: s }], b);
	const read = (f: Open, s: string) => step("guest read", async () => {
		assert.equal(Buffer.from(await f.read(0, 64)).toString(), s);
	});
	try {
		try {
			if (program === "read only") {
				for (const action of [() => fs.open("/a", flags(true)), () => fs.create("/b", 0o600),
					() => fs.mkdir("/d", 0o755), () => fs.remove("/a", false), () => fs.rename("/a", "/b"),
					() => fs.setattr("/a", { size: 0 })])
					await step("read-only mutation", async () => { await action(); }, [], undefined, "EROFS");
				await read(await step("open reader", () => fs.open("/a", reader)), old);
			} else if (program === "temp" || program === "replace open") {
				const other = program === "replace open" ? await open() : null;
				const t = await create("tmp"); await write(t, 0, fresh);
				await sync(t, { tmp: fresh }, "tmp"); await close(t);
				await rename("tmp", "a", fresh);
				if (other) { await read(other, old); await write(other, 1, "!"); await close(other); }
			} else if (program === "backup") {
				await step("backup rename", () => fs.rename("/a", "/a~"), [], undefined, "EXDEV");
				const src = await step("backup reader", () => fs.open("/a", reader));
				await read(src, old); await close(src);
				const b = await create("a~", "@/=a~"); await write(b, 0, old);
				await close(b, { "@/=a~": old });
				await step("unlink original", () => fs.remove("/a", false), [{ a: null }]);
				const f = await create("a"); await write(f, 0, fresh); await close(f, { a: fresh }, "a");
			} else {
				const f = await open("a", program === "truncate", program === "append");
				let result = fresh, path = "a";
				if (program === "append") { await write(f, old.length, "!"); result = old + "!"; }
				else if (program === "shrink and grow") {
					await step("shrink", () => f.setattr!({ size: 2 }));
					await step("grow", () => f.setattr!({ size: 9 })); result = "ab" + "\0".repeat(7);
				} else if (program === "unlink") {
					await step("unlink open", () => fs.remove("/a", false), [{ a: null }]);
					const replacement = await create("a"); await write(replacement, 0, fresh);
					await close(replacement, { a: fresh }, "a"); await read(f, old);
					await write(f, 0, "!"); await close(f); return d.calls;
				} else if (program === "truncate") await write(f, 0, fresh);
				else {
					await write(f, 2, "X"); result = "abXdef";
					if (program === "two writers" || program === "alias rename") {
						const g = await open(program === "alias rename" ? "A" : "a");
						await write(g, 4, "Y"); result = "abXdYf";
						if (program === "alias rename") { path = "b"; await rename("A", "b", result, [{ a: result }], "a"); }
						else await close(g, { a: result }, "a");
					} else if (program === "rename open") {
						await rename("a", "b", result, [{ a: result }]); path = "b";
						await write(f, 1, "!"); result = "a!Xdef";
					} else if (program === "reader fsync") {
						const r = await step("open reader", () => fs.open("/a", reader));
						await sync(r, { a: result }, "a"); await close(r);
					}
				}
				await close(f, { [path]: result }, path);
			}
		} catch (e) { if (e !== stop) throw e; }
		if (plan) assert.ok(d.hit, "injection position was never reached");
		if (plan?.after) assert.ok(d.afterHit, "the second injection position was never reached");
		if (plan?.event === "kill" || plan?.after?.event === "kill") {
			d.op = ""; const disk = d.image();
			await fs.connect(null); fs = await mount();
			const names = Object.keys(disk).map(n => n.replace(/^@\/=/, "")).sort();
			assert.deepEqual((await fs.readdir("/")).map(x => x.name).sort(), names);
			for (const n of names) {
				const f = await fs.open("/" + n, reader);
				assert.equal(Buffer.from(await f.read(0, 1024)).toString("latin1"), disk[n] ?? disk["@/=" + n]);
				await f.close!();
			}
			assert.deepEqual(d.image(), disk);
		}
		return d.calls;
	} catch (e) {
		throw new Error(`${context} ${program} ${JSON.stringify(plan)}\nlast calls ${JSON.stringify(d.calls.slice(-12))}\n${e}`, { cause: e });
	} finally {
		d.check = () => {}; d.generation++; d.op = ""; await fs.connect(null);
	}
}

// Native close and rename cannot conditionally replace an entry.
const canSee = (c: { api: string; op: string }) => c.api !== "close" && c.op !== "guest rename";

for (const program of programs) test(`every browser call: ${program}`, async () => {
	const trace = await run(program), errors: string[] = [];
	for (let at = 1; at <= trace.length; at++) for (const event of [...faults, "kill"]) {
		try { await run(program, { at, event }); }
		catch (e) { errors.push(String(e)); }
	}
	assert.equal(errors.length, 0, errors.slice(0, 4).join("\n"));
});

test("seeded editor programs", async () => {
	const traces = await Promise.all(programs.map(p => run(p)));
	const first = Number(process.env.FIRST ?? 1), errors: string[] = [];
	for (let seed = first; seed < first + Number(process.env.SEEDS ?? 200); seed++) {
		let state = seed >>> 0;
		const pick = (n: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor(state / 2 ** 32 * n); };
		for (let i = 0; i < Number(process.env.STEPS ?? 60); i++) {
			const p = pick(programs.length), trace = traces[p]!, event = [...faults, "kill", "slow", "edit", "remove"][pick(9)]!;
			const positions = trace.flatMap((c, j) => !["edit", "remove"].includes(event) || c.target && canSee(c) ? [j + 1] : []);
			const plan = positions.length ? { at: positions[pick(positions.length)]!, event } : undefined;
			try { await run(programs[p]!, plan, !!pick(2), `seed=${seed} step=${i}`); }
			catch (e) { errors.push(String(e)); break; }
		}
	}
	assert.equal(errors.length, 0, errors.slice(0, 3).join("\n"));
});

for (const program of ["truncate", "middle"]) test(`PC edit during ${program}`, async () => {
	const trace = await run(program);
	const calls = trace.flatMap((c, i) => c.target && canSee(c) ? [i + 1] : []), last = trace.findIndex(c => c.api === "close");
	assert.ok(calls.length > 3);
	for (const at of calls.filter(i => i <= last)) await run(program, { at, event: "edit" });
});
test("rename through a second spelling flushes both writers", async () => {
	await run("alias rename", undefined, true);
});

test("a fault or kill at each call while preserving a PC edit", async () => {
	const clean = await run("truncate"), at = clean.findIndex(c => c.op === "guest close" && c.api === "getFile") + 1;
	assert.ok(at > 0);
	const edit = { at, event: "edit" }, trace = await run("truncate", edit);
	assert.ok(trace.some(c => c.api === "get file a (from this PC) create"));
	for (let pos = at + 1; pos <= trace.length; pos++) {
		for (const event of [...faults, "kill"]) await run("truncate", { ...edit, after: { at: pos, event } });
	}
});
