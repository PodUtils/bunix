// SPDX-License-Identifier: 0BSD
// What the kernel's worker needs for the desktop. The worker of app/ loads
// this file as a module of its own, for a system with a desktop only, and
// joins it with its other hooks (VmHooks of mem/).

import type { WorkerHooks } from "../../mem/src/serve-vm.ts";
import { DesktopDevices } from "./worker.ts";

const devices = new DesktopDevices();

export const desktopHooks: Required<Pick<WorkerHooks, "options" | "started" | "call">> = {
	options: () => devices.options(),
	started: (vm) => devices.attach(vm.kernel),
	/** Machine.ask("desktop", port, [port]) */
	call: async (_vm, op, arg) => {
		if (op !== "desktop") throw new Error(`unknown call ${op}`);
		devices.connect(arg as MessagePort);
	},
};
