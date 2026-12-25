// SPDX-License-Identifier: 0BSD
// A folder copy carries the system image beside its disk checkpoints.
// Each image file is immutable. More than one checkpoint can use it.

import { CodedError } from "../../../mem/src/codes.ts";
import type { CachedImage } from "../../../mem/src/image.ts";
import { isDigest } from "../release.ts";
import { Sha256 } from "../sha256.ts";

const STEP = 1 << 20;
type Dir = FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> };
type Source = Pick<CachedImage, "size" | "read">;

function prefix(digest: string): string {
	if (!isDigest(digest)) throw new CodedError("content-damaged", "the disk has no valid system image name");
	return `system-1-${digest}-`;
}

async function matches(file: File, digest: string, signal?: AbortSignal): Promise<boolean> {
	const hash = new Sha256();
	for (let at = 0; at < file.size; at += STEP) {
		signal?.throwIfAborted();
		hash.update(new Uint8Array(await file.slice(at, at + STEP).arrayBuffer()));
	}
	signal?.throwIfAborted();
	return hash.hex() === digest;
}

/** Return a verified snapshot of the image. The name alone cannot identify its contents. */
export async function copyImage(dir: FileSystemDirectoryHandle, digest: string, signal?: AbortSignal): Promise<File | null> {
	const start = prefix(digest);
	for await (const [name, entry] of (dir as Dir).entries()) {
		signal?.throwIfAborted();
		if (entry.kind !== "file" || !name.startsWith(start) || !/^[0-9a-f-]{36}\.erofs$/.test(name.slice(start.length))) continue;
		const file = await (entry as FileSystemFileHandle).getFile();
		if (await matches(file, digest, signal)) return file;
	}
	return null;
}

/** Return bytes written. Read the destination back before publishing the checkpoint. */
export async function keepCopyImage(dir: FileSystemDirectoryHandle, digest: string, image: Source, signal: AbortSignal): Promise<number> {
	if (await copyImage(dir, digest, signal)) return 0;
	const start = prefix(digest);
	let name: string;
	for (;;) {
		signal.throwIfAborted();
		name = `${start}${crypto.randomUUID()}.erofs`;
		try {
			await dir.getFileHandle(name);
		} catch (e) {
			if ((e as Error).name === "NotFoundError") break;
			if ((e as Error).name !== "TypeMismatchError") throw e;
		}
	}
	const file = await dir.getFileHandle(name, { create: true });
	const writer = await file.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions);
	try {
		for (let at = 0; at < image.size; at += STEP) {
			signal.throwIfAborted();
			const bytes = new Uint8Array(Math.min(STEP, image.size - at));
			await image.read(at, [bytes]);
			await writer.write(bytes);
		}
		signal.throwIfAborted();
		await writer.close();
	} catch (e) {
		await writer.abort().catch(() => {});
		throw e;
	}
	const saved = await file.getFile();
	if (saved.size !== image.size || !await matches(saved, digest, signal)) throw new CodedError("content-damaged", "the system image did not reach the folder intact");
	return saved.size;
}
