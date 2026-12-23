// SPDX-License-Identifier: 0BSD
// The kernel's worker of the page, with two parts more that only the system
// tests use: a disk of packages, and a USB device that is plugged in.

import { BaseDisk, HttpBase } from "unkernel-sdk/core/block.ts";
import { FakeUsbBackend } from "unkernel-sdk/core/usb-fake.ts";
import { serveVm } from "../../mem/src/serve-vm.ts";
import type { HostDisk } from "../../mem/src/vm.ts";
import { hooks } from "../src/disks.ts";
import type { Extra } from "../src/site.ts";

let slot: number | null = null;

serveVm({
	...hooks,
	async moreDisks(cfg): Promise<HostDisk[]> {
		const { packages } = cfg.extra as Extra & { packages?: string };
		return packages ? [new BaseDisk(await HttpBase.open(packages, { log: () => {} })) as unknown as HostDisk] : [];
	},
	async call(vm, op) {
		const usb = (vm.kernel as unknown as { usb: { attach(b: unknown): Promise<number>; detach(n: number): Promise<void> } }).usb;
		if (op === "usb-plug") slot = await usb.attach(new FakeUsbBackend());
		else if (op === "usb-unplug") await usb.detach(slot!);
		else throw new Error(`no operation ${op}`);
	},
});
