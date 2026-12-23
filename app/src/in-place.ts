// SPDX-License-Identifier: 0BSD
// A saved file that Linux reads in place. The writable layer stays in the browser.

import type { LayerDisk } from "../../disk/src/layer.ts";
import { PackFile, partOfFile } from "../../disk/src/pack-file.ts";
import { CodedError } from "../../mem/src/codes.ts";
import type { CachedImage } from "../../mem/src/image.ts";
import { readEnvelope, writeEnvelope, type About } from "./envelope.ts";
import { ContentBase, proveExport, type BaseProof } from "./share/base-content.ts";

const AWAY = ["NotFoundError", "NotReadableError", "NotAllowedError", "AbortError", "InvalidStateError"];

/** An explicit selection reads all allocated clusters. A known startup proof also checks each lazy read. */
export async function openBase(from: FileSystemFileHandle | File, saved?: BaseProof): Promise<ContentBase> {
	try {
		const file = "getFile" in from ? await from.getFile() : from, { sections: { disk, index } } = await readEnvelope(file);
		if (!index) throw new CodedError("disk-changed", "the file has no index");
		const pack = await PackFile.open(partOfFile(file, disk.at, disk.bytes), partOfFile(file, index.at, index.bytes));
		return await ContentBase.open(pack, saved);
	} catch (e) {
		const { name, message } = e as Error;
		throw e instanceof CodedError && e.code === "disk-changed" ? e : new CodedError(AWAY.includes(name) ? "disk-away" : "disk-changed", `${name}: ${message}`);
	}
}

/** The caller has exclusive control of the destination. */
export async function writeOver(d: LayerDisk, to: FileSystemFileHandle, about: About, image: CachedImage | null, onProgress: (done: number, all: number) => void): Promise<void> {
	let staged: FileSystemWritableFileStream | undefined;
	try {
		await d.replaceBase(async (s) => {
			const out = await to.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions).catch((e: Error) => {
				throw e.name === "NoModificationAllowedError" ? new CodedError("disk-in-use", "another tab writes this file") : e;
			});
			staged = out;
			const checked = proveExport(s);
			await writeEnvelope(out, about, checked.source, image, onProgress);
			return { id: checked.proof().id, place: async () => {
				const now = await openBase(to);
				if (now.id !== d.base.id) throw new CodedError("disk-changed", `the file is ${now.id} now`);
				await out.close();
				staged = undefined;
				return openBase(to);
			} };
		});
	} finally {
		await staged?.abort().catch(() => {});
	}
}
