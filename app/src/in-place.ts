// SPDX-License-Identifier: 0BSD
// A saved file (envelope.ts) that a machine runs from. Its disk stays in the
// file, and only the changes are in the browser (disk/src/layer.ts).

import type { LayerDisk } from "../../disk/src/layer.ts";
import type { Moment } from "../../disk/src/moment.ts";
import { idOf, PackFile, partOfFile } from "../../disk/src/pack-file.ts";
import { CodedError } from "../../mem/src/codes.ts";
import type { CachedImage } from "../../mem/src/image.ts";
import { readEnvelope, writeEnvelope, type About } from "./envelope.ts";

/** A file that the browser cannot read now: its drive is away, the file has another place, or the permission ended. */
const AWAY = ["NotFoundError", "NotReadableError", "NotAllowedError", "AbortError", "InvalidStateError"];

/** Open the disk in a file of the user. "disk-away": try again later. "disk-changed": this is no complete saved Linux. */
export async function openBase(from: FileSystemFileHandle | File): Promise<PackFile> {
	try {
		const file = "getFile" in from ? await from.getFile() : from, { sections: { disk, index } } = await readEnvelope(file);
		if (!index) throw new CodedError("disk-changed", "the file has no index");
		return await PackFile.open(partOfFile(file, disk.at, disk.bytes), partOfFile(file, index.at, index.bytes));
	} catch (e) {
		const { name, message } = e as Error;
		throw e instanceof CodedError && e.code === "disk-changed" ? e : new CodedError(AWAY.includes(name) ? "disk-away" : "disk-changed", `${name}: ${message}`);
	}
}

/**
 * Put the complete machine in the place of the file that it runs from. The
 * browser writes it beside the old one, so the drive needs the space of both
 * for a short time. Then the browser has no changes.
 */
export async function writeOver(d: LayerDisk, to: FileSystemFileHandle, about: About, image: CachedImage | null, onProgress: (done: number, all: number) => void): Promise<void> {
	await d.replaceBase(async (s) => {
		const out = await to.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions).catch((e: Error) => {
			throw e.name === "NoModificationAllowedError" ? new CodedError("disk-in-use", "another tab writes this file") : e;
		});
		try {
			let of!: Moment;
			const index = await writeEnvelope(out, about, { moment: async () => (of = await s.moment()) }, image, onProgress);
			return { id: idOf(of.point, index), place: async () => {
				// As late as possible: is it still the file that Linux runs from?
				try {
					const now = await openBase(to);
					if (now.id !== d.base.id) throw new CodedError("disk-changed", `the file is ${now.id} now`);
				} catch (e) {
					await out.abort().catch(() => {});
					throw e;
				}
				await out.close();
				return openBase(to);
			} };
		} catch (e) {
			await out.abort().catch(() => {});
			throw e;
		}
	});
}
