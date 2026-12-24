// SPDX-License-Identifier: 0BSD
// Use the worker's boot and close messages. The kernel loads the saved bytes
// and can issue a block request. It refuses a new snapshot in this fixture.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { SegDevice } from "../../../disk/src/device.ts";
import { SegDisk } from "../../../disk/src/disk.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { Codec } from "../../src/codec.ts";
import { disksDiffer } from "../../src/guard.ts";
import { PROTOCOL } from "../../src/protocol.ts";
import { SnapFile } from "../../src/snapfile.ts";
import { Drive, flushError } from "../saves-disk.ts";
import { codecWasm, rng } from "../util.ts";

const sdk = resolve(process.env.WORK ?? "app/.work", "sdk/js");
registerHooks({
	resolve(name, context, next) {
		if (name === "unkernel-sdk/core/create-kernel.ts") {
			return { url: "data:text/javascript,export const createKernelOn=(...args)=>globalThis.makeReviewKernel(...args)", shortCircuit: true };
		}
		if (name.startsWith("unkernel-sdk/")) return next(pathToFileURL(resolve(sdk, name.slice(13))).href, context);
		return next(name, context);
	},
});
const { serveVm } = await import("../../src/serve-vm.ts");
const opts = { batch: 4, waitMs: 0 };
const size = 1048576;

async function savedDisk(name) {
	const dir = new ModelDir();
	const disk = await SegDisk.open(dir.mount(), { ...opts, name, create: true });
	await disk.format({ size: 65536, segment: 262144 });
	await disk.stop();
	return new SegDevice(await SegDisk.open(dir.mount(), { ...opts, name }));
}

for (const mode of ["main only", "extra before close", "extra after close", "unflushed names", "unflushed head"]) {
	test(mode, { timeout: 10000 }, async (t) => {
		const main = await savedDisk("main");
		const more = mode.startsWith("extra") ? [await savedDisk("extra")] : [];
		const disks = [main, ...more], states = disks.map(d => d.snapshotState());
		const unnamed = mode === "unflushed names";
		const drive = new Drive(unnamed ? () => 0 : rng(51)), codec = codecWasm();
		if (unnamed) drive.syncNames = async () => { throw new DOMException("drive full", "QuotaExceededError"); };
		const open = SnapFile.open.bind(SnapFile);
		const snap = await open(drive, new Codec(codec), 0);
		const memory = new Uint8Array(size);
		memory[0] = 91;
		const meta = {
			version: 2, kernelId: "test", abi: "test", cpus: 1, memoryBytes: size, savedAt: 1,
			disks: states, host: { input: "" },
		};
		const saved = await snap.save(memory, new Uint8Array(size / 4096 / 8), meta, { quick: unnamed });
		if (unnamed) assert.equal(saved.named, false);
		else await snap.prove(snap.current);
		const cached = mode === "unflushed head";
		if (cached) {
			memory[0] = 92;
			// The newer slot is readable from the host cache after this flush fails.
			drive.before = e => {
				if (e.op === "flush" && [0, 4096].includes(e.at)) throw flushError;
			};
			await assert.rejects(snap.save(memory, undefined, meta, { quick: true }), e => e === flushError);
			drive.before = undefined;
		}
		snap.close();
		// A process kill retains both names and dirty sectors in the host cache.
		drive.restart(!unnamed && !cached);
		t.mock.method(SnapFile, "open", (_dir, c) => open(drive, c, 0));
		const root = { getDirectoryHandle: async () => root };
		Object.defineProperty(navigator, "storage", { configurable: true, value: { getDirectory: async () => root } });
		t.after(() => { delete navigator.storage; });
		globalThis.makeReviewKernel = async (_host, cfg) => {
			const loaded = new Uint8Array(size);
			await cfg.restore.load(loaded, size);
			assert.deepEqual(loaded, memory);
			return {
				kernel: { stats: { idleMs: 0 } }, exited: new Promise(() => {}), onOutput() {},
				async spawn() { throw new Error("no guest agent"); },
				async snapshot() { throw new Error("cannot make a new save"); },
			};
		};
		t.after(() => { delete globalThis.makeReviewKernel; });
		let vm;
		const boot = Promise.withResolvers();
		globalThis.postMessage = msg => { if (msg.t === "boot") boot.resolve(msg); };
		serveVm({ openData: async () => main, moreDisks: async () => more, started: running => { vm = running; } });
		const send = data => globalThis.onmessage({ data });
		try {
			send({ t: "boot", protocol: PROTOCOL, port: null, cfg: {
				dir: "test", hold: true, kernelId: "test", abi: "test", codec, boot: { memoryMiB: 1 },
				agent: { file: "guest", args: [] }, data: { name: "main" },
			} });
			const reply = await boot.promise;
			assert.ok(reply.ok, JSON.stringify(reply));
			assert.equal(reply.report.how, "resumed");
			const data = new Uint8Array(4096).fill(37);
			const extra = more[0];
			if (mode === "extra before close" && !extra.hold.on) await extra.write(0, [data]);
			const done = new Int32Array(new SharedArrayBuffer(4));
			send({ t: "save-now", done, page: { text: "", seen: 0 } });
			const deadline = performance.now() + 8000;
			while ([0, 3].includes(Atomics.load(done, 0))) {
				assert.ok(performance.now() < deadline, "no final close answer");
				await turn();
			}
			const answer = Atomics.load(done, 0);
			if (mode === "main only") assert.equal(answer, 1);
			if (answer === 2) return;
			assert.equal(answer, 1);
			if (unnamed || cached) {
				drive.restart(true, true);
				const recovered = await open(drive, new Codec(codec), 0);
				try {
					assert.ok(recovered.present, "a power cut removed the save after the saved answer");
					const bytes = new Uint8Array(size);
					await recovered.load(bytes, size);
					assert.equal(bytes[0], memory[0], "a power cut restored older RAM after the saved answer");
					assert.ok(Buffer.from(bytes).equals(memory));
				} finally {
					recovered.close();
				}
				return;
			}
			const device = extra ?? main;
			const written = Promise.resolve(device.write(0, [data]));
			// A timer or input can ask to release the writes after the answer.
			vm.use();
			await turn();
			try {
				assert.equal(disksDiffer(states, disks), null, "a disk changed after the saved answer");
			} finally {
				send({ t: "go-on" });
				await turn();
				vm.use();
				await written;
			}
		} finally {
			vm?.close();
			if (!vm) for (const d of disks) d.close();
			delete globalThis.postMessage;
			delete globalThis.onmessage;
		}
	});
}
