// SPDX-License-Identifier: 0BSD
// The disks of the machine, in the worker of the kernel (VmHooks of mem/):
// the writable disk is the log-structured disk of disk/. A new disk is a
// copy of the golden machine's disk, or an empty file system.

import { ControlServer } from "../../disk/src/control.ts";
import { SegDevice } from "../../disk/src/device.ts";
import { SegDisk } from "../../disk/src/disk.ts";
import { importDisk } from "../../disk/src/image.ts";
import { opfsFiles } from "../../disk/src/opfs.ts";
import { diskPath } from "../../disk/src/place.ts";
import type { MachineNow, MachineSource } from "../../mem/src/guard.ts";
import { note } from "../../mem/src/serve-vm.ts";
import type { HostDisk, VmConfig, VmHooks } from "../../mem/src/vm.ts";
import { GoldenReader } from "./golden.ts";
import { PartsFile } from "./parts.ts";
import { diskIdentity, imageOfDisk, type Extra } from "./site.ts";
import { formatFromTemplate } from "./template.ts";

/** What the worker tells the page (the event "note" of Machine). */
export type Note =
	/** Bytes of the golden machine, or of the image, that arrived. */
	| { t: "golden"; done: number; all: number }
	| { t: "image"; bytes: number }
	/** The disk is open; `fresh`: it was made now. */
	| { t: "disk"; fresh: boolean; golden: boolean }
	/** The golden machine could not be used. */
	| { t: "no-golden"; why: string }
	/** The changes on the disk belong to this image, not to the one of the page. */
	| { t: "other-image"; sha256: string };

const tell = (n: Note) => note(n);
const extra = (cfg: VmConfig) => cfg.extra as Extra;
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Some notes a second are enough for a progress display. */
function meter(say: (n: number) => void): (n: number) => void {
	let sum = 0, last = 0;
	return (n) => {
		sum += n;
		const now = performance.now();
		if (now - last < 100) return;
		last = now;
		say(sum);
	};
}

/** The golden machine whose disk this worker just copied. Its memory comes next in the stream. */
let golden: GoldenReader | null = null;

/** Copy the golden machine's disk. False: there is no golden machine for this kernel, or it did not arrive. */
async function fromGolden(d: SegDisk, cfg: VmConfig): Promise<boolean> {
	const x = extra(cfg), g = x.golden;
	if (!g || cfg.noSource) return false;
	try {
		const file = new PartsFile(g, g.base);
		file.onBytes = meter((done) => tell({ t: "golden", done, all: g.size }));
		const r = await GoldenReader.open(file.all()), { meta, disk } = r.head;
		if (meta.kernelId !== cfg.kernelId || meta.memoryBytes !== (cfg.boot.memoryMiB ?? 512) * 1048576 || meta.cpus !== (cfg.boot.cpus ?? 1)) {
			r.cancel();
			throw new Error("it was made for another kernel or another size of memory");
		}
		await importDisk(d, r.disk(), { uid: disk.uid, gen: disk.gen, size: disk.size, identity: diskIdentity(x.image.sha256) });
		golden = r;
		return true;
	} catch (e) {
		tell({ t: "no-golden", why: text(e) });
		return false;
	}
}

class DataDisk extends SegDevice implements HostDisk {
	get storedBytes(): number {
		return this.disk.complete ? this.disk.info().storedBytes! : 0;
	}
}

async function openData(cfg: VmConfig): Promise<HostDisk> {
	const x = extra(cfg), { path, bytes } = x.disk, identity = diskIdentity(x.image.sha256);
	const control = new ControlServer(path);
	try {
		const disk = await SegDisk.open(opfsFiles((await diskPath(path)).dir), { name: path, onEvent: control.onEvent });
		try {
			const fresh = !disk.complete;
			if (fresh && !(await fromGolden(disk, cfg))) await formatFromTemplate(disk, cfg.module, bytes, identity);
			const has = imageOfDisk(disk.super.identity);
			if (has && has !== x.image.sha256) {
				tell({ t: "other-image", sha256: has });
				throw new Error("the disk belongs to another version of the system");
			}
			tell({ t: "disk", fresh, golden: golden !== null });
			const d = new DataDisk(disk, () => control.close());
			control.attach(d);
			return d;
		} catch (e) {
			disk.close();
			throw e;
		}
	} catch (e) {
		control.close();
		throw e;
	}
}

async function source(_: VmConfig, __: MachineNow): Promise<MachineSource | null> {
	const g = golden;
	return g && { meta: g.head.meta, load: (dst, usedEnd) => g.memory(dst, usedEnd) };
}

/** The image comes in parts, and its bytes are counted for the page. */
function imageFetch(cfg: VmConfig): typeof fetch {
	const { image } = extra(cfg), file = new PartsFile(image, image.base);
	file.onBytes = meter((bytes) => tell({ t: "image", bytes }));
	return file.fetch;
}

export const hooks: VmHooks = { openData, source, imageFetch };
