// SPDX-License-Identifier: 0BSD
// The disk as a device kind of unkernel. The worker entry of the kernel adds
// it to the kinds of the SDK:
//
//   extendDevices(webDevices, { disks: { seglog: seglogDisk } })
//
// and a page then asks for it with a plain object:
//
//   createKernel({ worker: true, disks: [{ kind: "seglog", path: "podos/main", size: 64 * 2 ** 30 }] })

import { ControlServer } from "./control.ts";
import { SegDevice, openDisk, type DiskSpec } from "./device.ts";
import { opfsFiles } from "./opfs.ts";
import { diskPath } from "./place.ts";

export interface SeglogSpec extends DiskSpec {
	kind: "seglog";
}

/** The part of the SDK's DeviceContext that this disk uses. */
interface Context {
	index: number;
	onDiskError?(index: number, err: unknown): void;
}

export async function seglogDisk({ kind: _, ...spec }: SeglogSpec, ctx: Context): Promise<SegDevice> {
	const control = new ControlServer(spec.path);
	try {
		const { disk } = await openDisk(opfsFiles((await diskPath(spec.path)).dir), spec, {
			onEvent: (e) => {
				control.onEvent(e);
				if (e.type === "error") ctx.onDiskError?.(ctx.index, e.error);
			},
		});
		const d = new SegDevice(disk, () => control.close());
		control.attach(d);
		return d;
	} catch (e) {
		control.close();
		throw e;
	}
}
