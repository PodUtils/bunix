// SPDX-License-Identifier: 0BSD
// The status line: memory in use and given back, space on the drive, and the
// state of the network.

import type { MachineStats } from "../../mem/src/machine.ts";
import type { NetReport } from "./net-worker.ts";
import type { Session } from "./session.ts";
import { el } from "./ui.ts";
import { netWord, size } from "./words.ts";

/** What the page says about the memory. `back` is the sum of all compactions of this visit. */
export function memoryText(used: number, back: number): string {
	return `Memory: ${size(used)}${back >= 1e6 ? `, ${size(back)} given back` : ""}`;
}

export class Status {
	#back = 0;
	#net: NetReport | null = null;

	constructor() {
		for (const t of ["online", "offline"]) addEventListener(t, () => this.net(this.#net));
	}

	start(s: Session): void {
		this.#back = 0;
		s.addEventListener("compaction", (e) => {
			const c = (e as CustomEvent<{ before: number; after: number }>).detail;
			this.#back += Math.max(0, c.before - c.after);
		});
		void s.machine?.refresh().catch(() => {});
	}

	machine(x: MachineStats): void {
		if (x.guest) el("s-mem").textContent = memoryText(x.peakUsed + x.hostCacheBytes, this.#back);
		el("s-disk").textContent = `Drive: ${size(x.dataBytes + (x.image?.storeBytes ?? 0))}`;
	}

	net(r: NetReport | null): void {
		this.#net = r;
		el("s-net").textContent = netWord(r, navigator.onLine);
		el("s-net").dataset.state = navigator.onLine ? r?.relay ?? "idle" : "off";
	}
}
