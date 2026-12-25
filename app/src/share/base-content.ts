// SPDX-License-Identifier: 0BSD
// Identify the disk geometry, allocation and contents of a file-backed layer.

import { CorruptDiskError, readFully, writeFully, type Backend } from "../../../disk/src/backend.ts";
import type { Moment, Source } from "../../../disk/src/moment.ts";
import type { Base } from "../../../disk/src/pack-file.ts";
import { Sha256 } from "../sha256.ts";

const ROW = 40, PAGE = 1024 * ROW, CACHE = "base-checks-1";
const ID_BYTES = "content-1-".length + 64;
const READY = 8;
type Header = Pick<Moment, "point" | "size" | "identity" | "blocks">;

export interface BaseProof {
	format: 1;
	id: string;
	rows: Uint8Array<ArrayBuffer>;
}

function idOf(head: Header, rows: Uint8Array): string {
	const header = JSON.stringify([1, head.point.id, head.point.gen, head.size, head.identity, head.blocks]);
	return `content-1-${new Sha256().update(new TextEncoder().encode(header + "\n")).update(rows).hex()}`;
}

const hash = async (bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> =>
	new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

/** A lost or partial cache costs a new scan. Only the layer header can accept an ID. */
export async function readProof(be: Backend, pack: Base): Promise<BaseProof | undefined> {
	try {
		const f = await be.open(CACHE, false);
		try {
			let count = 0;
			for (let c = pack.next(0); c >= 0; c = pack.next(c + 1)) count++;
			if (f.getSize() !== ID_BYTES + ROW * count) return;
			const name = new Uint8Array(ID_BYTES);
			if (readFully(f, name, 0) !== name.length) return;
			const id = new TextDecoder().decode(name);
			if (!/^content-1-[0-9a-f]{64}$/.test(id)) return;
			const rows = new Uint8Array(ROW * count);
			if (readFully(f, rows, ID_BYTES) === rows.length) return { format: 1, id, rows };
		} finally {
			f.close();
		}
	} catch {
		// Opening the source still works when the optional cache is unavailable.
	}
}

export async function keepProof(be: Backend, proof: BaseProof): Promise<void> {
	try {
		const f = await be.open(CACHE, true);
		try {
			writeFully(f, new TextEncoder().encode(proof.id), 0);
			writeFully(f, proof.rows, ID_BYTES);
			f.truncate(ID_BYTES + proof.rows.length);
			f.flush();
		} finally {
			f.close();
		}
	} catch {
		// The next open verifies the source again if this write was interrupted.
	}
}

class ProofWriter {
	#pages: Uint8Array<ArrayBuffer>[] = [];
	#count = 0;

	async add(cluster: number, mask: number, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
		const at = this.#count++ * ROW % PAGE;
		if (!at) this.#pages.push(new Uint8Array(PAGE));
		const page = this.#pages.at(-1)!, view = new DataView(page.buffer, at, ROW);
		view.setUint32(0, cluster, true);
		view.setUint32(4, mask, true);
		page.set(await hash(bytes), at + 8);
	}

	end(head: Header): BaseProof {
		const rows = new Uint8Array(this.#count * ROW);
		for (const [i, page] of this.#pages.entries()) rows.set(page.subarray(0, rows.length - i * PAGE), i * PAGE);
		return { format: 1, id: idOf(head, rows), rows };
	}
}

export function proveExport(source: Source): { source: Source; proof: () => BaseProof } {
	let result: BaseProof | null = null;
	return {
		source: { async moment() {
			const moment = await source.moment(), writer = new ProofWriter();
			return { ...moment, async *clusters() {
				for await (const item of moment.clusters()) {
					await writer.add(item.c, item.mask, new Uint8Array(item.data));
					yield item;
				}
				result = writer.end(moment);
			} };
		} },
		proof() {
			if (!result) throw new Error("the disk export is incomplete");
			return result;
		},
	};
}

export class ContentBase implements Base {
	readonly #pack: Base;
	readonly proof: BaseProof;
	readonly #rows: DataView;
	readonly id: string;
	readonly #ready = new Map<number, Uint8Array<ArrayBuffer>>();
	readonly #pending = new Map<number, Promise<Uint8Array<ArrayBuffer>>>();

	private constructor(pack: Base, proof: BaseProof) {
		this.#pack = pack;
		this.proof = proof;
		this.id = proof.id;
		this.#rows = new DataView(proof.rows.buffer, proof.rows.byteOffset, proof.rows.byteLength);
	}

	static async open(pack: Base, saved?: BaseProof): Promise<ContentBase> {
		const rows = saved?.rows;
		if (saved?.format === 1 && rows instanceof Uint8Array && rows.length % ROW === 0 && idOf(pack.head, rows) === saved.id) {
			const view = new DataView(rows.buffer, rows.byteOffset, rows.byteLength);
			let at = 0, c = pack.next(0);
			while (c >= 0 && at < rows.length && view.getUint32(at, true) === c && view.getUint32(at + 4, true) === pack.mask(c)) {
				at += ROW;
				c = pack.next(c + 1);
			}
			if (c < 0 && at === rows.length) return new ContentBase(pack, saved);
		}
		const writer = new ProofWriter();
		for (let c = pack.next(0); c >= 0; c = pack.next(c + 1)) {
			let bytes!: Uint8Array<ArrayBuffer>;
			await pack.load(c, (data) => { bytes = new Uint8Array(data); });
			await writer.add(c, pack.mask(c), bytes);
		}
		return new ContentBase(pack, writer.end(pack.head));
	}

	get head() { return this.#pack.head; }
	next(c: number): number { return this.#pack.next(c); }
	mask(c: number): number { return this.#pack.mask(c); }

	async #verify(c: number): Promise<Uint8Array<ArrayBuffer>> {
		let lo = 0, hi = this.#rows.byteLength / ROW;
		while (lo < hi) {
			const mid = Math.floor((lo + hi) / 2);
			if (this.#rows.getUint32(mid * ROW, true) < c) lo = mid + 1;
			else hi = mid;
		}
		const at = lo * ROW;
		if (at >= this.#rows.byteLength || this.#rows.getUint32(at, true) !== c) throw new CorruptDiskError(`the base has no verified cluster ${c}`);
		let bytes!: Uint8Array<ArrayBuffer>;
		await this.#pack.load(c, (data) => { bytes = new Uint8Array(data); });
		const digest = await hash(bytes);
		if (!digest.every((b, i) => b === this.proof.rows[at + 8 + i])) throw new CorruptDiskError(`the base contents changed at cluster ${c}`);
		if (this.#ready.size === READY) this.#ready.delete(this.#ready.keys().next().value!);
		this.#ready.set(c, bytes);
		return bytes;
	}

	async load(c: number, use: (data: Uint8Array) => void): Promise<void> {
		let bytes = this.#ready.get(c);
		if (bytes) {
			this.#ready.delete(c);
			this.#ready.set(c, bytes);
		} else {
			let work = this.#pending.get(c);
			if (!work) {
				work = this.#verify(c).finally(() => { this.#pending.delete(c); });
				this.#pending.set(c, work);
			}
			bytes = await work;
		}
		// A consumer can modify its view. Keep the verified bytes private.
		use(bytes.slice());
	}
}
