// SPDX-License-Identifier: 0BSD
import type { View } from "../../../mem/src/machine.ts";

/** Supply the same combined view to session saving and machine visibility handling. */
export class ProgramVisibility implements View {
	readonly #page: View;
	readonly #listeners = new Set<() => void>();
	#programs = false;

	constructor(page: View) { this.#page = page; }

	get hidden(): boolean { return this.#page.hidden && !this.#programs; }

	programs(visible: boolean): void {
		if (visible === this.#programs) return;
		this.#programs = visible;
		for (const notify of this.#listeners) notify();
	}

	onChange(fn: () => void): () => void {
		let previous = this.hidden;
		const notify = () => {
			const hidden = this.hidden;
			if (previous === hidden) return;
			previous = hidden;
			fn();
		};
		this.#listeners.add(notify);
		const off = this.#page.onChange(notify);
		return () => {
			off();
			this.#listeners.delete(notify);
		};
	}
}
