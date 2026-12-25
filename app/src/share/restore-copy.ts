// SPDX-License-Identifier: 0BSD
// Stage one verified generation with its own description, its system image and
// the layers over it.

import type { DiskRef } from "../../../disk/src/machine.ts";
import type { Home } from "../../../disk/src/backend.ts";
import { copiesIn, stageCopy, type CopyIndex } from "../../../disk/src/folder-copy.ts";
import { CodedError, codeOf } from "../../../mem/src/codes.ts";
import { readAbout, type About } from "../envelope.ts";
import { baseOf, sameBase } from "../machines.ts";
import { indexSlots, oneSlot, userDir } from "../user-files.ts";
import { copyImage } from "./copy-image.ts";

export async function restoreCopyImage<T>(
	home: Home, ref: DiskRef, dir: FileSystemDirectoryHandle,
	accept: (files: File[], about: About) => Promise<T>,
	progress?: (done: number, all: number) => void,
) {
	const files = userDir(dir), candidates: { name: string; index: CopyIndex }[] = [];
	let uncertain = false, firstError: unknown;
	for (const name of indexSlots) {
		try {
			if (await files.size(name) === null) continue;
			const [index] = await copiesIn(oneSlot(files, name));
			if (index) candidates.push({ name, index });
			else uncertain = true;
		} catch (e) {
			if (codeOf(e) === "disk-unsupported" || (e as Error).name === "UnsupportedDiskError") throw e;
			firstError ??= e;
			uncertain = true;
		}
	}
	candidates.sort((a, b) => b.index.seq - a.index.seq);
	for (const [i, candidate] of candidates.entries()) {
		let staged: Awaited<ReturnType<typeof stageCopy>> | undefined;
		try {
			staged = await stageCopy(home, ref, oneSlot(files, candidate.name), progress);
			const index = staged.index, about = readAbout(index.about);
			const base = baseOf(index.disk.identity), list = [about.image, ...about.layers ?? []], images: File[] = [];
			if (!base || !sameBase(base, { image: about.image, layers: about.layers ?? [] })) throw new CodedError("disk-other", "the checkpoint names a different image");
			for (const digest of list) {
				const file = await copyImage(dir, digest);
				if (!file) throw new CodedError("content-missing", "the verified system image is missing from the folder");
				images.push(file);
			}
			const taken = await accept(images, about);
			return { staged, about, images: taken, saved: index.saved, older: i > 0 || uncertain || staged.lost };
		} catch (e) {
			if (staged) await home.removeDir(staged.dir).catch(() => {});
			const code = codeOf(e);
			if (["disk-full", "disk-unsupported", "disk-in-use", "save-cancelled"].includes(code) || ["QuotaExceededError", "UnsupportedDiskError", "AbortError", "NotAllowedError"].includes((e as Error).name)) throw e;
			firstError ??= e;
		}
	}
	throw firstError ?? new CodedError("disk-damaged", "the folder has no complete recovery point");
}
