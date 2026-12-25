// SPDX-License-Identifier: 0BSD
// Check the flat data disk before Linux can replay its journal.
import { SegDevice } from "../../../disk/src/device.ts";
import { BLOCK, CLUSTER, popcount } from "../../../disk/src/format.ts";
import { gather } from "../../../disk/src/moment.ts";
import { Vm } from "../../src/vm.ts";

async function savedByte(device: SegDevice, generation: number, at: number) {
	const map = device.disk.store.retained.get(generation);
	if (!map) throw new Error("the reopened disk lost a retained map");
	const c = Math.floor(at / CLUSTER), b = Math.floor(at % CLUSTER / BLOCK);
	for (const entry of map.parts()) {
		if (entry.c > c) break;
		if (entry.c !== c) continue;
		const buf = new Uint8Array(CLUSTER);
		const mask = await gather(device.disk, c, entry.parts, buf);
		if (mask & 1 << b) return buf[popcount(mask & ((1 << b) - 1)) * BLOCK + at % BLOCK]!;
		break;
	}
	return 0;
}

export function checkReopenedByte() {
	const start = Vm.start;
	Vm.start = async function (cfg, port, log, output, hooks = {}) {
		const open = hooks.openData;
		if (!open) throw new Error("the data disk opener is missing");
		return start.call(Vm, cfg, port, log, output, { ...hooks, async openData(...args) {
			const device = await open(...args);
			try {
				const response = await fetch("/tools/flushed-byte", { cache: "no-store" });
				if (!response.ok) throw new Error("the sealed byte observation is missing");
				const witness = await response.json();
				if (!witness) return device;
				const { disk, at, oldGen, newGen } = witness;
				if (!(device instanceof SegDevice) || disk !== (cfg.image ? 1 : 0)) throw new Error("expected the flat data disk");
				const live = new Uint8Array(1);
				await device.read(at, [live]);
				const old = await savedByte(device, oldGen, at), sealed = await savedByte(device, newGen, at);
				const result = await fetch("/tools/flushed-byte", { method: "POST", headers: {
					"x-maps-differ": String(old !== sealed), "x-live-matches": String(live[0] === sealed),
				} });
				if (!result.ok) throw new Error("the test did not receive the disk comparison");
				return device;
			} catch (error) { device.close?.(); throw error; }
		} });
	};
}
