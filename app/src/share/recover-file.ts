// SPDX-License-Identifier: 0BSD
// Resume a file-backed disk after a drive loss or a damaged read.

import type { Base } from "../../../disk/src/pack-file.ts";
import type { LayerDisk } from "../../../disk/src/layer.ts";
import { codeOf } from "../../../mem/src/codes.ts";
import { inspectBase, openBase } from "../in-place.ts";
import type { StorageNote } from "../storage.ts";

type State = Extract<StorageNote, { what: "base" }>["state"];
type FileHandle = FileSystemFileHandle;

export class FileRecovery {
	readonly #disk: () => LayerDisk;
	readonly #file: () => FileHandle;
	readonly #say: (state: State, why?: string) => void;
	#attempt = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#damaged: Base | null = null;

	constructor(disk: () => LayerDisk, file: () => FileHandle, say: (state: State, why?: string) => void) {
		this.#disk = disk;
		this.#file = file;
		this.#say = say;
	}

	stop(): void {
		this.#attempt++;
		clearTimeout(this.#timer);
		this.#damaged = null;
	}

	lost(error: Error): void {
		this.stop();
		const attempt = this.#attempt;
		if (error.name === "CorruptDiskError") return this.#say("damaged", error.message);
		let state: State = "lost";
		this.#say(state, error.message);
		const look = async () => {
			const disk = this.#disk();
			if (attempt !== this.#attempt || !disk.lost) return;
			try {
				const result = await inspectBase(this.#file(), disk.base);
				if (attempt !== this.#attempt || !disk.lost) return;
				if (result.damage) {
					this.#damaged = result.base;
					this.#say("damaged", result.damage.message);
					return;
				}
				disk.attach(result.base);
				this.#say("ok");
			} catch (e) {
				if (attempt !== this.#attempt || !disk.lost) return;
				const next = codeOf(e) === "disk-changed" ? "changed" : "lost";
				if (state !== next) this.#say(state = next, (e as Error).message);
				this.#timer = setTimeout(look, 2000);
			}
		};
		this.#timer = setTimeout(look, 2000);
	}

	async attach(file: FileHandle): Promise<void> {
		const disk = this.#disk(), base = await openBase(file);
		disk.attach(base);
		this.stop();
	}

	without(): void {
		const disk = this.#disk();
		// A fresh file snapshot is needed when the old native snapshot went stale.
		if (this.#damaged) disk.attach(this.#damaged);
		this.stop();
		disk.goOn();
		this.#say("degraded");
	}
}
