// SPDX-License-Identifier: 0BSD
// Use the normal terminal worker hooks. Give the test a read-only view of
// the hold so it can check input delivery without a timing threshold.
import { serveVm } from "../../../mem/src/serve-vm.ts";
import { SnapFile } from "../../../mem/src/snapfile.ts";
import type { HostDisk } from "../../../mem/src/vm-config.ts";
import { machineHooks } from "../../src/disks.ts";

const hooks = machineHooks(() => close());
let disk: HostDisk | null = null;
let closeGate: Int32Array | undefined, measure = false, drop: boolean | undefined;
let stored: { bytes: number; size: number; ms: number; pages: number; live: number; samePages: number } | null = null;
const load = { writes: 0, heldWrites: 0, peakRequests: 0, peakBytes: 0, peakViews: 0, bytesAtRelease: 0, oneBuffer: true };
let requests = 0, bytes = 0, views = 0, buffer: ArrayBufferLike | undefined;

function count(d: HostDisk) {
	const write = d.write.bind(d);
	d.write = (off, data) => {
		load.writes++;
		const n = data.reduce((sum, v) => sum + v.length, 0);
		for (const v of data) {
			buffer ??= v.buffer;
			load.oneBuffer &&= buffer === v.buffer;
		}
		if (!d.hold?.on) return write(off, data);
		load.heldWrites++;
		load.peakRequests = Math.max(load.peakRequests, ++requests);
		load.peakBytes = Math.max(load.peakBytes, bytes += n);
		load.peakViews = Math.max(load.peakViews, views += data.length);
		const done = () => { requests--; bytes -= n; views -= data.length; };
		try {
			const p = write(off, data);
			if (!d.hold.on) load.bytesAtRelease = bytes;
			if (p instanceof Promise) p.then(done, done);
			else done();
			return p;
		} catch (e) {
			done();
			throw e;
		}
	};
}
serveVm({
	...hooks,
	looks: [...hooks.looks ?? [], "review-hold", "review-requests", "review-close-state", "review-save-cost"],
	started(vm, restored) {
		hooks.started?.(vm, restored);
		if (measure) {
			const snapshot = vm.kernel.snapshot.bind(vm.kernel);
			vm.kernel.snapshot = o => { drop = o?.dropCaches; return snapshot(o); };
		}
		const parked = vm.onParked;
		vm.onParked = async () => {
			const value = await parked?.();
			if (closeGate && Atomics.compareExchange(closeGate, 0, 1, 2) === 1) {
				while (Atomics.load(closeGate, 0) === 2) await new Promise(r => setTimeout(r, 5));
			}
			return value;
		};
	},
	async openData(cfg, log) {
		closeGate = (cfg.extra as { reviewCloseGate?: Int32Array })?.reviewCloseGate;
		measure = !!(cfg.extra as { measureSave?: boolean })?.measureSave;
		if (measure) {
			const save = SnapFile.prototype.save;
			SnapFile.prototype.save = function(...args) {
				const p = save.apply(this, args);
				p.then(r => { stored = r; }, () => {});
				return p;
			};
		}
		disk = await hooks.openData!(cfg, log);
		if ((cfg.extra as { reviewRequests?: boolean })?.reviewRequests) count(disk);
		return disk;
	},
	async call(vm, op, arg) {
		if (op === "review-save-cost") return { drop, stored };
		if (op === "review-hold") return disk?.hold?.on;
		if (op === "review-requests") return { ...load, requests, bytes };
		if (op === "review-close-state") {
			const k = vm.kernel.kernel;
			return { frozen: vm.frozen, held: disk?.hold?.on, inflight: k.block.inflight, completed: k.block.done.length,
				inputBytes: k.input.reduce((n, b) => n + b.length, 0) - k.inputOffset, waitingSnapshot: !!k.snapshotWaiter };
		}
		return hooks.call(vm, op, arg);
	},
});
