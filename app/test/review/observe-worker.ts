// SPDX-License-Identifier: 0BSD
// Use the normal terminal worker hooks. Give the test a read-only view of
// the hold so it can check input delivery without a timing threshold.
import { serveVm } from "../../../mem/src/serve-vm.ts";
import type { HostDisk } from "../../../mem/src/vm-config.ts";
import { machineHooks } from "../../src/disks.ts";

const hooks = machineHooks(() => close());
let disk: HostDisk | null = null;
const load = { writes: 0, peakRequests: 0, peakBytes: 0, peakViews: 0, bytesAtRelease: 0, oneBuffer: true };
let requests = 0, bytes = 0, views = 0, buffer: ArrayBufferLike | undefined;

function count(d: HostDisk) {
	const write = d.write.bind(d);
	d.write = (off, data) => {
		if (!d.hold?.on) return write(off, data);
		const n = data.reduce((sum, v) => sum + v.length, 0);
		for (const v of data) {
			buffer ??= v.buffer;
			load.oneBuffer &&= buffer === v.buffer;
		}
		load.writes++;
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
	async openData(cfg, log) {
		disk = await hooks.openData!(cfg, log);
		if ((cfg.extra as { reviewRequests?: boolean })?.reviewRequests) count(disk);
		return disk;
	},
	async call(vm, op, arg) {
		if (op === "review-hold") return disk?.hold?.on;
		if (op === "review-requests") return { ...load, requests, bytes };
		return hooks.call(vm, op, arg);
	},
});
