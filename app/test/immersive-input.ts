// SPDX-License-Identifier: 0BSD
import type { Page } from "./chrome.ts";

interface TextEvent {
	type: string;
	trusted: boolean;
	data: string | null;
	inputType: string;
	code: string;
	key: string;
}

type Trace = { target: string; events: TextEvent[] };
type InputWindow = Window & { finishLayoutTrace?: () => Trace };

/** Observe the original input element until the native driver restores the layout. */
export async function traceLayoutInput(p: Pick<Page, "evaluate">, press: () => Promise<void>, report: (trace: Trace) => void): Promise<void> {
	await p.evaluate(() => {
		const target = document.activeElement;
		if (!target) throw new Error("No focused input target");
		const controller = new AbortController();
		const events: TextEvent[] = [];
		for (const type of ["keydown", "compositionstart", "compositionupdate", "compositionend", "beforeinput", "input"]) {
			window.addEventListener(type, event => {
				if (event.target !== target || (!event.isTrusted && type !== "compositionend")) return;
				const keyboard = event instanceof KeyboardEvent ? event : null;
				if (keyboard?.repeat) return;
				events.push({
					type, trusted: event.isTrusted, code: keyboard?.code ?? "", key: keyboard?.key ?? "",
					data: event instanceof InputEvent || event instanceof CompositionEvent ? event.data : null,
					inputType: event instanceof InputEvent ? event.inputType : "",
				});
			}, { capture: true, signal: controller.signal });
		}
		(window as InputWindow).finishLayoutTrace = () => {
			controller.abort();
			delete (window as InputWindow).finishLayoutTrace;
			return { target: target.tagName + (target.id ? "#" + target.id : ""), events };
		};
	});
	try {
		await press();
	} finally {
		report(await p.evaluate(() => (window as InputWindow).finishLayoutTrace!()));
	}
}

export function compositionCommit(events: readonly TextEvent[]): string {
	let composing = false, inserted: string | null = null, commit = "";
	for (const event of events) {
		if (event.trusted && event.type === "compositionstart") {
			composing = true;
			inserted = null;
		}
		if (composing && event.trusted && event.type === "input" && event.inputType === "insertCompositionText") inserted = event.data;
		if (event.type === "compositionend") {
			// Chromium can mark the end untrusted after trusted composition input.
			if (event.data && (event.trusted || (composing && inserted === event.data))) commit = event.data;
			composing = false;
		}
	}
	return composing ? "" : commit;
}

/** Keep each event short enough for a Windows runner log. */
export function printInputTrace(path: string, trace: Trace): void {
	console.log("IME", path, trace.target, trace.events.length, "events");
	for (const event of trace.events) {
		const data = JSON.stringify(event.data).replace(/[^ -~]/g, ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
		console.log("IME", path, event.type, event.trusted ? "trusted" : "untrusted", event.inputType || event.code, event.key, data);
	}
}
