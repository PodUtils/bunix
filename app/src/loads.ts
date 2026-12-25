// SPDX-License-Identifier: 0BSD
// The page cannot do anything without its program, app.js. If that does not
// arrive, the page loads again by itself: a bad connection or a disturbed
// cache is often good some seconds later. After the last try the words in
// #wait tell the user what to do. A style sheet that is missing comes again
// without that, because Linux can be running already.

/** The time before each new try (ms). */
export const PAUSES = [500, 3000];

export interface Place {
	/** Of this tab only. */
	store: Pick<Storage, "getItem" | "setItem" | "removeItem">;
	key: string;
	reload(): void;
	after(ms: number, fn: () => void): void;
}

/** The answer: what to do with an element that did not load, and with a page that did. */
export function loads({ store, key, reload, after }: Place) {
	let lost = false, styles = 0;
	return {
		failed(e: { tagName: string; type?: string; rel?: string; cloneNode(): unknown; replaceWith(x: never): void }): void {
			if (e.tagName === "LINK" && e.rel === "stylesheet") {
				const ms = PAUSES[styles++];
				if (ms !== undefined) after(ms, () => e.replaceWith(e.cloneNode() as never));
			} else if (e.tagName === "SCRIPT" && e.type === "module" && !lost) {
				lost = true;
				try {
					const n = Number(store.getItem(key)), ms = PAUSES[n];
					if (ms === undefined) return store.removeItem(key);
					// Without a place for the number, this could go on for ever.
					store.setItem(key, String(n + 1));
					after(ms, reload);
				} catch {}
			}
		},
		loaded(): void {
			try {
				if (!lost) store.removeItem(key);
			} catch {}
		},
	};
}
