// SPDX-License-Identifier: 0BSD
// The entry of the kernel's worker.

import { CodedError } from "../../mem/src/codes.ts";
import { serveVm, type WorkerHooks } from "../../mem/src/serve-vm.ts";
import { machineHooks, type Extra } from "./disks.ts";

/** What the worker module of a desktop part exports (desktop/src/hooks.ts). */
type Devices = Required<Pick<WorkerHooks, "options" | "started" | "call">>;

// Another tab took the machine, because the page of this worker did not
// answer. Such a page also cannot end its worker, so the worker ends itself
// and gives the files back. For the guest this is a power cut.
const machine = machineHooks(() => close());
/** The screen, the input and the sound: only for a system with a desktop, so nobody else loads them. */
let devices: Devices | null = null;

serveVm({
	...machine,
	async openData(cfg, log) {
		const { desktop } = cfg.extra as Extra;
		// Before the disk is open. Without its devices the machine cannot start, and a saved one does not fit: try again later, and lose nothing.
		if (desktop) devices = (await import(desktop).catch((e: Error) => {
			throw new CodedError("content-missing", `the devices of the desktop: ${e.message}`);
		}) as { desktopHooks: Devices }).desktopHooks;
		return machine.openData!(cfg, log);
	},
	// The folders of the PC and the desktop have devices of their own.
	options: (cfg, restored, saved) => ({ ...machine.options!(cfg, restored, saved), ...devices?.options(cfg, restored, saved) }),
	started: (vm, restored) => {
		machine.started!(vm, restored);
		devices?.started(vm, restored);
	},
	// The page connects its screen at each visit, before anybody has touched it.
	looks: [...machine.looks ?? [], "desktop"],
	call: (vm, op, arg) => (op === "desktop" && devices ? devices.call(vm, op, arg) : machine.call(vm, op, arg)),
});
