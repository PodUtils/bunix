// SPDX-License-Identifier: 0BSD
// Boot the real message handler with a loaded save. The kernel double reads
// the saved memory and supplies only the guest operations a test needs.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { SegDevice } from "../../../disk/src/device.ts";
import { SegDisk } from "../../../disk/src/disk.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { Codec } from "../../src/codec.ts";
import { PROTOCOL } from "../../src/protocol.ts";
import { SnapFile } from "../../src/snapfile.ts";
import { Drive } from "../saves-disk.ts";
import { codecWasm, rng } from "../util.ts";

const sdk = resolve(process.env.WORK ?? "app/.work", "sdk/js");
registerHooks({
	resolve(name, context, next) {
		if (name === "unkernel-sdk/core/create-kernel.ts") {
			return { url: "data:text/javascript,export const createKernelOn=(...args)=>globalThis.makeReviewKernel(...args)", shortCircuit: true };
		}
		if (name.startsWith("unkernel-sdk/")) return next(pathToFileURL(resolve(sdk, name.slice("unkernel-sdk/".length))).href, context);
		return next(name, context);
	},
});
const { serveVm } = await import("../../src/serve-vm.ts");

export async function savedDisk(name, dir = new ModelDir()) {
	const opts = { batch: 4, waitMs: 0, name };
	const disk = await SegDisk.open(dir.mount(), { ...opts, create: true });
	await disk.format({ size: 65536, segment: 262144 });
	await disk.stop();
	return new SegDevice(await SegDisk.open(dir.mount(), opts));
}

export async function bootWorker(t, main, {
	more = [], drive = new Drive(rng(51)), prepare, power = true, kernel = {}, root = {}, duringLoad, message = {}, hooks = {}, memoryMiB = 1, waits = true,
} = {}) {
	const disks = [main, ...more], states = disks.map(d => d.snapshotState());
	const memory = new Uint8Array(memoryMiB * 1048576), codec = codecWasm();
	memory[0] = 91;
	const open = SnapFile.open.bind(SnapFile);
	const reopen = () => open(drive, new Codec(codec), 0);
	const snap = await reopen();
	const meta = {
		version: 2, kernelId: "test", abi: "test", cpus: 1, memoryBytes: memory.length, savedAt: 1,
		disks: states, host: { input: "" },
	};
	try {
		if (prepare) await prepare(snap, memory, meta);
		else {
			await snap.save(memory, undefined, meta);
			await snap.prove(snap.current);
		}
	} finally {
		snap.close();
	}
	drive.restart(power);
	t.mock.method(SnapFile, "open", (_dir, c) => open(drive, c, 0));
	const directory = { ...root, getDirectoryHandle: async () => directory };
	Object.defineProperty(navigator, "storage", { configurable: true, value: { getDirectory: async () => directory } });
	globalThis.makeReviewKernel = async (_host, cfg) => {
		const loaded = new Uint8Array(memory.length);
		if (duringLoad) await duringLoad(data => globalThis.onmessage({ data }));
		await cfg.restore.load(loaded, loaded.length);
		assert.deepEqual(loaded, memory);
		return {
			kernel: { stats: { idleMs: 0 } }, exited: new Promise(() => {}), onOutput() {},
			async spawn() { throw new Error("no guest agent"); },
			async snapshot() { throw new Error("cannot make a new save"); },
			...kernel,
		};
	};
	let vm, id = 0;
	const boot = Promise.withResolvers(), calls = new Map();
	globalThis.postMessage = msg => {
		if (msg.t === "boot") boot.resolve(msg);
		if (msg.t === "reply") {
			calls.get(msg.id)?.resolve(msg);
			calls.delete(msg.id);
		}
	};
	t.after(() => {
		if (vm) vm.close();
		else for (const d of disks) d.close();
		delete navigator.storage;
		delete globalThis.makeReviewKernel;
		delete globalThis.postMessage;
		delete globalThis.onmessage;
	});
	// `waits`: the first writes wait after a return, whatever the switch in serve-vm.ts says. False: as the switch says.
	serveVm({ ...(waits ? { holds: () => true } : {}), openData: async () => main, moreDisks: async () => more, ...hooks, started: (running, restored) => {
		vm = running;
		hooks.started?.(running, restored);
	} });
	const send = data => globalThis.onmessage({ data });
	send({ t: "boot", protocol: PROTOCOL, port: null, ...message, cfg: {
		dir: "test", kernelId: "test", abi: "test", codec, boot: { memoryMiB },
		agent: { file: "guest", args: [] }, data: { name: "main" },
	} });
	const reply = await boot.promise;
	assert.ok(reply.ok, JSON.stringify(reply));
	assert.equal(reply.report.how, "resumed");
	const ask = (op, arg) => {
		const wait = Promise.withResolvers();
		calls.set(++id, wait);
		send({ t: "call", id, op, arg });
		return wait.promise;
	};
	const closeAnswer = async (more = {}) => {
		const done = new Int32Array(new SharedArrayBuffer(4));
		send({ t: "save-now", done, page: { text: "", seen: 0 }, ...more });
		const deadline = performance.now() + 8000;
		while ([0, 3].includes(Atomics.load(done, 0))) {
			assert.ok(performance.now() < deadline, "no final close answer");
			await turn();
		}
		return Atomics.load(done, 0);
	};
	return { vm, disks, states, memory, drive, reopen, send, ask, closeAnswer };
}
