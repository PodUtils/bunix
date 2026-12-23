// SPDX-License-Identifier: 0BSD
// The "before" of the measurements: the SDK as it is, in a worker, with its
// own HTTP image (HttpBase) and its own OPFS data disk.
import { createKernelOn } from "unkernel-sdk/core/create-kernel.ts";
import type { KernelInstance } from "unkernel-sdk/core/instance.ts";
import { webDevices } from "unkernel-sdk/web/devices.ts";

interface Boot {
	module: WebAssembly.Module;
	image: string;
	boot: object;
	sizeMiB: number;
}
let vm: Promise<KernelInstance>;
const post = (m: unknown) => (globalThis as unknown as { postMessage(m: unknown): void }).postMessage(m);

(globalThis as unknown as { onmessage: (e: MessageEvent) => void }).onmessage = async ({ data }) => {
	if (data.boot) {
		const b = data as Boot;
		vm = createKernelOn({
			defaultKernel: () => b.module, devices: webDevices,
			distroSpec: (src) => ({ kind: "http", url: String(src), readOnly: true }),
		}, {
			...b.boot, kernel: b.module, distro: b.image, vsock: true, log: (m) => post({ log: m }),
			disks: [{ kind: "data", backend: "opfs", template: "bundled", mode: "persistent", name: "upstream-data", size: b.sizeMiB * 1048576 } as never],
		}) as Promise<KernelInstance>;
		vm.then((k) => {
			k.onOutput((o) => post({ out: o }));
			post({ up: true });
		}, (e) => post({ failed: String(e) }));
	} else if (data.exec) {
		const r = await (await vm).exec("/bin/sh", ["-c", data.exec], { user: "root" }).catch((e) => ({ error: String(e) }));
		post({ id: data.id, r });
	}
};
