// SPDX-License-Identifier: 0BSD
// The frame around each page of setup: the list of steps at the side, the
// page, and its buttons at the bottom. The stage stays the same element
// from the first page to the last.

import type { Release } from "../release.ts";
import { scene } from "../scene.ts";
import { h } from "./dom.ts";
import { text } from "./words.ts";

export const PAGES = ["welcome", "system", "use", "features", "pc", "summary", "progress", "ready"] as const;
export type Page = (typeof PAGES)[number];

export interface View {
	title: string;
	lead?: string;
	body: Node[];
	main?: { text: string; run: () => void };
	/** The quieter buttons after it. */
	side?: Node[];
	/** What stands below the buttons. */
	after?: Node[];
}

export const plain = (name: string, onclick: () => void, id?: string): HTMLButtonElement => h("button", { className: "plain", onclick, id }, name);

/** The pages of this release: a question with one answer is not asked. */
export function pagesOf(r: Release, system: string): Page[] {
	const all = r.systems[system]!.features ?? {};
	return PAGES.filter((p) => p !== "ready" && !(
		p === "system" && Object.keys(r.systems).length < 2 || p === "use" && !all.desktop || p === "features" && !Object.keys(all).some((id) => id !== "desktop")
	));
}

/** The three places of the frame, made once. */
function slots(root: HTMLElement): { rail: HTMLElement; main: HTMLElement } {
	if (!root.querySelector(":scope > .stage")) root.replaceChildren(
		h("nav", { className: "setup-rail", "aria-label": text.railLabel }), h("div", { className: "stage", "aria-hidden": "true" }), h("div", { className: "setup-main" }),
	);
	return { rail: root.querySelector(":scope > .setup-rail")!, main: root.querySelector(":scope > .setup-main")! };
}

/** All steps, as in an installer: where the user is, and what comes. */
function steps(all: Page[], at: number): Node[] {
	return [
		h("p", { className: "setup-brand" }, "bunix"),
		h("ol", {}, all.map((p, i) => h("li", { "data-s": i < at ? "done" : i === at ? "now" : "next", "aria-current": i === at && "step" }, text.pages[p]))),
	];
}

/** The title and the content of a page. */
export const drawView = (v: View, count = ""): HTMLElement => h("div", { className: "setup-page" },
	count && h("p", { className: "setup-count" }, count), h("h1", { id: "setup-title", tabindex: -1 }, v.title), v.lead && h("p", { className: "lead" }, v.lead), ...v.body,
);

/** A double-click on Next can land on Install when the next page appears. */
const once = (run: () => void) => (e: MouseEvent) => { if (e.detail < 2) run(); };

/** Put a page into `root`. The page "ready" is after the last step. */
export function drawFrame(root: HTMLElement, all: Page[], page: Page, v: View): void {
	const at = page === "ready" ? all.length : all.indexOf(page);
	const showTitle = page !== root.dataset.page || document.activeElement?.id === "setup-title";
	root.dataset.page = page;
	scene.tell({ page });
	const { rail, main } = slots(root);
	rail.replaceChildren(...steps(all, at));
	main.replaceChildren(
		drawView(v, at < all.length ? text.stepOf(at + 1, all.length) : ""),
		(v.main || v.side) && h("div", { className: "setup-nav" }, v.main && h("button", { className: "main", id: "setup-next", onclick: once(v.main.run) }, v.main.text), v.side ?? []) || "",
		v.after && h("div", { className: "setup-after" }, v.after) || "",
	);
	if (showTitle) main.querySelector("h1")?.scrollIntoView({ block: "nearest" });
}
