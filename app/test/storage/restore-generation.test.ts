// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { copiesIn } from "../../../disk/src/folder-copy.ts";
import { openDisk, switchDisk } from "../../../disk/src/home.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { CodedError } from "../../../mem/src/codes.ts";
import type { CachedImage } from "../../../mem/src/image.ts";
import type { About } from "../../src/envelope.ts";
import { imageText } from "../../src/machines.ts";
import { digestOf } from "../../src/release.ts";
import { CopyQuestion, FolderWriter } from "../../src/share/folder-writer.ts";
import { restoreCopyImage } from "../../src/share/restore-copy.ts";
import { machine } from "./copy-fixture.ts";

for (const cause of ["checkpoint", "image", "unsupported system"]) test(`fallback after ${cause} uses the staged disk's image, time, memory and parent`, async () => {
	const m = await machine();
	try {
		const dir = await m.parent.getDirectoryHandle("copy");
		const publish = async (value: number, replace?: string) => {
			const image = Uint8Array.of(value), digest = await digestOf(image);
			const about: About = { machine: { id: String(value).repeat(32), created: value, memoryMiB: value * 256 }, saved: 0, system: `system-${value}`, image: digest, release: "a".repeat(64) };
			const { disk } = await openDisk(new ModelDir().home(), { machine: `source-${value}`, create: true, size: 1 << 20, segment: 192 << 10, identity: imageText(digest) });
			try {
				await disk.write(0, [new Uint8Array(4096).fill(value)]);
				await disk.flush();
				const source = { size: image.length, store: { id: { sha256: digest } }, read: (_at: number, [out]: Uint8Array[]) => out!.set(image) } as unknown as CachedImage;
				const order = { dir, id: "test", about }, signal = new AbortController().signal;
				let writer = new FolderWriter(order);
				if (replace) {
					const denied = await writer.update(dir, disk, source, signal, async () => {}).catch((e: unknown) => e);
					assert.ok(denied instanceof CopyQuestion && denied.disk === replace);
					writer = new FolderWriter({ ...order, approval: denied.approval });
				}
				const report = await writer.update(dir, disk, source, signal, async () => {});
				return { id: disk.super.id, saved: report.saved, about };
			} finally {
				disk.close();
			}
		};
		const first = await publish(1), second = await publish(2, first.id);
		const [latest] = await copiesIn(m.dir);
		assert.equal(latest?.disk.id, second.id);
		if (cause === "checkpoint") m.folder.files.delete(latest!.ckpt.file);
		if (cause === "image") {
			const name = [...m.folder.files.keys()].find((n) => n.startsWith(`system-1-${second.about.image}-`));
			assert.ok(name);
			m.folder.files.delete(name);
		}
		const home = new ModelDir().home(), ref = { machine: "restore" };
		const result = await restoreCopyImage(home, ref, dir, async (file, about) => {
			if (cause === "unsupported system" && about.system === second.about.system) throw new CodedError("content-missing", "system unavailable");
			return new Uint8Array(await file.arrayBuffer());
		});
		assert.equal(result.older, true);
		assert.deepEqual(result.about, first.about);
		assert.equal(result.saved, first.saved);
		assert.equal(result.staged.index.disk.id, first.id);
		assert.deepEqual(result.image, Uint8Array.of(1));
		await switchDisk(home, ref, result.staged.dir);
		const { disk } = await openDisk(home, { ...ref, size: 0 });
		try {
			const b = new Uint8Array(4096);
			await disk.read(0, [b]);
			assert.ok(b.every((v) => v === 1));
		} finally {
			disk.close();
		}
	} finally {
		m.device.close();
	}
});
