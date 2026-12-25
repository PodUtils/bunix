// SPDX-License-Identifier: 0BSD
// A saved file that Linux reads in place. The writable layer stays in the browser.

import type { Home } from "../../disk/src/backend.ts";
import type { DiskSpec } from "../../disk/src/home.ts";
import { LayerDisk, OtherBaseError, type LayerOptions } from "../../disk/src/layer.ts";
import { PackFile, partOfFile, type Base } from "../../disk/src/pack-file.ts";
import { CodedError } from "../../mem/src/codes.ts";
import type { CachedImage } from "../../mem/src/image.ts";
import { readEnvelope, writeEnvelope, type About } from "./envelope.ts";
import { ContentBase, keepProof, proveExport, readProof } from "./share/base-content.ts";

const AWAY = ["NotFoundError", "NotReadableError", "NotAllowedError", "AbortError", "InvalidStateError"];

async function openPack(from: FileSystemFileHandle | File): Promise<PackFile> {
	const file = "getFile" in from ? await from.getFile() : from, { sections: { disk, index } } = await readEnvelope(file);
	if (!index) throw new CodedError("disk-changed", "the file has no index");
	return PackFile.open(partOfFile(file, disk.at, disk.bytes), partOfFile(file, index.at, index.bytes));
}

function fileError(e: unknown): Error {
	const { name, message } = e as Error;
	return e instanceof CodedError && e.code === "disk-changed" ? e : new CodedError(AWAY.includes(name) ? "disk-away" : "disk-changed", `${name}: ${message}`);
}

export async function openBase(from: FileSystemFileHandle | File): Promise<ContentBase> {
	try {
		return await ContentBase.open(await openPack(from));
	} catch (e) {
		throw fileError(e);
	}
}

/** Keep the original digests if a readable file has a damaged record. The user decides whether to continue. */
export async function inspectBase(from: FileSystemFileHandle, expected: Base): Promise<{ base: ContentBase; damage?: Error }> {
	const pack = await openPack(from).catch((e) => { throw fileError(e); });
	try {
		return { base: await ContentBase.open(pack) };
	} catch (e) {
		if ((e as Error).name !== "CorruptDiskError" || !(expected instanceof ContentBase)) throw fileError(e);
		const base = await ContentBase.open(pack, expected.proof).catch((x) => { throw fileError(x); });
		if (base.proof !== expected.proof) throw fileError(e);
		return { base, damage: e as Error };
	}
}

export async function openFileLayer(home: Home, spec: DiskSpec, from: FileSystemFileHandle, options: LayerOptions): Promise<LayerDisk> {
	const pack = await openPack(from).catch((e) => { throw fileError(e); });
	const saved = await readProof(home.top, pack);
	let base = await ContentBase.open(pack, saved).catch((e) => { throw fileError(e); });
	const open = () => LayerDisk.open(home, spec, base, options);
	let result: Awaited<ReturnType<typeof open>>;
	try {
		result = await open();
	} catch (e) {
		if (!(e instanceof OtherBaseError) || !saved || base.proof !== saved) throw e;
		base = await openBase(from);
		result = await open();
	}
	if (saved !== base.proof) await keepProof(home.top, base.proof);
	return result.disk;
}

export async function writeOver(d: LayerDisk, to: FileSystemFileHandle, about: About, images: readonly CachedImage[], onProgress: (done: number, all: number) => void): Promise<void> {
	let staged: FileSystemWritableFileStream | undefined;
	try {
		await d.replaceBase(async (s) => {
			const out = await to.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions).catch((e: Error) => {
				throw e.name === "NoModificationAllowedError" ? new CodedError("disk-in-use", "another tab writes this file") : e;
			});
			staged = out;
			const checked = proveExport(s);
			await writeEnvelope(out, about, checked.source, images, onProgress);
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
