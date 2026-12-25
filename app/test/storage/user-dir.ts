// SPDX-License-Identifier: 0BSD
// Give a disposable native folder to the browser tests.

import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Chrome, type Page } from "../chrome.ts";

const nativeEdge = () => process.platform === "win32" && process.env.BUNIX_EDGE_FOLDER_TEST === "1";

export function launchFolderBrowser(profile: string): Promise<Chrome> {
	return Chrome.launch(profile, { headless: !nativeEdge() });
}

export function allow(profile: string, origin: string, paths: { path: string; directory: boolean; write?: boolean }[]): void {
	if (nativeEdge()) {
		mkdirSync(profile, { recursive: true });
		return;
	}
	const last_modified = String((Date.now() + 11644473600000) * 1000), key = `${origin},*`;
	const objects = paths.map((p) => ({ path: realpathSync(p.path), "display-name": p.path.split(/[\\/]/).at(-1), "is-directory": p.directory, readable: true, writable: p.write ?? true }));
	mkdirSync(join(profile, "Default"), { recursive: true });
	writeFileSync(join(profile, "Default/Preferences"), JSON.stringify({ profile: { content_settings: { exceptions: {
		file_system_access_extended_permission: { [key]: { last_modified, setting: 1 } },
		file_system_access_chooser_data: { [key]: { last_modified, setting: { "chosen-objects": objects } } },
	} } } }), "utf8");
}

export async function drop(b: Chrome, p: Page, path: string): Promise<void> {
	await p.evaluate(`(() => { globalThis.dropped = null; const over = (e) => e.preventDefault(); addEventListener("dragover", over);
		addEventListener("drop", async (e) => { e.preventDefault(); removeEventListener("dragover", over); globalThis.dropped = await e.dataTransfer.items[0].getAsFileSystemHandle(); }, { once: true }); })()`);
	const c = await b.ctx.newCDPSession(p);
	try {
		const data = { items: [], files: [realpathSync(path)], dragOperationsMask: 1 };
		for (const type of ["dragEnter", "dragOver", "drop"]) await c.send("Input.dispatchDragEvent", { type, x: 200, y: 200, data });
		await p.waitForFunction("globalThis.dropped", undefined, { timeout: 10_000 });
	} finally {
		await (c as { detach?(): Promise<void> }).detach?.();
	}
	if (!nativeEdge()) return;
	const permission = await p.evaluate('dropped.queryPermission({mode:"readwrite"})');
	console.log(`Edge folder permission before use: ${permission}`);
	if (permission === "granted") return;
	await p.evaluate(`(() => {
		window.folderTestAnswer = null;
		const button = document.createElement("button");
		button.id = "folder-test-permission";
		button.textContent = "Allow the temporary test folder";
		button.style.cssText = "position:fixed;inset:8px auto auto 8px;z-index:2147483647";
		button.onclick = async () => {
			try { window.folderTestAnswer = await dropped.requestPermission({mode:"readwrite"}); }
			catch (e) { window.folderTestAnswer = e.name; }
			finally { button.remove(); }
		};
		(document.querySelector("dialog[open]") || document.body).append(button);
	})()`);
	console.log("Allow the temporary folder in Edge. Choose Allow on every visit if offered.");
	await p.click("#folder-test-permission");
	await p.waitForFunction("window.folderTestAnswer !== null", undefined, { timeout: 120_000 });
	const answer = await p.evaluate("window.folderTestAnswer");
	if (answer !== "granted") throw new Error(`Edge returned ${answer} for the temporary folder`);
}
