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

serveVm({
	...desktopHooks,
	options(...args) {
		const [cfg] = args;
		const { profile, record } = cfg.extra as { profile?: boolean; record?: boolean };
		// To record the code for a pack (web/aot), only the interpreter runs.
		return { ...desktopHooks.options(...args), profile, ...(record ? { jit: false, packs: { record: true } } : {}) };
	},
	async openData(cfg) {
		const { dir } = await diskDir({ machine: MACHINE, disk: NAME }, { create: true }), disk = await SegDisk.open(opfsFiles(dir), { name: NAME, machine: MACHINE, create: true });
		if (!disk.complete) await formatFromTemplate(disk, cfg.module, { size: (cfg.extra as { diskBytes: number }).diskBytes, machine: MACHINE, identity: "lab" });
		return new SegDevice(disk);
	},
	call: async (vm, op, arg) => {
		if (op === "profile") return vm.kernel.profile();
		if (op === "packs") return JSON.stringify((vm.kernel.stats() as { packs?: unknown }).packs ?? null);
		if (op !== "idle") return desktopHooks.call(vm, op, arg);
		// The time in which the guest had nothing to do, and the time now.
		const s = vm.kernel.kernel.stats, now = performance.now();
		return { idle: s.idleMs + (s.idleFrom ? now - s.idleFrom : 0), now };
	},
});
