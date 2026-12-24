// SPDX-License-Identifier: 0BSD
// The disks of a machine that this directory makes itself: the root image, and
// the OpfsDisk of the SDK with a stamp.

import type { BlockDevice, DiskSnapshotState } from "unkernel-sdk/core/block.ts";
import type { OpfsDisk } from "unkernel-sdk/core/opfs-disk.ts";
import type { Codec } from "./codec.ts";
import { opfsDir } from "./files.ts";
import { CachedImage, httpSource, type ImageStats } from "./image.ts";
import type { VmConfig, VmHooks } from "./vm-config.ts";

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

/** Open the image and its layers. Each one has its own place on the drive, and other machines can share it. */
export async function openImages(cfg: VmConfig, hooks: VmHooks, codec: Codec, log: (m: string) => void): Promise<CachedImage[]> {
	const images = await Promise.all((cfg.image ? [cfg.image, ...cfg.layers ?? []] : []).map(async (x, i) => {
		const im = await CachedImage.open({
			id: { sha256: x.sha256, size: x.size }, hashes: x.hashes, source: hooks.imageSource?.(cfg, i) ?? httpSource(x.url!), dir: await opfsDir(x.dir, cfg.bucket), codec,
			ramBytes: (x.ramMiB ?? 16) * 2 ** 20, idleMs: x.idleMs, log,
		});
		if (x.trace) im.trace = [];
		return im;
	}));
	// A layer that is not there would be a disk that fails later: the guest would start without it, and without the programs of the user.
	await Promise.all(images.slice(1).map((im) => im.read(0, [new Uint8Array(4096)])));
	return images;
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
