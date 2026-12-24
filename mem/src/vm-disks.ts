// SPDX-License-Identifier: 0BSD
// The disks of a machine that this directory makes itself: the root image, and
// the OpfsDisk of the SDK with a stamp.

import type { BlockDevice, DiskSnapshotState } from "unkernel-sdk/core/block.ts";
import type { OpfsDisk } from "unkernel-sdk/core/opfs-disk.ts";
import { bundledBoot } from "unkernel-sdk/core/kernel.ts";
import { openDataDisk } from "unkernel-sdk/web/disk.ts";
import type { CachedImage } from "./image.ts";
import type { HostDisk, VmConfig } from "./vm-config.ts";

/** The cached image as a disk of the SDK. */
export function imageDisk(im: CachedImage): BlockDevice {
	const state = (): DiskSnapshotState => ({ name: "image", identity: im.identity, gen: 0 });
	return {
		size: Math.floor(im.size / 512) * 512,
		readOnly: true,
		read: (off, views) => im.read(off, views),
		write: () => { throw new Error("the image is read-only"); },
		snapshotState: state,
		snapshotSeal: () => ({ state: state(), done: Promise.resolve() }),
	};
}

/**
 * The names of an OpfsDisk's files are not crash-durable, so a power loss can
 * lose a whole file that the header does not miss. The stored size is in the
 * stamp, so that such a disk does not match its snapshot.
 */
export function withStamp(d: OpfsDisk): OpfsDisk {
	const state = d.snapshotState.bind(d);
	d.snapshotState = () => ({ ...state(), stamp: `bytes=${d.storedBytes}` });
	return d;
}

/** The writable disk of the SDK, for a worker whose hooks bring none. */
export function sdkDisk(c: VmConfig, log: (m: string) => void): Promise<HostDisk> {
	return openDataDisk({ backend: "opfs", template: bundledBoot(c.module).datadisk!, name: c.data!.name, size: (c.data!.sizeMiB ?? 0) * 1048576 || undefined, log }).then(withStamp);
}
