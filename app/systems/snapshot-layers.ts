// SPDX-License-Identifier: 0BSD
import { openAsBlob } from "node:fs";
import { GoldenReader } from "../src/golden.ts";
import { sameList } from "./layers.ts";

/** Use the disk identity from the saved guest before a trial copy can start. */
export async function snapshotLayers(file: string, expected: string[]): Promise<string[]> {
	const reader = await GoldenReader.open((await openAsBlob(file)).stream());
	try {
		const layers = reader.head.layers;
		if (!Array.isArray(layers) || !sameList(layers, expected)) throw new Error("the golden disk has different layers");
		return layers;
	} finally {
		reader.cancel();
	}
}
