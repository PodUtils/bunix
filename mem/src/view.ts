// SPDX-License-Identifier: 0BSD

/** The eyes of the user on the machine. A page, a native window and a test each have their own. */
export interface View {
	readonly hidden: boolean;
	/** Call `fn` after each change. The result ends that. */
	onChange(fn: () => void): () => void;
}

export function documentView(): View {
	if (typeof document === "undefined") return { hidden: false, onChange: () => () => {} };
	return {
		get hidden() { return document.visibilityState === "hidden"; },
		onChange(fn) {
			document.addEventListener("visibilitychange", fn);
			return () => document.removeEventListener("visibilitychange", fn);
		},
	};
}
