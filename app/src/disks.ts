// SPDX-License-Identifier: 0BSD
// The disks of the machine, in the worker of the kernel (VmHooks of mem/):
// the writable disk is the log-structured disk of disk/. The disk of a new
// machine is a copy of the golden machine's disk, or an empty file system.

import { sameList } from "../systems/layers.ts";
import { ControlServer } from "../../disk/src/control.ts";
import { SegDevice } from "../../disk/src/device.ts";
import type { SegDisk } from "../../disk/src/disk.ts";
import { openDisk } from "../../disk/src/home.ts";
import { importDisk } from "../../disk/src/image.ts";
import { diskHome } from "../../disk/src/place.ts";
import { CodedError, faultOf, type Fault } from "../../mem/src/codes.ts";
import type { MachineSource } from "../../mem/src/guard.ts";
import { note, type WorkerHooks } from "../../mem/src/serve-vm.ts";
import type { HostDisk, VmConfig, VmHooks } from "../../mem/src/vm.ts";
import { GoldenReader } from "./golden.ts";
import type { Word } from "./claim.ts";
import { saveTo, type SaveOrder } from "./envelope.ts";
import { baseOf, baseText, diskRef, sameBase, lockName, type MachineId } from "./machines.ts";
import { PartsFile } from "./parts.ts";
import { volumeSink } from "./import-files.ts";
import { runImport, type ImportOrder } from "./import-run.ts";
import { OldDisk } from "./old-disk.ts";
import type { Digest, Named } from "./release.ts";
import { runLines, type RunOrder } from "./run-lines.ts";
import { formatFromTemplate } from "./template.ts";

/** What the page gives its kernel worker beside the options of mem/ (VmConfig.extra). */
export interface Extra {
	machine: MachineId;
	/** The page made this machine now: a disk that is not there is made. For any other machine that is a fault. */
	fresh: boolean;
	/** Bytes of a new disk, as the guest sees it. */
	diskBytes: number;
	image: Named;
	layers?: Named[];
	/** Layers that this start leaves out, because they are not whole (without.ts). */
	without?: Digest[];
	golden: Named | null;
	/** The machine that this one takes the files of the user from: its disk is there to be read (old-disk.ts). */
	old?: MachineId;
	/** Addresses of directories with c/, in their order. */
	places: string[];
	/** The module with the devices of the desktop (vm-worker.ts), for a system that has one. */
	desktop?: string | null;
}

/** What the worker tells the page (the event "note" of Machine). */
export type Note =
	/** Bytes of the golden machine, or of the image, that arrived. */
	| { t: "golden"; done: number; all: number }
	| { t: "image"; bytes: number }
	/** Bytes of a layer that was not whole. */
	| { t: "layer"; digest: Digest; done: number; all: number }
	/** Bytes of a file that a save has written, and all bytes. */
	| { t: "saving"; done: number; all: number }
	/** The disk is open. */
	| { t: "disk"; golden: boolean }
	/** A line that a program of the guest wrote, for the call "run" with this id. `fd`: 1 or 2. */
	/** An import (import-run.ts): a word of the maker, or the bytes of its volumes so far. */
	| { t: "import"; line?: string; bytes?: number }
	| { t: "line"; id: number; fd: 1 | 2; line: string }
	/** The golden machine could not be used. */
	| { t: "no-golden"; why: Fault };

const baseFor = (x: Extra) => ({ image: x.image.digest, layers: (x.layers ?? []).map((p) => p.digest) });

/** The layers of this start. */
const attached = ({ layers = [], without = [] }: Extra): Named[] => layers.filter((l) => !without.includes(l.digest));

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
			const r = await GoldenReader.open(file.all()), { meta, image, layers = [] } = r.head;
			// All that the rule of mem/ will compare later, before anything is written.
			const fits: [string, unknown, unknown][] = [
				["kernel", meta.kernelId, cfg.kernelId], ["abi", meta.abi, cfg.abi], ["cpus", meta.cpus, cfg.boot.cpus ?? 1],
				["memory", meta.memoryBytes, (cfg.boot.memoryMiB ?? 512) * 1048576], ["disk identity", baseText({ image, layers }), baseText(baseFor(x))],
			];
			const wrong = fits.find(([, a, b]) => a !== b);
			if (wrong) {
				r.cancel();
				throw new CodedError("content-damaged", `the golden machine has another ${wrong[0]}`);
			}
			// The copy is a disk of its own. Until its first write it has the content of the golden disk, and says so: the
			// memory that comes next is good for it, and later for no other copy (disk/, SegDisk.point).
			await importDisk(d, r.disk(), { machine: x.machine });
			golden = r;
			return true;
		} catch (e) {
			tell({ t: "no-golden", why: faultOf(e) });
			return false;
		}
	}

	async function openData(cfg: VmConfig): Promise<DataDisk> {
		const x = cfg.extra as Extra, base = baseFor(x);
		const disks = (cfg as VmConfig & { layers?: { sha256: string }[] }).layers ?? [];
		if (base.image !== cfg.image?.sha256) throw new CodedError("disk-other", "the runtime has a different base image");
		if (!sameList(attached(x).map((d) => d.digest), disks.map((d) => d.sha256))) throw new CodedError("disk-other", "the runtime did not attach the selected layers");
		const ref = diskRef(x.machine), control = new ControlServer(ref);
		new BroadcastChannel(lockName(x.machine)).onmessage = ({ data }: MessageEvent<Word>) => { if (data.t === "force") onForce(); };
		try {
			// Without `fresh`, a disk that is not there is an error: a new one would hide that from the user.
			// The disk keeps its size: with another size, the saved memory does not fit.
			const { disk } = await openDisk(await diskHome(ref, { create: x.fresh }), { ...ref, create: x.fresh, size: 0 }, { onEvent: control.onEvent, make: async (d) => {
				if (await fromGolden(d, cfg, x)) return;
				await formatFromTemplate(d, cfg.module, { size: x.diskBytes, machine: x.machine, identity: baseText(baseFor(x)) });
			} });
			try {
				const base = baseOf(disk.super.identity);
				if (!base || !sameBase(base, baseFor(x))) throw new CodedError("disk-other", "the image or the order of the layers differs from the disk record");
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

	async function source(): Promise<MachineSource | null> {
		const g = golden;
		return g && { meta: g.head.meta, load: (dst, usedEnd) => g.memory(dst, usedEnd) };
	}

	/** The open disk, for a save to a file. */
	let data: DataDisk | null = null, old: OldDisk | null = null;
	const arrived = meter((bytes) => tell({ t: "image", bytes }));

	return {
		openData: async (cfg) => (data = await openData(cfg)), source,
		async moreDisks(cfg) {
			const id = (cfg.extra as Extra).old;
			return id ? [old = await OldDisk.of(id)] : [];
		},
		async call(vm, op, arg) {
			if (op === "run") return runLines(vm, arg as RunOrder, (id, fd, line) => tell({ t: "line", id, fd, line }));
			if (op === "old-disk") {
				if (!old) throw new CodedError("state", "this machine has no old disk");
				return void (old.open = arg === true);
			}
			if (op === "import") {
				const o = arg as ImportOrder;
				return runImport(vm, o, (n) => volumeSink(o.place, n), (line) => tell({ t: "import", line }), meter((bytes) => tell({ t: "import", bytes })));
			}
			if (op !== "save-to" || !data) throw new CodedError("protocol", `unknown call ${op}`);
			await saveTo(arg as SaveOrder, data.disk, vm.images, (done, all) => tell({ t: "saving", done, all }));
		},
		layer: (digest, done, all) => tell({ t: "layer", digest, done, all }),
		imageSource(cfg, which = 0) {
			const x = cfg.extra as Extra, file = new PartsFile(which ? attached(x)[which - 1]! : x.image, x.places);
			file.onBytes = arrived;
			return { piece: file.piece, ends: true, read: (from, to, o) => file.pieces(from, to, o) };
		},
	};
}
