// SPDX-License-Identifier: 0BSD
// Publish a checkpoint only after its system image is in the same folder.

import type { SegDisk } from "../../../disk/src/disk.ts";
import { OtherCopyError, updateCopy, type CopyIndex, type CopyReport } from "../../../disk/src/folder-copy.ts";
import { CodedError } from "../../../mem/src/codes.ts";
import type { CachedImage } from "../../../mem/src/image.ts";
import { imageOf } from "../machines.ts";
import { digestOf } from "../release.ts";
import type { CopyOrder } from "../storage.ts";
import { copySlots, userDir } from "../user-files.ts";
import { keepCopyImage } from "./copy-image.ts";

interface Approval {
	dir: FileSystemDirectoryHandle;
	disk: string;
	states: Set<string>;
}

const generation = (x: CopyIndex) => digestOf(new TextEncoder().encode(JSON.stringify(x)));

export class FolderWriter {
	readonly #order: CopyOrder;
	#replace?: string;
	#approved: Approval | null;
	#asked: Approval | null = null;

	constructor(order: CopyOrder, previous: FolderWriter | null) {
		this.#order = order;
		this.#replace = order.replace;
		this.#approved = previous && previous.#order.id === order.id && previous.#asked?.disk === order.replace ? previous.#asked : null;
	}

	async update(dir: FileSystemDirectoryHandle, disk: SegDisk, image: CachedImage | null, signal: AbortSignal, pause: () => Promise<void>): Promise<CopyReport> {
		const files = userDir(dir), states = [...(await copySlots(files)).values()];
		const foreign = states.filter((x) => x.disk.id !== disk.super.id);
		if (!foreign.length) this.#replace = undefined;
		if (foreign.length) {
			const other = foreign.find((x) => x.disk.id !== this.#replace) ?? foreign[0]!;
			const keys = new Set(await Promise.all(foreign.filter((x) => x.disk.id === other.disk.id).map(generation)));
			const current = { dir, disk: other.disk.id, states: keys }, approved = this.#approved;
			if (other.disk.id !== this.#replace || (approved && (
				approved.disk !== other.disk.id || [...keys].some((key) => !approved.states.has(key))
				|| (dir !== approved.dir && !await dir.isSameEntry(approved.dir))
			))) {
				this.#asked = current;
				this.#replace = undefined;
				throw new OtherCopyError("The folder contains another saved Linux.", other.disk.id);
			}
			this.#approved ??= current;
		}
		const digest = imageOf(disk.super.identity);
		if (!image || !digest || digest !== image.store.id?.sha256) throw new CodedError("disk-other", "the system image of the running disk is unavailable");
		const imageBytes = await keepCopyImage(dir, digest, image, signal);
		signal.throwIfAborted();
		const result = await updateCopy(files, disk, { about: this.#order.about, replace: this.#replace, leave: true, pause, signal });
		if (!result.left) {
			this.#replace = undefined;
			this.#approved = null;
		}
		return { ...result, bytes: result.bytes + imageBytes, all: result.all + image.size };
	}
}
