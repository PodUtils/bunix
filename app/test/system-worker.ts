// SPDX-License-Identifier: 0BSD
// The kernel's worker of the page, with two parts more that only the system
// tests use: a disk of packages, and a USB device that is plugged in.

import { BaseDisk, HttpBase } from "unkernel-sdk/core/block.ts";
import { FakeUsbBackend } from "unkernel-sdk/core/usb-fake.ts";
import { serveVm } from "../../mem/src/serve-vm.ts";
import type { HostDisk } from "../../mem/src/vm.ts";
import { machineHooks, type Extra } from "../src/disks.ts";

let slot: number | null = null;

const hooks = machineHooks();
serveVm({
	...hooks,
	async moreDisks(cfg): Promise<HostDisk[]> {
		const { packages } = cfg.extra as Extra & { packages?: string };
		return packages ? [new BaseDisk(await HttpBase.open(packages, { log: () => {} })) as unknown as HostDisk] : [];
	},
	async call(vm, op, arg) {
		const usb = (vm.kernel as unknown as { usb: { attach(b: unknown): Promise<number>; detach(n: number): Promise<void> } }).usb;
		if (op === "usb-plug") slot = await usb.attach(new FakeUsbBackend());
		else if (op === "usb-unplug") await usb.detach(slot!);
		else await hooks.call(vm, op, arg);
	},
});
