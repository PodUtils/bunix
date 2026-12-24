// SPDX-License-Identifier: 0BSD
// The kernel's worker of the test page: the real disk, the plain image.

import { formatFromTemplate } from "../../app/src/template.ts";
import { SegDevice } from "../../disk/src/device.ts";
import { SegDisk } from "../../disk/src/disk.ts";
import { opfsFiles } from "../../disk/src/opfs.ts";
import { diskDir } from "../../disk/src/place.ts";
import { serveVm } from "../../mem/src/serve-vm.ts";
import { desktopHooks } from "../src/hooks.ts";

const MACHINE = "lab", NAME = "root";

/** Times on the way of a key: when the worker gave it to the guest, and each flush of a display. */
const trace: [at: number, what: string][] = [], now = () => performance.timeOrigin + performance.now();

serveVm({
	...desktopHooks,
	started(vm) {
		desktopHooks.started(vm);
		const { gpu, evdev } = vm.kernel.kernel, flush = gpu?.onFlush, key = evdev.key.bind(evdev);
		if (gpu) gpu.onFlush = (r, n) => {
			if (trace.length < 5000) trace.push([now(), `flush ${n} ${r.x},${r.y} ${r.width}x${r.height}`]);
			flush?.(r, n);
		};
		const scroll = evdev.tabletScroll.bind(evdev);
		evdev.tabletScroll = (up, right) => {
			const taken = scroll(up, right);
			if (trace.length < 5000) trace.push([now(), `scroll ${up} ${right}${taken ? "" : " dropped"}`]);
			return taken;
		};
		evdev.key = (code, down) => {
			if (trace.length < 5000) trace.push([now(), `key ${code} ${down ? "down" : "up"}`]);
			return key(code, down);
		};
	},
	options(cfg) {
		const { profile, record } = cfg.extra as { profile?: boolean; record?: boolean };
		// To record the code for a pack (web/aot), only the interpreter runs.
		return { ...desktopHooks.options(cfg), profile, ...(record ? { jit: false, packs: { record: true } } : {}) };
	},
	async openData(cfg) {
		const { dir } = await diskDir({ machine: MACHINE, disk: NAME }, { create: true }), disk = await SegDisk.open(opfsFiles(dir), { name: NAME, machine: MACHINE, create: true });
		if (!disk.complete) await formatFromTemplate(disk, cfg.module, { size: (cfg.extra as { diskBytes: number }).diskBytes, machine: MACHINE, identity: "lab" });
		return new SegDevice(disk);
	},
	call: async (vm, op, arg) => {
		if (op === "keytrace") return trace.splice(0);
		if (op === "profile") return vm.kernel.profile();
		if (op === "packs") return JSON.stringify((vm.kernel.stats() as { packs?: unknown }).packs ?? null);
		if (op !== "idle") return desktopHooks.call(vm, op, arg);
		// The time in which the guest had nothing to do, and the time now.
		const s = vm.kernel.kernel.stats, now = performance.now();
		return { idle: s.idleMs + (s.idleFrom ? now - s.idleFrom : 0), now };
	},
});
