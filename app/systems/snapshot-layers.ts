// SPDX-License-Identifier: 0BSD
import { openAsBlob } from "node:fs";
import { ImageReader } from "../../disk/src/pack.ts";
import { GoldenReader } from "../src/golden.ts";
import type { SnapMeta } from "../../mem/src/guard.ts";
import type { System } from "../src/release.ts";
import { sameList } from "./layers.ts";

/** Read the two headers from the binary that will be served. */
export async function snapshotDisk(file: string) {
	const reader = await GoldenReader.open((await openAsBlob(file)).stream());
	try {
		const disk = await new ImageReader(reader.disk()).head();
		if (!disk) throw new Error("the golden has no packed disk");
		return { head: reader.head, bytes: disk.size };
	} finally {
		reader.cancel();
	}
}

/** A new machine must have the hardware that the saved kernel saw. */
export function hardwareFits(meta: Pick<SnapMeta, "cpus" | "memoryBytes">, diskBytes: number, system: Pick<System, "cpus" | "memoryMiB" | "diskGiB">): boolean {
	return meta.cpus === system.cpus && meta.memoryBytes === system.memoryMiB * 2 ** 20 && diskBytes === system.diskGiB * 2 ** 30;
}

export async function snapshotLayers(file: string, expected: string[], diskGiB: number): Promise<string[]> {
	const { head: { layers }, bytes } = await snapshotDisk(file);
	if (bytes !== diskGiB * 2 ** 30) throw new Error("the golden disk has a different size");
	if (!Array.isArray(layers) || !sameList(layers, expected)) throw new Error("the golden disk has different layers");
	return layers;
}
