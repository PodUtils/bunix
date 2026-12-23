// SPDX-License-Identifier: 0BSD
// Keep a detected PC edit before a complete Linux file replaces it.

import { FsError } from "unkernel-sdk/core/fs.ts";
import { nameOf } from "../pc-errors.ts";
import { EDITOR, split, type PcNames } from "../pc-names.ts";

const STEP = 1 << 20;
export const fileStamp = (f: File): string => `${f.size} ${f.lastModified}`;
export const staleFile = () => new FsError("ESTALE", "another program of the PC changed the file");

export class PcConflicts {
	readonly #at: PcNames;
	readonly #seen = new Map<string, string>();

	constructor(at: PcNames) {
		this.#at = at;
	}

	clear(): void {
		this.#seen.clear();
	}

	forget(path: string): void {
		this.#seen.delete(path);
	}

	seen(path: string, stamp: string): void {
		this.#seen.delete(path);
		if (this.#seen.size >= 20_000) this.#seen.delete(this.#seen.keys().next().value!);
		this.#seen.set(path, stamp);
	}

	async beforeRename(path: string, file: FileSystemFileHandle, expected = this.#seen.get(path)): Promise<void> {
		if (expected === undefined) return;
		const now = await file.getFile(), stamp = fileStamp(now);
		if (stamp === expected) return;
		await this.keep(path, now);
		if (fileStamp(await file.getFile()) !== stamp) throw staleFile();
	}

	async keep(path: string, source: File): Promise<void> {
		const { dir, name } = split(path);
		if (EDITOR.test(name)) throw staleFile();
		const parent = await this.#at.dir(dir), dot = name.lastIndexOf(".");
		const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
		let backup: string;
		for (let i = 1; ; i++) {
			const suffix = i === 1 ? " (from this PC)" : ` (from this PC ${i})`;
			backup = `${stem}${suffix}${ext}`;
			// A valid native name can be too long once the suffix is added.
			if (new TextEncoder().encode(backup).length > 255) backup = `PC copy ${crypto.randomUUID()}`;
			try {
				await parent.getFileHandle(backup);
			} catch (e) {
				if (nameOf(e) === "NotFoundError") break;
				if (nameOf(e) !== "TypeMismatchError") throw e;
			}
		}
		const dest = await parent.getFileHandle(backup, { create: true });
		if ((await dest.getFile()).size) throw staleFile();
		const writer = await dest.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions);
		try {
			for (let at = 0; at < source.size; at += STEP) {
				const bytes = new Uint8Array(await source.slice(at, at + STEP).arrayBuffer());
				await writer.write(bytes);
			}
			await writer.close();
		} catch (e) {
			await writer.abort().catch(() => {});
			throw e;
		}
		const saved = await dest.getFile();
		if (saved.size !== source.size) throw new FsError("EIO", "the copy of the PC edit is incomplete");
		for (let at = 0; at < saved.size; at += STEP) {
			const a = new Uint8Array(await source.slice(at, at + STEP).arrayBuffer());
			const b = new Uint8Array(await saved.slice(at, at + STEP).arrayBuffer());
			if (a.length !== b.length || !a.every((x, i) => x === b[i])) throw new FsError("EIO", "the copy of the PC edit has different bytes");
		}
	}
}
