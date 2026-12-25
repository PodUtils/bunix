// SPDX-License-Identifier: 0BSD
import { openAsBlob } from "node:fs";
import { ImageReader } from "../../disk/src/pack.ts";
import { GoldenReader } from "../src/golden.ts";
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

export async function snapshotLayers(file: string, expected: string[], diskGiB: number): Promise<string[]> {
	const { head: { layers }, bytes } = await snapshotDisk(file);
	if (bytes !== diskGiB * 2 ** 30) throw new Error("the golden disk has a different size");
	if (!Array.isArray(layers) || !sameList(layers, expected)) throw new Error("the golden disk has different layers");
	return layers;
}
