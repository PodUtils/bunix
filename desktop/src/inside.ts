// SPDX-License-Identifier: 0BSD
// The pointer stays on the desktop: for several monitors, and for a user who
// wants the edges of the screen (pointer lock). The browser then hides its
// pointer and only says how far the mouse went. So this file knows where the
// pointer is, and draws it.

/** The picture of the pointer in CSS pixels, "none", or null for the usual arrow. */
export type Drawn = { url: string; width: number; height: number; hotX: number; hotY: number } | "none" | null;
const ARROW: Exclude<Drawn, "none" | null> = { url: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="13" height="20"><path d="M1 1v15l3.5-3 2.5 5.5 2.5-1L7 12h5z" fill="#000" stroke="#fff"/></svg>')}`, width: 13, height: 20, hotX: 1, hotY: 1 };

export class Inside {
	/** The user wants it, and the page is in full screen. */
	wanted = false;
	readonly #box: HTMLElement;
	readonly #picture = document.createElement("div");
	#drawn: Drawn = null;
	/** In CSS pixels from the corner of the box. */
	#x = 0;
	#y = 0;

	constructor(box: HTMLElement, signal: AbortSignal) {
		this.#box = box;
		Object.assign(this.#picture.style, { position: "absolute", left: "0", top: "0", pointerEvents: "none", zIndex: "1" });
		box.ownerDocument.addEventListener("pointerlockchange", () => this.#show(), { signal });
	}

	get on(): boolean {
		return this.#box.ownerDocument.pointerLockElement === this.#box;
	}

	/** Take the pointer, where it is now. The browser can refuse, for example just after the user left: then the next click asks again. */
	async take(e?: MouseEvent): Promise<void> {
		if (!this.wanted || this.on) return;
		if (e) this.#from(e);
		await (this.#box.requestPointerLock() as Promise<void> | undefined)?.catch(() => {});
	}

	/** The pointer is free, and works on the page. */
	free(): void {
		if (this.on) this.#box.ownerDocument.exitPointerLock();
	}

	#from(e: MouseEvent): void {
		const r = this.#box.getBoundingClientRect();
		this.#x = e.clientX - r.left;
		this.#y = e.clientY - r.top;
	}

	/** The mouse moved. */
	moved(e: MouseEvent): void {
		if (!this.on) return this.#from(e);
		const { clientWidth: w, clientHeight: h } = this.#box;
		this.#x = Math.min(w - 1, Math.max(0, this.#x + e.movementX));
		this.#y = Math.min(h - 1, Math.max(0, this.#y + e.movementY));
		this.#put();
	}

	/** Where an event happened: from the corner of the box. */
	at(e: MouseEvent, corner: { left: number; top: number }): { x: number; y: number } {
		return this.on ? { x: this.#x, y: this.#y } : { x: e.clientX - corner.left, y: e.clientY - corner.top };
	}

	draw(d: Drawn): void {
		this.#drawn = d;
		if (this.on) this.#show();
	}

	#put(): void {
		const d = this.#drawn ?? ARROW;
		if (d !== "none") this.#picture.style.transform = `translate(${this.#x - d.hotX}px, ${this.#y - d.hotY}px)`;
	}

	#show(): void {
		const d = this.#drawn ?? ARROW;
		if (!this.on || d === "none") return this.#picture.remove();
		Object.assign(this.#picture.style, { width: `${d.width}px`, height: `${d.height}px`, background: `url("${d.url}") 0 0 / 100% 100% no-repeat` });
		this.#put();
		if (!this.#picture.isConnected) this.#box.append(this.#picture);
	}
}
