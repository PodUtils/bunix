// SPDX-License-Identifier: 0BSD
// Leave time for the kernel to release the guest if a drive stops answering.

import { CodedError } from "../../../mem/src/codes.ts";
import type { PcFolder } from "../pc-fs.ts";

const WAIT_MS = 30_000;

interface Pending {
	waiters: Set<() => void>;
	done: boolean;
	failed: boolean;
	error?: unknown;
}

function until(p: Pending, deadline: number, timeout: () => Error): Promise<void> {
	if (p.done) return Promise.resolve();
	return new Promise((resolve, reject) => {
		const finish = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			p.waiters.delete(finish);
			reject(timeout());
		}, Math.max(0, deadline - performance.now()));
		p.waiters.add(finish);
	});
}

export class FolderSync {
	readonly #active = new WeakMap<PcFolder, Pending>();
	readonly #copies = new WeakMap<Promise<void>, Pending>();

	#track(work: Promise<void>, end: () => void): Pending {
		const p: Pending = { waiters: new Set(), done: false, failed: false };
		const finish = () => {
			p.done = true;
			end();
			for (const f of p.waiters) f();
			p.waiters.clear();
		};
		void work.then(finish, (e) => {
			p.failed = true;
			p.error = e;
			finish();
		});
		return p;
	}

	async wait(fs: PcFolder, name: string, report: (e: Error) => void, snapshot = false): Promise<void> {
		const deadline = performance.now() + WAIT_MS, timeout = () => {
			const e = new CodedError("device-busy", `The folder "${name}" is still saving. Check the drive and try again.`);
			report(e);
			return e;
		};
		// A retry joins the old operation before it flushes any newer writes.
		for (let old; (old = this.#active.get(fs));) await until(old, deadline, timeout);
		const p = this.#track(fs.sync(), () => this.#active.delete(fs));
		this.#active.set(fs, p);
		await until(p, deadline, timeout);
		// An ordinary failed write already has a notice and a saved-file marker.
		if (p.failed && !snapshot) throw p.error;
	}

	copy(work: Promise<void>): Promise<void> {
		let p = this.#copies.get(work);
		if (!p) {
			p = this.#track(work, () => this.#copies.delete(work));
			this.#copies.set(work, p);
		}
		return until(p, performance.now() + WAIT_MS, () => new CodedError("device-busy", "The folder copy is still writing. Try the machine save again."));
	}
}
