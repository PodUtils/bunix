// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import type { CopyOrder } from "../../src/storage.ts";
import type { machine } from "./copy-fixture.ts";

export async function question(m: Awaited<ReturnType<typeof machine>>, choice: CopyOrder, disk: string) {
	await m.storage.call("storage-copy", choice);
	await assert.rejects(m.storage.call("storage-copy-now", undefined), { name: "OtherCopyError" });
	const note = m.notes.at(-1);
	assert.ok(note?.what === "copy" && note.approval && note.disk === disk);
	assert.equal(note.approval.choice, choice.id);
	return note.approval;
}

export async function replace(m: Awaited<ReturnType<typeof machine>>, choice: CopyOrder, disk: string) {
	const approval = await question(m, choice, disk);
	await m.storage.call("storage-copy", { ...choice, approval });
}
