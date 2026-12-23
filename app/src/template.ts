// SPDX-License-Identifier: 0BSD
// A new disk for a machine that boots cold: the empty ext4 file system that
// the kernel bundle carries.

import type { FormatOptions, SegDisk } from "../../disk/src/disk.ts";
import { bundledBoot } from "unkernel-sdk/core/kernel.ts";
import { decodeKwsparse, gunzipIfNeeded } from "unkernel-sdk/core/kwsparse.ts";

/** Make the disk. The init of the guest makes its file system as large as the disk. */
export async function formatFromTemplate(d: SegDisk, module: WebAssembly.Module, o: Omit<FormatOptions, "fill" | "parent">): Promise<void> {
	const packed = bundledBoot(module).datadisk;
	if (!packed) throw new Error("the kernel has no template for a disk");
	const t = decodeKwsparse(await gunzipIfNeeded(packed));
	if (t.size > o.size) throw new Error(`the disk needs at least ${t.size} bytes`);
	await d.format({ ...o, fill: async () => {
		for (let i = 0; i < t.indices.length; i++) await d.write(t.indices[i]! * t.blockSize, [t.block(i)]);
	} });
}
