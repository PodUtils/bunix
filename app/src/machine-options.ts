// SPDX-License-Identifier: 0BSD
// What a machine of a release is, in the words of mem/ (MachineOptions).

import { abiOf } from "../systems/layers.ts";
import { labelOf } from "../../disk/src/machine.ts";
import { faultOf } from "../../mem/src/codes.ts";
import type { Machine, MachineOptions } from "../../mem/src/machine.ts";
import { BUCKET, imageDir, type Content } from "./content.ts";
import type { Extra } from "./disks.ts";
import { diskRef, ramPath, type MachineRecord } from "./machines.ts";
import { base64Bytes, contentPath, part, type Ability, type Digest, type Named, type Release, type System } from "./release.ts";
import type { Road } from "./net-worker.ts";
import { relayChoice } from "./relay-setting.ts";
import type { SessionOptions } from "./session.ts";
import { openWithout, type Opened } from "./without.ts";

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
	/** Layers that are not whole: this start goes without them. */
	without: Digest[];
}

function machineOptions({ o, record: r, release, memoryMiB, fresh, net, module, codec, without }: MachineFacts): MachineOptions {
	const p = release.systems[r.system]!, image = part(release, p.image), usual = memoryMiB === p.memoryMiB && !o.cold, can = (a: Ability) => p.abilities.includes(a);
	const layers = (p.layers ?? []).map((d) => part(release, d)), whole = layers.filter((l) => !without.includes(l.digest));
	const imageConfig = (x: Named) => ({ sha256: x.digest, size: x.bytes, dir: imageDir(x.tree ?? x.digest), hashes: x.chunks ? base64Bytes(x.chunks) : null });
	const extra: Extra = {
		machine: r.id, fresh, diskBytes: (r.diskGiB ?? p.diskGiB) * 2 ** 30, image, ...(layers.length ? { layers } : {}), ...(without.length ? { without } : {}),
		golden: usual && p.golden && !without.length ? part(release, p.golden) : null, places: o.content.places,
		desktop: p.desktop ? new URL(contentPath(p.desktop.part, p.desktop.worker), o.page).href : null, ...o.extra,
	};
	return {
		module, codec, kernelId: p.kernel, abi: abiOf({ ...p, layers: whole.map((l) => l.digest) }), dir: ramPath(r.id), bucket: BUCKET, mac: r.mac, extra, savesStopped: can("save-stopped"), agent: { file: p.agent.path, args: ["serve"] },
		base: new URL(contentPath(p.runtime, ""), o.page).href, netWorker: net,
		image: { ...imageConfig(image), trace: o.trace },
		...(whole.length ? { layers: whole.map((l) => ({ ...imageConfig(l), ramMiB: 4 })) } : {}),
		data: { name: labelOf(diskRef(r.id)) }, ...(fresh ? { layerMs: Infinity } : {}),
		boot: { memoryMiB, cpus: p.cpus, codeCacheMiB: 9, cmdline: p.cmdline },
		view: o.host.view, makeWorker: o.host.makeWorker, pageState: o.pageState,
		// The session saves the machine, because the guest must hear of each save.
		policy: false,
		// Not only no golden machine, but also no save: it can be one of a Linux that was just turning off.
		// What runs without a layer is never saved for a later visit.
		...(o.cold || without.length ? { fresh: true } : {}), partial: without.length > 0, ...o.machine,
	};
}

/**
 * Open the machine of these facts. When a layer is not whole, the user decides (SessionOptions.without).
 * Not with a Linux that the user brought: its layers are the system itself, and nothing starts without them.
 */
export const openMachine = (f: Omit<MachineFacts, "without">, onCreate: (m: Machine) => void, log: (line: string) => void): Promise<Opened> =>
	openWithout(f.release, f.release.systems[f.record.system]!, (without) => {
		const setting = f.o.readRelay?.() ?? null;
		const { relay, file } = relayChoice(setting, f.o.config);
		f.net.postMessage({ t: "road", relay, siteWisp: setting === null, file: file ? new URL(file, f.o.page).href : null, mirrors: f.o.config.hosts ?? {} } satisfies Road);
		return f.o.open({ ...machineOptions({ ...f, without }), onCreate });
	}, f.record.own ? undefined : f.o.without, log);

/** The translated code of a system that fits its kernel. What does not come is left out. */
export async function loadPacks(content: Content, release: Release, p: System, log: (line: string) => void): Promise<WebAssembly.Module[]> {
	const fits = p.packs.map((d) => part(release, d)).filter((x) => x.abi === p.packAbi);
	if (fits.length < p.packs.length) log(`packs for another kernel are left out: ${p.packs.length - fits.length}`);
	const all = await Promise.allSettled(fits.map((x) => content.wasm(x)));
	return all.flatMap((r) => (r.status === "fulfilled" ? [r.value] : (log(`a pack is left out: ${faultOf(r.reason).detail}`), [])));
}
