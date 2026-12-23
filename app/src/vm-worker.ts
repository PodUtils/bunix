// SPDX-License-Identifier: 0BSD
// The entry of the kernel's worker.

import { serveVm } from "../../mem/src/serve-vm.ts";
import { CHANNEL } from "./claim.ts";
import { hooks } from "./disks.ts";

serveVm(hooks);

// Another tab took the machine, because the page of this worker did not
// answer. Such a page also cannot end its worker, so the worker ends itself
// and gives the files back. For the guest this is a power cut.
new BroadcastChannel(CHANNEL).onmessage = ({ data }: MessageEvent<{ t: string }>) => {
	if (data.t === "force") close();
};
