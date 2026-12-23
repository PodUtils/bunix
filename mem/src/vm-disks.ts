// SPDX-License-Identifier: 0BSD
// The disks of a machine that this directory makes itself: the root image, and
// the OpfsDisk of the SDK with a stamp.

import type { BlockDevice, DiskSnapshotState } from "unkernel-sdk/core/block.ts";
import type { OpfsDisk } from "unkernel-sdk/core/opfs-disk.ts";
import type { CachedImage, ImageStats } from "./image.ts";

/** A cached image as a disk of the SDK. */
export function imageDisk(im: CachedImage, name = "image"): BlockDevice {
	const state = (): DiskSnapshotState => ({ name, identity: im.identity, gen: 0 });
	return {
		size: Math.floor(im.size / 512) * 512,
		readOnly: true,
		read: (off, views) => im.read(off, views),
		write: () => { throw new Error("the image is read-only"); },
		snapshotState: state,
		snapshotSeal: () => ({ state: state(), done: Promise.resolve() }),
	};
}

/** The numbers of all images as one. A guest that waits for one of them waits. */
export function sumOf([first, ...others]: ImageStats[]): ImageStats | null {
	if (!first) return null;
	const out = { ...first };
	for (const s of others) for (const k of Object.keys(s) as (keyof ImageStats)[]) out[k] = k === "stuckMs" || k === "lastMiss" ? Math.max(out[k], s[k]) : out[k] + s[k];
	return out;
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
