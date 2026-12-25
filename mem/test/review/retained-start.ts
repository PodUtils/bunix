// SPDX-License-Identifier: 0BSD
// Start the saved Linux on a separate flat disk in the disposable test profile.
import { copyPoint } from "../../../disk/src/copy-point.ts";
import { SegDevice } from "../../../disk/src/device.ts";
import { SegDisk } from "../../../disk/src/disk.ts";
import { openDisk } from "../../../disk/src/home.ts";
import { newId } from "../../../disk/src/machine.ts";
import { diskHome } from "../../../disk/src/place.ts";
import { Codec } from "../../src/codec.ts";
import { opfsDir } from "../../src/files.ts";
import type { SnapMeta } from "../../src/guard.ts";
import { SnapFile } from "../../src/snapfile.ts";
import { Vm } from "../../src/vm.ts";

export function startRetainedCopy(): void {
	const start = Vm.start;
	Vm.start = async function (cfg, port, log, output, hooks = {}) {
		if (!hooks.openData || hooks.moreDisks) throw new Error("expected one writable data disk");
		const original = await hooks.openData(cfg, log);
		try {
			if (!(original instanceof SegDevice) || !(original.disk instanceof SegDisk)) throw new Error("expected a flat disk");
			const snap = await SnapFile.open(await opfsDir(cfg.dir, cfg.bucket), new Codec(cfg.codec));
			try {
				const meta = snap.meta<SnapMeta>(), state = meta?.disks[1];
				if (!meta || meta.disks.length !== 2 || !state?.point) throw new Error("missing retained disk");
				if (original.snapshotState().gen === state.gen) throw new Error("expected a newer live disk");
				await snap.verify();
				const machine = newId();
				const home = await diskHome({ machine }, { create: true });
				const spec = { machine, size: 0 };
				const made = await openDisk(home, { ...spec, create: true }, {
					make: d => copyPoint(original.disk, state, d, machine),
				});
				made.disk.close();
				const copy = { ...cfg, dir: cfg.dir + "-copy-" + machine, noSource: false };
				return await start.call(Vm, copy, port, log, output, { ...hooks,
					openData: async () => new SegDevice((await openDisk(home, spec)).disk),
					source: async () => ({ meta, load: (dst, end) => snap.load(dst, end) }),
				});
			} finally { await snap.close(); }
		} finally { original.close?.(); }
	};
}
