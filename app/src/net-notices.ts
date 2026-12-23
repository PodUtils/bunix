// SPDX-License-Identifier: 0BSD
// What the page says about the network of Linux: a relay that is down, and a
// program that needs one.

import type { NetReport } from "./net-worker.ts";
import { dropNotice, notice } from "./ui.ts";
import { refusedText, words } from "./words.ts";

export class NetNotices {
	#told = false;
	#relay = "";
	readonly #set: () => void;

	/** `set`: the user wants to set a relay. */
	constructor(set: () => void) {
		this.#set = set;
	}

	/** `typed`: the user works in this visit. A service of the system alone is no reason for a notice. */
	report(r: NetReport, typed: boolean): void {
		const x = r.refused;
		if (r.relay === "on") dropNotice("relay-down");
		if (r.relay === "down" && this.#relay !== "down" && typed && navigator.onLine) notice("relay-down", words.relayDown);
		this.#relay = r.relay;
		if (!x || !typed || this.#told) return;
		// One notice for each visit is enough: the status line stays.
		this.#told = true;
		notice("relay", refusedText(x.host, x.port), [{ text: words.setRelay, run: this.#set }]);
	}
}
