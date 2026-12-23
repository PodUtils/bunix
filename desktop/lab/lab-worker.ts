// SPDX-License-Identifier: 0BSD
// The kernel's worker of the test page: the real disk, the plain image.

import { hooks } from "../../app/src/disks.ts";
import { serveVm } from "../../mem/src/serve-vm.ts";
import { desktopHooks } from "../src/hooks.ts";

serveVm({
	openData: hooks.openData, ...desktopHooks,
	options: (cfg) => ({ ...desktopHooks.options(cfg), profile: (cfg.extra as { profile?: boolean }).profile }),
	call: async (vm, op, arg) => {
		if (op === "profile") return vm.kernel.profile();
		if (op !== "idle") return desktopHooks.call(vm, op, arg);
		// The time in which the guest had nothing to do, and the time now.
		const s = vm.kernel.kernel.stats, now = performance.now();
		return { idle: s.idleMs + (s.idleFrom ? now - s.idleFrom : 0), now };
	},
});
