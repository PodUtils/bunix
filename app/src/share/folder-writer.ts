// SPDX-License-Identifier: 0BSD
// Publish a checkpoint only after its system image and the layers over it are
// in the same folder.

import type { SegDisk } from "../../../disk/src/disk.ts";
import { OtherCopyError, updateCopy, type CopyIndex, type CopyReport, type UserDir } from "../../../disk/src/folder-copy.ts";
import { CodedError } from "../../../mem/src/codes.ts";
import type { CachedImage } from "../../../mem/src/image.ts";
import { baseOf } from "../machines.ts";
import { digestOf } from "../release.ts";
import { sameList } from "../../systems/layers.ts";
import type { CopyApproval, CopyOrder } from "../storage.ts";
import { copySlots, indexFile, userDir } from "../user-files.ts";
import { keepCopyImage } from "./copy-image.ts";

export class CopyQuestion extends OtherCopyError {
	readonly approval: CopyApproval;

	constructor(approval: CopyApproval) {
		super("The folder contains another saved Linux.", approval.disk);
		this.approval = approval;
	}
}

const generation = (x: CopyIndex) => digestOf(new TextEncoder().encode(JSON.stringify(x)));
const SETTLE_MS = 60_000;

export class FolderWriter {
	readonly #order: CopyOrder;
	#approval?: CopyApproval;
	#applied = false;
	readonly #observed = new Map<string, { hash: string; since: number }>();

	constructor(order: CopyOrder) {
		this.#order = order;
		this.#approval = order.approval;
	}

	#timed(files: UserDir): UserDir {
		return {
			...files,
			size: async (name) => {
				const size = await files.size(name);
				if (size === null && indexFile(name)) this.#observed.delete(name);
				return size;
			},
			read: async (name, at, n) => {
				const bytes = await files.read(name, at, n);
				if (indexFile(name)) {
					const hash = await digestOf(bytes);
					if (this.#observed.get(name)?.hash !== hash) this.#observed.set(name, { hash, since: performance.now() });
				}
				return bytes;
			},
			time: async (name) => {
				const entry = this.#observed.get(name);
				if (!entry || performance.now() - entry.since < SETTLE_MS) return null;
				return await files.time?.(name) ?? null;
			},
		};
	}

	async #authorize(dir: FileSystemDirectoryHandle, disk: SegDisk, states: Map<string, CopyIndex>): Promise<void> {
		const foreign = [...states.values()].filter((x) => x.disk.id !== disk.super.id);
		if (!foreign.length) {
			this.#approval = undefined;
			return;
		}
		const approved = this.#approval;
		const other = foreign.find((x) => x.disk.id !== approved?.disk) ?? foreign[0]!;
		const generations = await Promise.all(foreign.filter((x) => x.disk.id === other.disk.id).map(generation));
		if (approved && approved.choice === this.#order.id && approved.source === disk.super.id && approved.disk === other.disk.id
			&& (this.#applied || generations.length === approved.generations.length)
			&& generations.every((hash) => approved.generations.includes(hash))
			&& (dir === approved.dir || await dir.isSameEntry(approved.dir))) return;
		this.#approval = undefined;
		throw new CopyQuestion({ choice: this.#order.id, source: disk.super.id, disk: other.disk.id, dir, generations });
	}

	update(dir: FileSystemDirectoryHandle, disk: SegDisk, images: readonly CachedImage[], signal: AbortSignal, pause: () => Promise<void>): Promise<CopyReport> {
		return navigator.locks.request(`bunix folder copy ${dir.name}`, { signal }, () => this.#publish(dir, disk, images, signal, pause));
	}

	async #publish(dir: FileSystemDirectoryHandle, disk: SegDisk, images: readonly CachedImage[], signal: AbortSignal, pause: () => Promise<void>): Promise<CopyReport> {
		try {
			const files = this.#timed(userDir(dir)), states = await copySlots(files);
			await this.#authorize(dir, disk, states);
			const base = baseOf(disk.super.identity), list = base ? [base.image, ...base.layers] : [];
			// A Linux that runs without one of its layers has fewer images than its disk names: that is no whole copy.
			if (!list.length || !sameList(list, images.map((im) => im.store.id?.sha256 ?? ""))) throw new CodedError("disk-other", "the system image of the running disk is unavailable");
			let imageBytes = 0;
			for (const [i, image] of images.entries()) imageBytes += await keepCopyImage(dir, list[i]!, image, signal);
			signal.throwIfAborted();

			const hashes = new Map([...states.keys()].map((name) => [name, this.#observed.get(name)!.hash]));
			let published = false;
			const changed = async (): Promise<never> => {
				this.#approval = undefined;
				await this.#authorize(dir, disk, await copySlots(files));
				throw new CodedError("state", "the folder changed during the copy");
			};
			const guarded: UserDir = {
				...files,
				size: async (name) => {
					const n = await files.size(name);
					if (!published && indexFile(name) && hashes.has(name) !== (n !== null)) return changed();
					return n;
				},
				read: async (name, at, n) => {
					const bytes = await files.read(name, at, n);
					if (!published && indexFile(name) && hashes.get(name) !== this.#observed.get(name)?.hash) return changed();
					return bytes;
				},
				write: async (name, pieces) => {
					await files.write(name, pieces);
					if (indexFile(name)) published = true;
				},
			};
			const result = await updateCopy(guarded, disk, { about: this.#order.about, replace: this.#approval?.disk, leave: true, pause, signal });
			this.#applied = result.left;
			if (!result.left) this.#approval = undefined;
			return { ...result, bytes: result.bytes + imageBytes, all: result.all + images.reduce((n, im) => n + im.size, 0) };
		} catch (e) {
			this.#observed.clear();
			throw e;
		}
	}
}
