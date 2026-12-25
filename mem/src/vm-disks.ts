// SPDX-License-Identifier: 0BSD
// The disks of a machine that this directory makes itself: the root image, and
// the OpfsDisk of the SDK with a stamp.

import type { BlockDevice, DiskSnapshotState } from "unkernel-sdk/core/block.ts";
import type { OpfsDisk } from "unkernel-sdk/core/opfs-disk.ts";
import { bundledBoot } from "unkernel-sdk/core/kernel.ts";
import { openDataDisk } from "unkernel-sdk/web/disk.ts";
import { CHUNK } from "./chunkstore.ts";
import { CodedError } from "./codes.ts";
import type { Codec } from "./codec.ts";
import { opfsDir } from "./files.ts";
import { CachedImage, httpSource, type ImageStats } from "./image.ts";
import { fetchRest } from "./prefetch.ts";
import type { HostDisk, VmConfig, VmHooks } from "./vm-config.ts";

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

/** The limit of VmConfig.layerMs, and without a line. */
const LAYER_MS = 20_000, OFFLINE_MS = 3000;

/**
 * Get what a layer lacks. True: the drive has all of it, and each chunk was
 * compared with its hash. The programs of a layer would fail one by one if a
 * part of it did not come, so a start waits here, and not in the guest.
 */
async function whole(im: CachedImage, ms: number, on: (done: number) => void): Promise<boolean> {
	if (im.store.complete) return true;
	const stop = new AbortController();
	let had = -1, at = performance.now();
	const limit = () => (ms !== Infinity && navigator.onLine === false ? Math.min(ms, OFFLINE_MS) : ms);
	const look = setInterval(() => {
		const n = im.store.count, now = performance.now();
		if (n !== had) {
			[had, at] = [n, now];
			on(Math.min(im.size, n * CHUNK));
		} else if (now - at > limit()) stop.abort();
	}, Math.min(250, ms / 4));
	try {
		return await fetchRest(im, () => true, stop.signal, () => false, 0);
	} finally {
		clearInterval(look);
	}
}

/** Open the image and its layers. Each one has its own place on the drive, and other machines can share it. The parts of the image come while Linux runs; a layer is whole, or nothing starts. */
export async function openImages(cfg: VmConfig, hooks: VmHooks, codec: Codec, log: (m: string) => void): Promise<CachedImage[]> {
	const opened = await Promise.allSettled((cfg.image ? [cfg.image, ...cfg.layers ?? []] : []).map(async (x, i) => {
		const im = await CachedImage.open({
			id: { sha256: x.sha256, size: x.size }, hashes: x.hashes, source: hooks.imageSource?.(cfg, i) ?? httpSource(x.url!), dir: await opfsDir(x.dir, cfg.bucket), codec,
			ramBytes: (x.ramMiB ?? 16) * 2 ** 20, idleMs: x.idleMs, log,
		});
		if (x.trace) im.trace = [];
		return im;
	}));
	const images = opened.flatMap((x) => (x.status === "fulfilled" ? [x.value] : []));
	try {
		for (const x of opened) if (x.status === "rejected") throw x.reason;
		const layers = images.slice(1), good = await Promise.all(layers.map((im) => whole(im, cfg.layerMs ?? LAYER_MS, (done) => hooks.layer?.(im.store.id!.sha256, done, im.size)))), lost = layers.filter((_, i) => !good[i]);
		if (lost.length) throw new CodedError("layer-missing", lost.map((im) => im.store.id!.sha256).join(" "));
		return images;
	} catch (e) {
		for (const im of images) im.close();
		throw e;
	}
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

/** The writable disk of the SDK, for a worker whose hooks bring none. */
export function sdkDisk(c: VmConfig, log: (m: string) => void): Promise<HostDisk> {
	return openDataDisk({ backend: "opfs", template: bundledBoot(c.module).datadisk!, name: c.data!.name, size: (c.data!.sizeMiB ?? 0) * 1048576 || undefined, log }).then(withStamp);
}
