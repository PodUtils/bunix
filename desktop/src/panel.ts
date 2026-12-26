// SPDX-License-Identifier: 0BSD
// What lies over the picture of the desktop: the steps of the start, a short
// message, and the settings.

import { layouts, type Layout } from "./keys.ts";
import type { Offered } from "./agent.ts";
import type { DesktopView, Size } from "./view.ts";
import { words } from "./words.ts";

const CSS = `
.dw { font: 15px/1.45 system-ui, sans-serif; color: #1e252c }
.dw [hidden] { display: none !important }
.dw-cover { position: absolute; inset: 0; display: grid; place-items: center; background: var(--ground, #2b5a84) }
.dw-card { background: #f7f8fa; border-radius: 8px; padding: 1.25rem 1.5rem; max-width: 24rem; box-shadow: 0 8px 30px #0005 }
.dw-card h2 { font-size: 1.15rem; margin: 0 0 .6rem }
.dw-card ol { margin: 0; padding-left: 1.2rem }
.dw-card li { color: #7a8591 }
.dw-card li[data-on] { color: #1e252c; font-weight: 600 }
.dw-card button { font: inherit; padding: .35rem .9rem; border-radius: 6px; border: 1px solid #9aa5b1; background: #fff; color: inherit; cursor: pointer }
.dw-card button.main { background: #2b579a; border-color: #2b579a; color: #fff }
.dw-card label { display: grid; gap: .2rem; margin: .7rem 0 }
.dw-card label.row { display: flex; align-items: center; gap: .5rem }
.dw-card select { font: inherit; padding: .3rem; border-radius: 6px; border: 1px solid #9aa5b1; background: #fff; color: inherit }
.dw-note { position: absolute; left: 50%; bottom: 3.2rem; transform: translateX(-50%); background: #1e252c; color: #fff; padding: .5rem .9rem; border-radius: 6px; max-width: 80%; cursor: pointer }
.dw-offers { position: absolute; right: 1rem; top: 1rem; display: grid; gap: .5rem; max-width: min(24rem, 90%) }
.dw-offers .dw-card { padding: .7rem .9rem }
.dw-offers p { margin: 0 0 .5rem; overflow-wrap: anywhere }
.dw dialog { border: 0; padding: 0; background: none }
`;
const KEY = "bunix.desktop";

interface Kept {
	layout?: string;
	size?: Size;
	muted?: boolean;
	/** In full screen the pointer stays on the desktop. */
	inside?: boolean;
}
const kept = (): Kept => {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Kept;
	} catch {
		return {};
	}
};

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, set: Partial<HTMLElementTagNameMap[K]> = {}, ...in_: (Node | string)[]): HTMLElementTagNameMap[K] => {
	const e = Object.assign(document.createElement(tag), set);
	e.append(...in_);
	return e;
};

const sizeOf = (n: number) => (n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1e3)} KB` : `${(n / 1e6).toFixed(1)} MB`);

export class Panel {
	#view: DesktopView;
	#full: () => Promise<void>;
	#root = make("div", { className: "dw" });
	#cover = make("div", { className: "dw-cover" });
	#fetched = make("p", { textContent: "" });
	/** What the start does. A desktop that comes back is there before anybody has read it, so it waits a moment. */
	#card = make("div", { className: "dw-card", hidden: true });
	#cardTimer = setTimeout(() => (this.#card.hidden = false), 1000);
	#steps = new Map<string, HTMLElement>();
	#note = make("div", { className: "dw-note", hidden: true });
	#noteTimer: ReturnType<typeof setTimeout> | undefined;
	/** Questions that wait for the user: files, and a text for the clipboard. */
	#offers = make("div", { className: "dw-offers", role: "status" });
	#copied: HTMLElement | null = null;
	#copiedTimer: ReturnType<typeof setTimeout> | undefined;
	/** Files that wait: they hold memory. */
	#waiting = new Set<Offered>();
	#problem: HTMLElement | null = null;
	#dialog = make("dialog", {});
	#keyboard = make("select", {});
	#small = make("p", { textContent: words.small, hidden: true });
	#guess: Layout | null = null;
	#kept = kept();

	constructor(box: HTMLElement, view: DesktopView, full: () => Promise<void>) {
		this.#view = view;
		this.#full = full;
		this.#root.append(make("style", { textContent: CSS }), this.#offers, this.#cover, this.#note, this.#dialog);
		box.append(this.#root);
		const list = make("ol");
		for (const [k, text] of Object.entries(words.steps)) {
			const li = make("li", { textContent: text });
			this.#steps.set(k, li);
			list.append(li);
		}
		this.#card.append(make("h2", { textContent: words.starts }), list, this.#fetched);
		this.#cover.append(this.#card);
		this.#settings();
		if (this.#kept.size) view.setSize(this.#kept.size);
		view.speaker.muted = this.#kept.muted ?? false;
		view.speaker.onChange = (s) => {
			if (s === "waiting") this.note(words.sound);
		};
		view.addEventListener("settings", () => {
			this.#small.hidden = !view.agent.can.has("small");
			if (!this.#dialog.open) this.#dialog.showModal();
			this.inside();
		});
		this.#dialog.addEventListener("close", () => {
			view.box.focus();
			this.inside();
		});
		view.addEventListener("file", (e) => {
			const f = (e as CustomEvent<Offered>).detail;
			this.#waiting.add(f);
			const end = (then: () => void) => () => {
				this.#waiting.delete(f);
				then();
			};
			this.#ask(words.offer(f.name, sizeOf(f.size)), words.save, end(f.save), end(f.drop));
		});
		view.addEventListener("file-refused", (e) => this.note(words.tooLarge((e as CustomEvent<string>).detail)));
		view.addEventListener("not-copied", (e) => this.note((e as CustomEvent<string>).detail === "long" ? words.copyLong : words.copyOther));
		view.addEventListener("input-waiting", () => this.note(words.inputWaiting));
		view.addEventListener("not-pasted", () => this.note(words.notPasted));
		view.addEventListener("copied", (e) => {
			this.#copied?.remove();
			const card = this.#copied = this.#ask(words.copied((e as CustomEvent<number>).detail), words.take, () => view.agent.acceptCopy());
			clearTimeout(this.#copiedTimer);
			this.#copiedTimer = setTimeout(() => card.remove(), 15_000);
		});
		view.addEventListener("upload", (e) => {
			const upload = (e as CustomEvent<{ name: string; state: "start" | "failed" } | { state: "done"; path: string }>).detail;
			if (upload.state === "done") this.note(words.uploaded(upload.path.slice(upload.path.lastIndexOf("/") + 1)));
			else this.note(upload.state === "start" ? words.upload(upload.name) : words.notUploaded(upload.name));
		});
	}

	steps(now: string): void {
		this.#problem?.remove();
		this.#cover.hidden = this.#card.hidden = false;
		for (const [k, li] of this.#steps) li.toggleAttribute("data-on", k === now);
	}

	fetched(mb: number): void {
		if (mb > 0) this.#fetched.textContent = words.fetched(mb);
	}

	ready(): void {
		clearTimeout(this.#cardTimer);
		this.#problem?.remove();
		this.#cover.hidden = true;
	}

	/** The desktop is not there. `again` starts it. One such message at a time; ready() and steps() take it away. */
	problem(text: string, again?: () => void): void {
		const card = make("div", { className: "dw-card", role: "alert" }, make("p", { textContent: text }));
		this.#problem?.remove();
		if (again) card.append(make("button", { className: "main", textContent: words.again, onclick: () => {
			this.#problem?.remove();
			again();
		} }));
		this.#root.append(this.#problem = make("div", { className: "dw-cover" }, card));
	}

	/** The pointer stays on the desktop in full screen, if the user wants it and nothing on the page waits for a click. */
	inside(): void {
		const i = this.#view.inside;
		i.wanted = !!this.#kept.inside && !!document.fullscreenElement && !this.asks;
		if (i.wanted) void i.take();
		else i.free();
	}

	/** A question or the settings are open: the keyboard belongs to them. */
	get asks(): boolean {
		return this.#dialog.open;
	}

	note(text: string): void {
		this.#note.textContent = text;
		this.#note.hidden = false;
		clearTimeout(this.#noteTimer);
		this.#noteTimer = setTimeout(() => (this.#note.hidden = true), 6000);
		this.#note.onclick = () => (this.#note.hidden = true);
	}

	#ask(text: string, yes: string, take: () => void, leave?: () => void): HTMLElement {
		const end = (then?: () => void) => () => {
			card.remove();
			then?.();
			this.#view.box.focus();
		};
		const card = make("div", { className: "dw-card" }, make("p", { textContent: text }),
			make("button", { className: "main", textContent: yes, onclick: end(take) }), " ", make("button", { textContent: words.no, onclick: end(leave) }));
		this.#offers.append(card);
		return card;
	}

	/** The layout that the browser tells. A choice of the user stays. */
	layout(l: Layout): void {
		this.#guess = l;
		this.#apply();
	}

	#apply(): void {
		const id = this.#kept.layout, l = layouts.find((x) => `${x.layout} ${x.variant}` === id) ?? this.#guess;
		if (!l) return;
		this.#keyboard.value = `${l.layout} ${l.variant}`;
		this.#view.agent.layout(l.layout, l.variant);
	}

	#keep(k: Kept): void {
		Object.assign(this.#kept, k);
		try {
			localStorage.setItem(KEY, JSON.stringify(this.#kept));
		} catch {
			// The choice is good until the page ends.
		}
	}

	#settings(): void {
		this.#keyboard.append(...layouts.map((l) => new Option(l.label, `${l.layout} ${l.variant}`)));
		this.#keyboard.onchange = () => {
			this.#keep({ layout: this.#keyboard.value });
			this.#apply();
		};
		const size = make("select", {}, ...Object.entries(words.sizes).map(([k, v]) => new Option(v, k, false, k === (this.#kept.size ?? "auto"))));
		size.onchange = () => {
			this.#keep({ size: size.value as Size });
			this.#view.setSize(size.value as Size);
		};
		const inside = make("input", { type: "checkbox", checked: this.#kept.inside ?? false });
		inside.onchange = () => this.#keep({ inside: inside.checked });
		const mute = make("input", { type: "checkbox", checked: this.#kept.muted ?? false });
		mute.onchange = () => {
			this.#keep({ muted: mute.checked });
			this.#view.speaker.muted = mute.checked;
		};
		const done = () => {
			this.#dialog.close();
			this.#view.box.focus();
		};
		this.#dialog.append(make("div", { className: "dw-card" },
			make("h2", { textContent: words.settings }),
			make("label", {}, words.keyboard, this.#keyboard),
			make("label", {}, words.size, size),
			make("label", { className: "row" }, mute, words.mute),
			make("label", { className: "row" }, inside, words.inside),
			make("p", { textContent: words.insideHelp }),
			this.#small,
			make("p", { textContent: words.settingsKeys }),
			make("button", { textContent: words.full, onclick: () => {
				done();
				void this.#full();
			} }), " ",
			make("button", { className: "main", textContent: words.close, onclick: done })));
	}

	close(): void {
		clearTimeout(this.#cardTimer);
		clearTimeout(this.#noteTimer);
		clearTimeout(this.#copiedTimer);
		for (const f of this.#waiting) f.drop();
		this.#waiting.clear();
		this.#root.remove();
	}
}
