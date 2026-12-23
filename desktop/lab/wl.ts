// SPDX-License-Identifier: 0BSD
// The other way to show the guest: each window of a program is an element of
// the page, and the page is the compositor (wland).
import { createStreamLink, createWland } from "wland/client";
import type { Lab } from "./lab.ts";

export async function start(lab: Lab): Promise<void> {
	document.getElementById("desk")!.hidden = true;
	const box = document.body.appendChild(document.createElement("div"));
	box.style.cssText = "position:absolute;inset:0;background:#2b5a84";
	let next: ((s: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }) => void) | null = null;
	const early: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }[] = [];
	lab.view.onWindows = (readable, writable) => {
		lab.log.push("windows: the relay called");
		if (next) next({ readable, writable });
		else early.push({ readable, writable });
	};
	async function* streams() {
		for (;;) yield early.shift() ?? await new Promise<{ readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }>((r) => (next = r));
	}
	const wl = await createWland({
		container: box, link: createStreamLink(streams()), wasm: new URL("wland.wasm", import.meta.url), webgl: "auto",
		onEvent: (e) => {
			if (e.type === "commit") lab.drawn([{ x: 0, y: 0, width: innerWidth, height: innerHeight }], performance.now());
			else if (e.type === "log") lab.log.push(String((e as unknown as { line?: string }).line));
		},
	});
	(lab as unknown as { wl: unknown }).wl = wl;
}
