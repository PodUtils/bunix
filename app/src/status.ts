// SPDX-License-Identifier: 0BSD
// The status line: memory in use and given back, space on the drive, and the
// state of the network.

import type { MachineStats } from "../../mem/src/machine.ts";
import type { NetReport } from "./net-worker.ts";
import type { OfflineState } from "./offline.ts";
import { el } from "./ui.ts";
import { netWord, size, words } from "./words.ts";

/** What the page says about the memory. `back` is the sum of all compactions of this visit. */
export function memoryText(used: number, back: number): string {
	return `Memory: ${size(used)}${back >= 1e6 ? `, ${size(back)} given back` : ""}`;
}

export class Status {
	#net: NetReport | null = null;

	constructor() {
		for (const t of ["online", "offline"]) addEventListener(t, () => this.net(this.#net));
	}

	machine(x: MachineStats, back: number, offline: OfflineState): void {
		if (x.guest) el("s-mem").textContent = memoryText(x.peakUsed + x.hostCacheBytes, back);
		// A machine has the program of its own release until its next restart, and an older one does not know this number.
		el("s-disk").textContent = x.driveBytes >= 0 ? `Drive: ${size(x.driveBytes)}` : "";
		document.body.dataset.offline = offline.ready ? "ready" : "not-yet";
		const rest = offline.missing ? words.rest(size(offline.have), size(offline.all), offline.waits, offline.noRoom) : "";
		el("s-rest").hidden = !rest;
		el("s-rest").textContent = rest;
	}

	net(r: NetReport | null): void {
		this.#net = r;
		el("s-net").textContent = netWord(r, navigator.onLine);
		el("s-net").dataset.state = navigator.onLine ? r?.relay ?? "on" : "off";
	}
}
