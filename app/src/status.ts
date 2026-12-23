// SPDX-License-Identifier: 0BSD
// The status line: memory in use and given back, space on the drive, and the
// state of the network.

import type { MachineStats } from "../../mem/src/machine.ts";
import type { NetReport } from "./net-worker.ts";
import { el } from "./ui.ts";
import { netWord, size } from "./words.ts";

/** What the page says about the memory. `back` is the sum of all compactions of this visit. */
export function memoryText(used: number, back: number): string {
	return `Memory: ${size(used)}${back >= 1e6 ? `, ${size(back)} given back` : ""}`;
}

export class Status {
	#net: NetReport | null = null;

	constructor() {
		for (const t of ["online", "offline"]) addEventListener(t, () => this.net(this.#net));
	}

	/** `kept`: the other parts of the system are here too, not only the image. */
	machine(x: MachineStats, back: number, kept: boolean): void {
		if (x.guest) el("s-mem").textContent = memoryText(x.peakUsed + x.hostCacheBytes, back);
		el("s-disk").textContent = `Drive: ${size(x.dataBytes + (x.image?.storeBytes ?? 0))}`;
		document.body.dataset.offline = x.offline && kept ? "ready" : "not-yet";
	}

	net(r: NetReport | null): void {
		this.#net = r;
		el("s-net").textContent = netWord(r, navigator.onLine);
		el("s-net").dataset.state = navigator.onLine ? r?.relay ?? "on" : "off";
	}
}
