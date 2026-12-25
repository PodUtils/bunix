// SPDX-License-Identifier: 0BSD
import { SegDevice } from "../../../disk/src/device.ts";
import { sizeOf } from "../../../disk/src/views.ts";
import { BlockHost } from "unkernel-sdk/core/block.ts";
import { FlushedRanges } from "./flushed-ranges.ts";

/** Count a flush only when the guest driver receives its successful reply. */
export function traceFlushedRanges() {
	const byDisk = new WeakMap<SegDevice, FlushedRanges>();
	function ranges(disk: SegDevice) {
		let r = byDisk.get(disk);
		if (!r) byDisk.set(disk, r = new FlushedRanges());
		return r;
	}
	// The pinned kwblk request has the device at 0, operation at 4 and status at 28.
	const imports = BlockHost.prototype.imports;
	BlockHost.prototype.imports = function () {
		const api = imports.call(this);
		const submit = api.wasm_driver_block_submit as (ptr: bigint) => number;
		const reap = api.wasm_driver_block_reap as () => bigint;
		const pending = new Map<bigint, () => void>();
		api.wasm_driver_block_submit = (ptr: bigint) => {
			const p = Number(ptr), view = this.k.dv();
			const disk = this.disks[view.getUint32(p, true)];
			if (view.getUint32(p + 4, true) !== 2 || !(disk instanceof SegDevice)) return submit(ptr);
			const r = ranges(disk), start = r.beginFlush(), status = submit(ptr);
			if (status === 0) r.flushed(start);
			if (status === 1) pending.set(ptr, () => r.flushed(start));
			return status;
		};
		api.wasm_driver_block_reap = () => {
			const ptr = reap(), ack = pending.get(ptr);
			if (ack) {
				pending.delete(ptr);
				if (this.k.dv().getInt32(Number(ptr) + 28, true) === 0) ack();
			}
			return ptr;
		};
		return api;
	};
	const d = SegDevice.prototype, { write, discard, writeZeroes } = d;
	function change(disk: SegDevice, off: number, len: number, submit: () => void | Promise<void>) {
		const r = ranges(disk);
		r.change(off, len);
		try {
			const done = submit();
			if (done) return done.finally(() => r.settled());
		} catch (error) {
			r.settled();
			throw error;
		}
		r.settled();
	}
	d.write = function (off, views) { return change(this, off, sizeOf(views), () => write.call(this, off, views)); };
	d.discard = function (off, len) { return change(this, off, len, () => discard.call(this, off, len)); };
	d.writeZeroes = function (off, len) { return change(this, off, len, () => writeZeroes.call(this, off, len)); };
	return (disk: SegDevice, at: number) => ranges(disk).covers(at);
}
