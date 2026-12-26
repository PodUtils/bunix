// SPDX-License-Identifier: 0BSD
// A folder that the page may read and write, without the dialog of the
// browser: a profile with the permission in it, and a folder that is dropped
// on the page. The handle is the same as that of the picker. The dialog
// itself is not tested.

import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Chrome, Page } from "../chrome.ts";

/** Before the first start of the browser: `folders` and `files` may be used by the page at `origin`. */
export function allow(profile: string, origin: string, paths: { path: string; directory: boolean; write?: boolean }[]): void {
	const last_modified = String((Date.now() + 11644473600000) * 1000), key = `${origin},*`;
	const objects = paths.map((p) => ({ path: realpathSync(p.path), "display-name": p.path.split(/[\\/]/).at(-1), "is-directory": p.directory, readable: true, writable: p.write ?? true }));
	mkdirSync(join(profile, "Default"), { recursive: true });
	writeFileSync(join(profile, "Default/Preferences"), JSON.stringify({ profile: { content_settings: { exceptions: {
		file_system_access_extended_permission: { [key]: { last_modified, setting: 1 } },
		file_system_access_chooser_data: { [key]: { last_modified, setting: { "chosen-objects": objects } } },
	} } } }));
}

/** Drop a file or a folder on the page. The handle is in globalThis.dropped. */
export async function drop(b: Chrome, p: Page, path: string): Promise<void> {
	await p.evaluate(`(() => { globalThis.dropped = null; const over = (e) => e.preventDefault(); addEventListener("dragover", over);
		addEventListener("drop", async (e) => { e.preventDefault(); removeEventListener("dragover", over); globalThis.dropped = await e.dataTransfer.items[0].getAsFileSystemHandle(); }, { once: true }); })()`);
	const c = await b.ctx.newCDPSession(p), data = { items: [], files: [realpathSync(path)], dragOperationsMask: 1 };
	for (const type of ["dragEnter", "dragOver", "drop"]) await c.send("Input.dispatchDragEvent", { type, x: 200, y: 200, data });
	await p.waitForFunction("globalThis.dropped", null, { timeout: 10_000 });
}
