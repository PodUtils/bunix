// SPDX-License-Identifier: 0BSD
// A program of the guest in a browser window of its own: the module that such
// a window loads (app/src/windows/view.ts). It comes from the same part of the
// release as the desktop, so both sides always speak the same version.
// surfaces.ts has the other end of the port.

import { Pane } from "./pane.ts";
import type { FromPane, ToPane } from "./pane-messages.ts";
import { PanePort } from "./pane-port.ts";
import type { DisplayId } from "./protocol.ts";

export type ToMount =
	| { t: "start"; display: DisplayId }
	| { t: "pane"; m: ToPane }
	/** The program fills the display. Until then one sees the desktop behind it. */
	| { t: "placed" }
	/** Something of the desktop for the user: with `yes` it is a question. A note without a text takes an earlier one away. */
	| { t: "note"; id: number; text: string; yes: string; no: string }
	/** The pictures of the display, from the worker that runs now. */
	| { t: "pictures"; port: MessagePort };

/** What a viewer answers, beside the messages of its pane. */
export type FromMount = FromPane | { t: "answer"; id: number; yes: boolean };

export interface Mounted {
	focus(): void;
	close(): void;
	/** The pictures come in shared memory. null: not known yet. */
	readonly shared: boolean | null;
}

export interface MountOptions {
	label: string;
	painter?: "auto" | "webgl2" | "2d";
	/** The first picture of the program is there. */
	onPicture?: () => void;
	/** Ctrl+Alt+End: the user wants the controls of the window. */
	onControls?: () => void;
	onDraw?: (at: number) => void;
	/** Say this to the user. Without `yes` there is nothing to answer. An empty text takes the note with this number away. */
	onNote?: (n: { id: number; text: string; yes: string; no: string; answer: (yes: boolean) => void }) => void;
}

/** Show the program behind `port` in `box`. */
export function mount(box: HTMLElement, port: MessagePort, o: MountOptions): Mounted {
	let pane: Pane | null = null, pictures: PanePort | null = null, placed = false, seen = false;
	const look = () => {
		if (seen || !placed || !pane?.screen) return;
		seen = true;
		o.onPicture?.();
	};
	const early: MessagePort[] = [];
	const out = (m: FromPane) => {
		if (m.t === "settings") return o.onControls?.();
		if (!pictures?.out(m)) port.postMessage(m);
	};
	port.onmessage = ({ data }: MessageEvent<ToMount>) => {
		if (data.t === "start") {
			pane?.close();
			pictures?.close();
			pane = new Pane(box, {
				display: data.display, label: o.label, painter: o.painter ?? "auto", out,
				onDraw: (_, at) => {
					o.onDraw?.(at);
					look();
				},
			});
			pictures = new PanePort(pane);
			for (const p of early.splice(0)) pictures.connect(p);
			if (document.hasFocus()) box.focus();
		} else if (data.t === "placed") {
			placed = true;
			// The program draws after the move, and a program that has drawn already draws nothing more.
			setTimeout(look, 100);
		} else if (data.t === "pane") pane?.take(data.m);
		else if (data.t === "note") o.onNote?.({ ...data, answer: (yes) => port.postMessage({ t: "answer", id: data.id, yes } satisfies FromMount) });
		else if (pictures) pictures.connect(data.port);
		else early.push(data.port);
	};
	return {
		focus: () => box.focus(),
		close() {
			port.onmessage = null;
			port.close();
			pictures?.close();
			pane?.close();
			pane = null;
		},
		get shared() {
			return pictures?.shared ?? null;
		},
	};
}
