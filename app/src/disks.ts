// SPDX-License-Identifier: 0BSD
// The disks of the machine, in the worker of the kernel (VmHooks of mem/):
// the writable disk is the log-structured disk of disk/. The disk of a new
// machine is a copy of the golden machine's disk, or an empty file system.

import { sameList } from "../systems/layers.ts";
import { ControlServer } from "../../disk/src/control.ts";
import type { SegDisk } from "../../disk/src/disk.ts";
import { openDisk, type OpenOptions } from "../../disk/src/home.ts";
import { importDisk } from "../../disk/src/image.ts";
import { diskHome } from "../../disk/src/place.ts";
import { CodedError, faultOf, type Fault } from "../../mem/src/codes.ts";
import type { MachineSource } from "../../mem/src/guard.ts";
import { note, type WorkerHooks } from "../../mem/src/serve-vm.ts";
import type { CreateKernelOptions } from "unkernel-sdk/core/instance.ts";
import type { VmConfig, VmHooks } from "../../mem/src/vm.ts";
import { GoldenReader } from "./golden.ts";
import type { Word } from "./claim.ts";
import { saveTo, type SaveOrder } from "./envelope.ts";
import { baseOf, baseText, diskRef, sameBase, lockName, type MachineId } from "./machines.ts";
import { PartsFile } from "./parts.ts";
import { volumeSink } from "./import-files.ts";
import { runImport, type ImportOrder } from "./import-run.ts";
import type { Digest, Named } from "./release.ts";
import { runLines, type RunOrder } from "./run-lines.ts";
import type { StorageNote, StorageOrder } from "./storage.ts";
import { MachineStorage, StoredDisk } from "./storage-disk.ts";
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
	/** Addresses of directories with c/, in their order. */
	places: string[];
	/** The module with the devices of the desktop (vm-worker.ts), for a system that has one. */
	desktop?: string | null;
	storage?: StorageOrder;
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
	| { t: "no-golden"; why: Fault }
	| StorageNote;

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

function meterOf(say: (done: number, all: number) => void): (done: number, all: number) => void {
	let last = 0;
	return (done, all) => {
		if (done < all && performance.now() - last < 200) return;
		last = performance.now();
		say(done, all);
	};
}

/**
 * The hooks of one machine. The golden machine that it copies is known to
 * this machine only. `onForce`: another tab has taken the machine by force.
 */
export function machineHooks(onForce: () => void = () => {}): VmHooks & Pick<WorkerHooks, "looks" | "changes"> & { call: NonNullable<WorkerHooks["call"]> } {
	/** The golden machine whose disk was just copied. Its memory comes next in the stream. */
	let golden: GoldenReader | null = null;
	let data: StoredDisk | null = null, storage: MachineStorage | null = null, activeOrder: StorageOrder | undefined;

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

	async function openData(cfg: VmConfig): Promise<StoredDisk> {
		const x = cfg.extra as Extra, base = baseFor(x);
		const disks = (cfg as VmConfig & { layers?: { sha256: string }[] }).layers ?? [];
		if (base.image !== cfg.image?.sha256) throw new CodedError("disk-other", "the runtime has a different base image");
		if (!sameList(attached(x).map((d) => d.digest), disks.map((d) => d.sha256))) throw new CodedError("disk-other", "the runtime did not attach the selected layers");
		const ref = diskRef(x.machine), control = new ControlServer(ref);
		new BroadcastChannel(lockName(x.machine)).onmessage = ({ data }: MessageEvent<Word>) => { if (data.t === "force") onForce(); };
		try {
			const home = await diskHome(ref, { create: x.fresh }), spec = { ...ref, create: x.fresh, size: 0 };
			const opts: OpenOptions = { onEvent: control.onEvent, make: async (d) => {
				if (await fromGolden(d, cfg, x)) return;
				await formatFromTemplate(d, cfg.module, { size: x.diskBytes, machine: x.machine, identity: baseText(baseFor(x)) });
			} };
			activeOrder = x.storage;
			storage = x.storage ? new MachineStorage(x.machine, x.storage, tell) : null;
			if (storage) storage.onSaving = meterOf((done, all) => tell({ t: "saving", done, all }));
			const disk = storage ? await storage.open(home, spec, opts) : (await openDisk(home, spec, opts)).disk;
			try {
				const base = baseOf(("top" in disk ? disk.top : disk).super.identity);
				if (!base || !sameBase(base, baseFor(x))) throw new CodedError("disk-other", "the image or the order of the layers differs from the disk record");
				tell({ t: "disk", golden: golden !== null });
				const d = storage ? storage.device(() => control.close()) : new StoredDisk(disk, () => control.close());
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

	const arrived = meter((bytes) => tell({ t: "image", bytes }));

	return {
		openData: async (cfg) => (data = await openData(cfg)), source,
		options: (cfg, restored, saved) => storage?.options(cfg.boot.cmdline ?? "", restored, saved) as Partial<CreateKernelOptions> ?? {},
		started: (vm, restored) => storage?.started(vm, restored),
		looks: ["storage-use"],
		changes: ["storage-save-over"],
		async call(vm, op, arg) {
			if (op === "run") return runLines(vm, arg as RunOrder, (id, fd, line) => tell({ t: "line", id, fd, line }));
			if (storage && op.startsWith("storage-")) return storage.call(op, arg);
			if (op === "import") {
				const o = arg as ImportOrder;
				return runImport(vm, o, (n) => volumeSink(o.place, n), (line) => tell({ t: "import", line }), meter((bytes) => tell({ t: "import", bytes })));
			}
			if (op !== "save-to" || !data) throw new CodedError("protocol", `unknown call ${op}`);
			const { disk } = data;
			const order = arg as SaveOrder;
			await vm.session(async () => {
				if (activeOrder?.base && (await order.to.isSameEntry(activeOrder.base) || (await order.to.getFile()).size !== 0)) {
					throw new CodedError("state", "Choose a new file name for this export.");
				}
				await saveTo(order, disk, vm.images, (done, all) => tell({ t: "saving", done, all }));
			});
		},
		layer: (digest, done, all) => tell({ t: "layer", digest, done, all }),
		imageSource(cfg, which = 0) {
			const x = cfg.extra as Extra, file = new PartsFile(which ? attached(x)[which - 1]! : x.image, x.places);
			file.onBytes = arrived;
			return { piece: file.piece, ends: true, read: (from, to, o) => file.pieces(from, to, o) };
		},
	};
}
