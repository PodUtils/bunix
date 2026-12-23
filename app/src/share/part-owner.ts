// SPDX-License-Identifier: 0BSD
// Check the contents at a retired name before deleting the file.

import { Sha256 } from "../sha256.ts";

export interface PartOwner {
	bytes: number;
	hash: string;
	/** Disk indexes store the SHA-256 of the individual 1 MiB block digests. */
	blocks: boolean;
}

export async function stillOwned(file: File, owner: PartOwner): Promise<boolean> {
	if (file.size !== owner.bytes) return false;
	const hash = new Sha256(), step = 1 << 20;
	for (let at = 0; at < file.size; at += step) {
		const bytes = new Uint8Array(await file.slice(at, at + step).arrayBuffer());
		if (bytes.length !== Math.min(step, file.size - at)) return false;
		if (owner.blocks) hash.update(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
		else hash.update(bytes);
	}
	return hash.hex() === owner.hash;
}
