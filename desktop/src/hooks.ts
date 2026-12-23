// SPDX-License-Identifier: 0BSD
// What the kernel's worker needs for the desktop: join these with the other
// hooks of the page (VmHooks of mem/).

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
