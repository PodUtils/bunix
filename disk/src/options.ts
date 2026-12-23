// SPDX-License-Identifier: 0BSD
// What a caller says about a disk that it opens or makes.

import type { KeeperOptions } from "./keeper.ts";
import type { Point } from "./super.ts";

export interface DiskOptions extends KeeperOptions {
	name?: string;
	/** Also open a place without a disk, for a format() or an import. Without it, that is a NoDiskError. */
	create?: boolean;
	/** The id of the machine. A disk of a different machine is an error. */
	machine?: string;
	/** Time to wait for a different owner of the files to close them. */
	waitMs?: number;
	/** Handles to keep open, files to add when the pool is empty, and features that the caller knows (slots.ts). */
	maxOpen?: number;
	batch?: number;
	knows?: number;
}

export interface FormatOptions {
	/** Bytes that the guest sees. */
	size: number;
	/** A free text: what the disk is. */
	identity?: string;
	/** Bytes in a segment (default 32 MiB, which is the maximum). */
	segment?: number;
	/** The machine that owns the disk. */
	machine?: string;
	/** The point that the first content is a copy of, and the features that a program must know (slots.ts). */
	parent?: Point;
	refuse?: number;
	/** Writes the first content. A cut before its end gives no disk, not a part of one. */
	fill?: () => Promise<void>;
}
