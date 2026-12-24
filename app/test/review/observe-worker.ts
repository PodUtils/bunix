// SPDX-License-Identifier: 0BSD
// Use the normal terminal worker hooks. Give the test a read-only view of
// the hold so it can check input delivery without a timing threshold.
import { serveVm } from "../../../mem/src/serve-vm.ts";
import type { HostDisk } from "../../../mem/src/vm-config.ts";
import { machineHooks } from "../../src/disks.ts";

const hooks = machineHooks(() => close());
let disk: HostDisk | null = null;
serveVm({
	...hooks,
	async openData(cfg, log) {
		return disk = await hooks.openData!(cfg, log);
	},
	async call(vm, op, arg) {
		if (op === "review-hold") return disk?.hold?.on;
		return hooks.call(vm, op, arg);
	},
});
