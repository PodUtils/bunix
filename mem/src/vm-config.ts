// SPDX-License-Identifier: 0BSD
// The words between the page, its hooks and the kernel's worker (vm.ts).

import type { CreateKernelOptions } from "unkernel-sdk/core/instance.ts";
import type { BlockDevice } from "unkernel-sdk/core/block.ts";
import type { OpfsDisk } from "unkernel-sdk/core/opfs-disk.ts";
import type { GuestMem } from "./agent.ts";
import type { Differs, GuardedDisk, MachineNow, MachineSource, PageState } from "./guard.ts";
import type { ImageSource, ImageStats } from "./image.ts";
import type { LoadStats, SaveStats } from "./snapfile.ts";
import type { Vm } from "./vm.ts";

/** A disk that is only read, in chunks that a server has. */
export interface ImageConfig {
	sha256: string;
	size: number;
	/** The directory of its chunks. Machines with the same image share it. */
	dir: string;
	/** Hashes of the chunks, from the publisher (image.ts). */
	hashes?: Uint8Array | null;
	/** Where it is, if VmHooks.imageSource does not say it. */
	url?: string;
	ramMiB?: number;
	idleMs?: number;
	/** Keep a list of all reads (CachedImage.trace). */
	trace?: boolean;
}

/** Plain data: the page posts it to the worker. */
export interface VmConfig {
	/** The compiled kernel. The page compiles it once for all workers. */
	module: WebAssembly.Module;
	/** Names the kernel build, for the snapshot. */
	kernelId: string;
	/** Names the form of the saved host state and the set of devices, for the snapshot (guard.ts). */
	abi: string;
	/** The bytes of codec.wasm. */
	codec: ArrayBuffer;
	/** The directory of the snapshot of this machine. */
	dir: string;
	/** The storage bucket of all directories here. Default: the root of the origin. */
	bucket?: string;
	/** The root image. */
	image?: ImageConfig;
	/** More disks that are only read, after the writable one. The guest finds each one by its label. */
	layers?: ImageConfig[];
	/** A layer that is not whole gets no new byte for this time (ms): then the start ends with "layer-missing". Infinity: it waits. */
	layerMs?: number;
	/** The writable disk. */
	data?: { name: string; sizeMiB?: number };
	mac?: string;
	/** Options that go to createKernel as they are. */
	boot: Pick<CreateKernelOptions, "memoryMiB" | "zram" | "zswap" | "codeCacheMiB" | "cpus" | "cmdline" | "usb" | "consoleSize">;
	/** Drop the page cache when it is larger than this (0: never). */
	guestCacheMiB?: number;
	/** Ignore and delete the snapshot. */
	fresh?: boolean;
	/** Do not ask VmHooks.source: its machine could not be loaded. */
	noSource?: boolean;
	/** Fetch the rest of the images, also in this worker (Machine.fetchRest). */
	rest?: boolean;
	/** The program of the guest that stays and answers (agent.ts). */
	agent: { file: string; args: string[] };
	/** The kernel can save a stopped program (podos patch linux/0005): do not refuse it. */
	savesStopped?: boolean;
	/** Code of the guest that was translated ahead of time (aot/), for a kernel and an SDK that take it. */
	packs?: WebAssembly.Module[];
	/** Plain data for the hooks of the worker. */
	extra?: unknown;
}

/** A disk that the worker's own code opened. */
export interface HostDisk extends BlockDevice {
	/** Bytes that the disk takes in the storage of the browser. */
	readonly storedBytes?: number;
	/** File lengths, including reserved space. */
	driveFileBytes?(): number;
	/** Changes can wait, so that the save that the guest came from stays good (disk/src/hold.ts). */
	readonly hold?: { readonly on: boolean; readonly waits: boolean; begin(): void; end(): void; locked: boolean };
	close?(): void;
}

/** What another entry of the worker can put in place of the parts here (serve-vm.ts). */
export interface VmHooks {
	/** Open the writable disk. Default: the OpfsDisk of the SDK. The disk must obey GuardedDisk. */
	openData?(cfg: VmConfig, log: (m: string) => void): Promise<HostDisk>;
	/** More devices and other options of createKernel. They must be the same at each start, because a snapshot fits only the same devices. */
	options?(cfg: VmConfig, restored: boolean, saved?: unknown): Partial<CreateKernelOptions>;
	/** Asked just before a guest goes on from a save: do its first changes of the disk wait (Vm.use)? */
	holds?(): boolean;
	/** The kernel runs: it was booted or restored. */
	started?(vm: Vm, restored: boolean): void;
	/** Disks after the writable one. */
	moreDisks?(cfg: VmConfig, log: (m: string) => void): Promise<HostDisk[]>;
	/** A layer lacks something, and this much of it is here: in bytes, at each change. */
	layer?(sha256: string, done: number, all: number): void;
	/** Where the bytes of the image (0) and of each layer (1 and more) come from. Default: one file at ImageConfig.url. */
	imageSource?(cfg: VmConfig, which: number): ImageSource;
	/** Asked when the snapshot file does not match. The answer goes through the same rule. */
	source?(cfg: VmConfig, now: MachineNow): Promise<MachineSource | null>;
}

export interface BootReport {
	/** "source": the memory came from VmHooks.source. */
	how: "resumed" | "booted" | "source";
	/** Why the snapshot was not used. */
	why?: Differs;
	ms: number;
	/** The parts: files open, disks open, kernel ready. */
	openMs: number;
	load?: LoadStats;
	savedAt?: number;
	/** After a resume: the page at the time of the save. */
	page?: PageState;
}

/** What a parked guest goes on for: input of the user or an order of the page, or a frame from the network. */
export type WakeReason = "event" | "network";

export interface FreezeOptions {
	/** The guest goes on by itself when something needs it, also during the save (Vm.onWake). It is refused if the user has a job, or if nobody knows that. */
	park?: boolean;
	/** The caller knows that no job of the user runs. */
	noJobs?: boolean;
	/** Save the page cache of the guest too. */
	keepCaches?: boolean;
	page?: () => PageState;
	/** There is little time (SnapFile, SaveOptions). */
	quick?: boolean;
	/** The changes that wait go on waiting (disk/src/hold.ts). So the save before this one stays good, also when this one does not come to its end. */
	held?: boolean;
}

export interface FreezeReport extends SaveStats {
	/** The time from the call to the moment the guest was parked. */
	parkMs: number;
	tries: number;
}

export interface VmStats {
	guest: GuestMem | null;
	/**
	 * Bytes of guest memory that the renderer holds, and that a compacted
	 * machine needs. Both are estimates from the guest's counters: the first
	 * is the largest use since the boot or resume, because a page that was
	 * used once stays; the second is the use now without the page cache. A
	 * guest that does not answer has the same number in both.
	 */
	peakUsed: number;
	needed: number;
	wasmBytes: number;
	/** The image and its layers as one. */
	image: ImageStats | null;
	/** Bytes that the data disk has in files. */
	dataBytes: number;
	/** Bytes in the writable disk, system image and memory snapshots. */
	driveBytes: number;
	/** The part of the last second in which the guest ran, 0 to 1. */
	busy: number;
	/** performance.timeOrigin based time since when the guest has been quiet, or null. */
	quietSince: number | null;
	/** Start of sustained network traffic after the guest agent answered. */
	networkSince: number | null;
	sessions: number;
	frames: number;
	jitBytes: number;
	/** The snapshot file still matches the disks: a new start would resume from it. */
	saved: boolean;
	/** The guest stands still, and the last save has all of it. */
	fresh: boolean;
	/** Programs of the user that must not stop (GuestAgent.jobs). Null: this guest cannot say it. Undefined: ask a moment later. */
	jobs: string[] | null | undefined;
	/** The whole image and all layers are here, so Linux needs no server for them. */
	offline: boolean;
}
