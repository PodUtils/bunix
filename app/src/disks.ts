// SPDX-License-Identifier: 0BSD
// The disks of the machine, in the worker of the kernel (VmHooks of mem/):
// the writable disk is the log-structured disk of disk/. The disk of a new
// machine is a copy of the golden machine's disk, or an empty file system.

import { ControlServer } from "../../disk/src/control.ts";
import { SegDevice } from "../../disk/src/device.ts";
import { SegDisk } from "../../disk/src/disk.ts";
import { importDisk } from "../../disk/src/image.ts";
import { opfsFiles } from "../../disk/src/opfs.ts";
import { diskPath } from "../../disk/src/place.ts";
import { CodedError, faultOf, type Fault } from "../../mem/src/codes.ts";
import type { MachineNow, MachineSource } from "../../mem/src/guard.ts";
import { note, type WorkerHooks } from "../../mem/src/serve-vm.ts";
import type { HostDisk, VmConfig, VmHooks } from "../../mem/src/vm.ts";
import { GoldenReader } from "./golden.ts";
import type { Word } from "./claim.ts";
import { saveTo, type SaveOrder } from "./envelope.ts";
import { lockName, ownerOf, ownerText, type MachineId } from "./machines.ts";
import { PartsFile } from "./parts.ts";
import type { Named } from "./release.ts";
import { formatFromTemplate } from "./template.ts";

/** What the page gives its kernel worker beside the options of mem/ (VmConfig.extra). */
export interface Extra {
	machine: MachineId;
	/** The page made this machine now: a disk that is not there is made. For any other machine that is a fault. */
	fresh: boolean;
	disk: { path: string; bytes: number };
	image: Named;
	golden: Named | null;
	/** Addresses of directories with c/, in their order. */
	places: string[];
}

/** What the worker tells the page (the event "note" of Machine). */
export type Note =
	/** Bytes of the golden machine, or of the image, that arrived. */
	| { t: "golden"; done: number; all: number }
	| { t: "image"; bytes: number }
	/** Bytes of a file that a save has written, and all bytes. */
	| { t: "saving"; done: number; all: number }
	/** The disk is open. */
	| { t: "disk"; golden: boolean }
	/** The golden machine could not be used. */
	| { t: "no-golden"; why: Fault };

const tell = (n: Note) => note(n);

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

class DataDisk extends SegDevice implements HostDisk {
	get storedBytes(): number {
		return this.disk.complete ? this.disk.info().storedBytes! : 0;
	}
}

/**
 * The hooks of one machine. The golden machine that it copies is known to
 * this machine only. `onForce`: another tab has taken the machine by force.
 */
export function machineHooks(onForce: () => void = () => {}): VmHooks & { call: NonNullable<WorkerHooks["call"]> } {
	/** The golden machine whose disk was just copied. Its memory comes next in the stream. */
	let golden: GoldenReader | null = null;

	/** Copy the golden machine's disk. False: there is none for this kernel, or it did not arrive. */
	async function fromGolden(d: SegDisk, cfg: VmConfig, x: Extra): Promise<boolean> {
		const g = x.golden;
		if (!g || cfg.noSource) return false;
		try {
			const file = new PartsFile(g, x.places);
			file.onBytes = meter((done) => tell({ t: "golden", done, all: g.bytes }));
			const r = await GoldenReader.open(file.all()), { meta, disk, image } = r.head;
			// All that the rule of mem/ will compare later, before anything is written.
			const fits: [string, unknown, unknown][] = [
				["kernel", meta.kernelId, cfg.kernelId], ["abi", meta.abi, cfg.abi], ["cpus", meta.cpus, cfg.boot.cpus ?? 1],
				["memory", meta.memoryBytes, (cfg.boot.memoryMiB ?? 512) * 1048576], ["image", image, x.image.digest],
			];
			const wrong = fits.find(([, a, b]) => a !== b);
			if (wrong) {
				r.cancel();
				throw new CodedError("content-damaged", `the golden machine has another ${wrong[0]}`);
			}
			// The copy is a disk of its own: a new name, so no copy can use the saved memory of another one.
			await importDisk(d, r.disk(), { gen: disk.gen, size: disk.size, identity: ownerText({ machine: x.machine, image: x.image.digest }) });
			golden = r;
			return true;
		} catch (e) {
			tell({ t: "no-golden", why: faultOf(e) });
			return false;
		}
	}

	async function openData(cfg: VmConfig): Promise<DataDisk> {
		const x = cfg.extra as Extra, { path, bytes } = x.disk, control = new ControlServer(path);
		new BroadcastChannel(lockName(x.machine)).onmessage = ({ data }: MessageEvent<Word>) => { if (data.t === "force") onForce(); };
		try {
			const disk = await SegDisk.open(opfsFiles((await diskPath(path)).dir), { name: path, onEvent: control.onEvent });
			try {
				if (!disk.complete) {
					// The files of a machine that was there are gone or empty. A new disk would hide that from the user.
					if (!x.fresh) throw new CodedError("disk-damaged", "the machine has no complete disk");
					if (!(await fromGolden(disk, cfg, x))) await formatFromTemplate(disk, cfg.module, bytes, ownerText({ machine: x.machine, image: x.image.digest }));
				}
				const owner = ownerOf(disk.super.identity);
				if (!owner) throw new CodedError("disk-other", "nobody knows what this disk belongs to");
				if (owner.image !== x.image.digest) throw new CodedError("disk-other", `the disk lies on the image ${owner.image}`);
				tell({ t: "disk", golden: golden !== null });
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

	async function source(_: VmConfig, now: MachineNow): Promise<MachineSource | null> {
		const g = golden, state = now.disks[1]?.snapshotState?.();
		if (!g || !state) return null;
		// This worker has just made the disk from the bytes that belong to this memory. So the new name of the disk takes
		// the place of the old one. The generation is compared as always.
		const disks = g.head.meta.disks.map((d, i) => (i === 1 ? { ...state, gen: d.gen } : d));
		return { meta: { ...g.head.meta, disks }, load: (dst, usedEnd) => g.memory(dst, usedEnd) };
	}

	/** The open disk, for a save to a file. */
	let data: DataDisk | null = null;

	return {
		openData: async (cfg) => (data = await openData(cfg)), source,
		async call(vm, op, arg) {
			if (op !== "save-to" || !data) throw new CodedError("protocol", `unknown call ${op}`);
			await saveTo(arg as SaveOrder, data.disk, vm.image, (done, all) => tell({ t: "saving", done, all }));
		},
		imageSource(cfg) {
			const { image, places } = cfg.extra as Extra, file = new PartsFile(image, places);
			file.onBytes = meter((bytes) => tell({ t: "image", bytes }));
			return { piece: file.piece, read: (from, to, { priority }) => file.pieces(from, to, { priority }) };
		},
	};
}
