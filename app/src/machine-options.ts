// SPDX-License-Identifier: 0BSD
// What a machine of a release is, in the words of mem/ (MachineOptions).

import { labelOf } from "../../disk/src/machine.ts";
import { faultOf } from "../../mem/src/codes.ts";
import type { MachineOptions } from "../../mem/src/machine.ts";
import { BUCKET, imageDir, type Content } from "./content.ts";
import type { Extra } from "./disks.ts";
import { diskRef, ramPath, type MachineRecord } from "./machines.ts";
import { base64Bytes, contentPath, part, type Ability, type Release, type System } from "./release.ts";
import type { SessionOptions } from "./session.ts";
import type { StorageOrder } from "./storage.ts";

export interface MachineFacts {
	o: SessionOptions;
	record: MachineRecord;
	release: Release;
	memoryMiB: number;
	/** The page made the machine now, and it has no disk yet. */
	fresh: boolean;
	net: Worker;
	module: WebAssembly.Module;
	codec: ArrayBuffer;
	storage?: StorageOrder;
}

export function machineOptions({ o, record: r, release, memoryMiB, fresh, net, module, codec, storage }: MachineFacts): MachineOptions {
	const p = release.systems[r.system]!, image = part(release, p.image), usual = memoryMiB === p.memoryMiB && !o.cold, can = (a: Ability) => p.abilities.includes(a);
	const extra: Extra = {
		machine: r.id, fresh, diskBytes: (r.storage?.diskGiB ?? r.diskGiB ?? p.diskGiB) * 2 ** 30, image, storage,
		golden: usual && p.golden ? part(release, p.golden) : null, places: o.content.places,
		desktop: p.desktop ? new URL(contentPath(p.desktop.part, p.desktop.worker), o.page).href : null, ...o.extra,
	};
	return {
		module, codec, kernelId: p.kernel, abi: p.restoreAbi, dir: ramPath(r.id), bucket: BUCKET, mac: r.mac, extra, savesStopped: can("save-stopped"), agent: { file: p.agent.path, args: ["serve"] },
		base: new URL(contentPath(p.runtime, ""), o.page).href, netWorker: net,
		image: { sha256: image.digest, size: image.bytes, dir: imageDir(image.tree ?? image.digest), hashes: image.chunks ? base64Bytes(image.chunks) : null, trace: o.trace },
		data: { name: labelOf(diskRef(r.id)) },
		boot: { memoryMiB, cpus: p.cpus, codeCacheMiB: 9, cmdline: p.cmdline },
		view: o.host.view, makeWorker: o.host.makeWorker, pageState: o.pageState,
		// The session saves the machine, because the guest must hear of each save.
		policy: false,
		// Not only no golden machine, but also no save: it can be one of a Linux that was just turning off.
		...(o.cold ? { fresh: true } : {}), ...o.machine,
	};
}

/** The translated code of a system that fits its kernel. What does not come is left out. */
export async function loadPacks(content: Content, release: Release, p: System, log: (line: string) => void): Promise<WebAssembly.Module[]> {
	const fits = p.packs.map((d) => part(release, d)).filter((x) => x.abi === p.packAbi);
	if (fits.length < p.packs.length) log(`packs for another kernel are left out: ${p.packs.length - fits.length}`);
	const all = await Promise.allSettled(fits.map((x) => content.wasm(x)));
	return all.flatMap((r) => (r.status === "fulfilled" ? [r.value] : (log(`a pack is left out: ${faultOf(r.reason).detail}`), [])));
}
