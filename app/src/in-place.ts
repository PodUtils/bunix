// SPDX-License-Identifier: 0BSD
// A saved file (envelope.ts) that a machine runs from.

import type { LayerDisk } from "../../disk/src/layer.ts";
import type { PackFile } from "../../disk/src/pack-file.ts";
import { CodedError } from "../../mem/src/codes.ts";

export async function openBase(_: FileSystemFileHandle | File): Promise<{ base: PackFile }> {
	throw new CodedError("protocol", "not here yet");
}

export async function writeOver(_d: LayerDisk, _f: FileSystemFileHandle, _h: unknown, _p: (done: number, all: number) => void): Promise<void> {
	throw new CodedError("protocol", "not here yet");
}
