// SPDX-License-Identifier: 0BSD
// Whether this Linux starts without internet. For that the image with its layers, the kernel,
// the scripts of its release and the page itself must be in the browser, each
// part compared with its hash. This class also gets what is missing, for as
// long as the page is open: a fault of the site for some minutes must not
// leave a user with half of a system who does not know it.

import type { MachineStats } from "../../mem/src/machine.ts";
import { faultOf } from "../../mem/src/codes.ts";
import { waitForRetry, type Content } from "./content.ts";
import { part, type Digest, type Named, type Release, type System } from "./release.ts";

export interface OfflineState {
	/** All of it is here, and it was compared. Only then may the page say that Linux starts without internet. */
	ready: boolean;
	/** Bytes of the system that are here, and all of them. */
	have: number;
	all: number;
	/** Something is really missing, and the page has looked. Before that it knows nothing, and says nothing. */
	missing: boolean;
	/** The last try for a part failed. The next one comes by itself. */
	waits: boolean;
	/** The site has sent it, and the drive had no room for it. */
	noRoom: boolean;
}

/** The first pause after a part that did not arrive, and the longest one (ms). */
const FIRST = 5000, LONGEST = 5 * 60_000;

export interface OfflineOptions {
	/** The page itself is in this browser: its service worker is active. */
	shell: () => Promise<boolean>;
	log: (line: string) => void;
	/** Wait until the start is over. */
	settle?: () => Promise<void>;
	pause?: (ms: number, stop: AbortSignal) => Promise<void>;
}

export class Offline {
	#o: OfflineOptions;
	/** What a start needs beside the image. */
	#needed: Named[] = [];
	#kept = new Set<Digest>();
	#shell = false;
	#imageBytes = 0;
	#image = { ready: false, have: 0, waits: false, noRoom: false };
	#waits = false;
	/** All parts were looked at one time. And the most that was here: the number never goes back while a machine runs. */
	#looked = false;
	#most = 0;
	#stop = new AbortController();
	#early = new AbortController();

	constructor(o: OfflineOptions) {
		this.#o = o;
	}

	get state(): OfflineState {
		const kept = this.#needed.filter((p) => this.#kept.has(p.digest)), sum = (l: Named[]) => l.reduce((n, p) => n + p.bytes, 0);
		const parts = this.#needed.length > 0 && kept.length === this.#needed.length;
		if (this.#looked) this.#most = Math.max(this.#most, this.#image.have + sum(kept));
		return {
			ready: this.#image.ready && this.#shell && parts, missing: this.#looked && !(this.#image.ready && parts),
			have: this.#most, all: this.#imageBytes + sum(this.#needed), waits: this.#waits || this.#image.waits, noRoom: this.#image.noRoom,
		};
	}

	/** What the machine says about its image. */
	stats(x: MachineStats): void {
		const i = x.image;
		this.#image = { ready: x.offline, have: x.offline ? this.#imageBytes : i ? Math.round(i.chunks / Math.max(1, i.total) * this.#imageBytes) : 0, waits: !x.offline && (i?.failed ?? 0) > 0, noRoom: !x.offline && !!i?.noRoom };
	}

	/**
	 * Keep the parts of the machine that runs now, of whatever release it is.
	 * True: the kernel, the scripts and the page are here. This ends then, or
	 * at the next call, or at end(). A pack only makes Linux quicker, so it
	 * comes last, and a missing one does not count.
	 */
	async keep(content: Content, release: Release, system: System): Promise<boolean> {
		this.end();
		const stop = this.#stop = new AbortController(), mine = () => this.#stop === stop && !stop.signal.aborted, all = [system.kernel, system.runtime, ...system.packs].map((d) => part(release, d));
		this.#needed = all.slice(0, 2);
		this.#kept.clear();
		// Nothing that another machine said counts for this one.
		this.#shell = this.#looked = false;
		this.#most = 0;
		this.#image = { ready: false, have: 0, waits: false, noRoom: false };
		this.#imageBytes = [system.image, ...system.layers ?? []].reduce((n, d) => n + (release.parts[d]?.bytes ?? 0), 0);
		// The start and the first command of the user come first: this reads the whole kernel.
		await this.#o.settle?.();
		const keep = async (parts: Named[]) => {
			for (const p of parts) {
				if (!mine()) return;
				if (this.#kept.has(p.digest)) continue;
				try {
					// The page promises a start without internet because of the needed ones. A usable entry of the HTTP cache can hide a damaged copy.
					await content.keep(p, this.#needed.includes(p));
					if (mine()) this.#kept.add(p.digest);
				} catch (e) {
					if (mine()) this.#o.log(`a part is not kept: ${faultOf(e).code}: ${faultOf(e).detail}`);
				}
			}
		};
		let packs: Promise<void> | undefined;
		for (let wait = FIRST; mine(); wait = Math.min(LONGEST, wait * 2)) {
			await keep(this.#needed);
			if (!mine()) return false;
			this.#waits = this.#needed.some((p) => !this.#kept.has(p.digest));
			this.#looked = true;
			const shell = await this.#o.shell().catch(() => false);
			if (!mine()) return false;
			this.#shell = shell;
			// A slow pack must leave the page free to retry the parts needed to start.
			packs ??= keep(all.slice(2)).finally(() => { packs = undefined; });
			if (!this.#waits && shell) return true;
			this.#early = new AbortController();
			await (this.#o.pause ?? waitForRetry)(wait, AbortSignal.any([stop.signal, this.#early.signal]));
		}
		return false;
	}

	/** The user wants a try now. */
	retry(): void {
		this.#early.abort();
	}

	end(): void {
		this.#stop.abort();
		this.#waits = false;
	}
}
