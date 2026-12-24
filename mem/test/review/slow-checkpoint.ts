// SPDX-License-Identifier: 0BSD
// The product worker with a test delay after the disks seal and before RAM reaches storage.
import { SnapFile } from "../../src/snapfile.ts";
import "../../../app/src/vm-worker.ts";

declare const SAVE_DELAY_MS: number;

const save = SnapFile.prototype.save;
SnapFile.prototype.save = async function (mem, free, meta, options = {}) {
	const { signal } = options;
	signal?.throwIfAborted();
	await new Promise<void>((resolve, reject) => {
		const cancel = () => {
			clearTimeout(timer);
			reject(signal!.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", cancel);
			resolve();
		}, SAVE_DELAY_MS);
		signal?.addEventListener("abort", cancel, { once: true });
	});
	return save.call(this, mem, free, meta, options);
};
