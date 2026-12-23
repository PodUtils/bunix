// SPDX-License-Identifier: 0BSD
// The other CPUs of an SMP guest, each in a nested worker. The SDK's own
// starter depends on its bundler, so this one names the file of this build.

import type { CpuEndpoint, CpuInit, CpuMessage } from "unkernel-sdk/core/cpu.ts";
import { webCpuBlock } from "unkernel-sdk/web/cpu.ts";

export const whyNoCpus = () => webCpuBlock();

export function spawnCpu(init: CpuInit): CpuEndpoint {
	const w = new Worker(new URL("./cpu-worker.js", import.meta.url), { type: "module", name: `cpu${init.cpu}` });
	w.postMessage(init);
	return {
		listen(h) {
			w.addEventListener("message", (e: MessageEvent<CpuMessage>) => h.message(e.data));
			w.addEventListener("messageerror", () => h.error(new Error(`a message of CPU ${init.cpu} could not be read`)));
			w.addEventListener("error", (e) => {
				e.preventDefault();
				h.error(new Error(e.message || `the worker of CPU ${init.cpu} did not start`));
			});
		},
		terminate: () => w.terminate(),
	};
}
