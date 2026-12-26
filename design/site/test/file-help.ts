// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { words } from "../../../app/src/words.ts";
import { savedFile } from "./saved-file.ts";

export async function checkFileHelp(launched: Page, origin: string): Promise<void> {
	await launched.addInitScript(() => {
		Object.defineProperty(window, "launchQueue", { configurable: true, value: {
			setConsumer(consume: (p: { files: { name: string; kind: string; getFile(): Promise<File> }[] }) => void) {
				document.documentElement.dataset.fileConsumer = "ready";
				consume({ files: [{ name: "letter.bunix", kind: "file", async getFile() { return new File(["incomplete"], "letter.bunix"); } }] });
				window.addEventListener("test-file-launch", event => {
					consume({ files: [(event as CustomEvent<FileSystemFileHandle>).detail] });
				});
			},
		} });
	});
	await launched.goto(origin + "/?home&open-file");
	await launched.locator("#setup-file").waitFor({ timeout: 60000 }).catch(async error => {
		const state = await launched.locator("body").innerText();
		throw new Error(`The file launch did not reach welcome at ${launched.url()}\n${state}`, { cause: error });
	});
	assert.equal(await launched.locator("html").getAttribute("data-file-consumer"), "ready", "the installed app receives the saved file");
	await launched.getByText(words.badFile, { exact: true }).waitFor();
	assert.equal(await launched.evaluate(async () => {
		const app = (window as unknown as { bunix: { machines: { list(): Promise<unknown[]> } } }).bunix;
		return (await app.machines.list()).length;
	}), 0);
	const saved = Buffer.from(await (await savedFile(42)).arrayBuffer()).toString("base64");
	await launched.evaluate(async bytes => {
		const root = await navigator.storage.getDirectory();
		const handle = await root.getFileHandle("work.bunix", { create: true });
		const writer = await handle.createWritable();
		await writer.write(Uint8Array.from(atob(bytes), c => c.charCodeAt(0)));
		await writer.close();
		window.dispatchEvent(new CustomEvent("test-file-launch", { detail: handle }));
	}, saved);
	await launched.locator("#d-ask[open]").waitFor();
	assert.equal(await launched.locator("#open-source").innerText(), "work.bunix");
	assert.equal(await launched.locator("#ask-yes").innerText(), words.openYes);
	await launched.locator("#d-ask button[value=close]").click();
	assert.equal(await launched.evaluate(async () => {
		const app = (window as unknown as { bunix: import("../../../app/src/main.ts").App }).bunix;
		return (await app.machines.list()).length;
	}), 0, "cancelling the file launch leaves the library empty");
	// The copy has a valid disk but names a system image absent from this site.
	await launched.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		const handle = await root.getFileHandle("work.bunix");
		window.dispatchEvent(new CustomEvent("test-file-launch", { detail: handle }));
	});
	await launched.locator("#ask-yes").click();
	await launched.getByText(words.missingParts, { exact: true }).waitFor();
	const after = await launched.evaluate(async () => {
		const app = (window as unknown as { bunix: import("../../../app/src/main.ts").App }).bunix;
		const root = await navigator.storage.getDirectory();
		const file = await (await root.getFileHandle("work.bunix")).getFile();
		const bytes = new Uint8Array(await file.arrayBuffer());
		return { machines: (await app.machines.list()).length, bytes: Array.from(bytes) };
	});
	assert.equal(after.machines, 0);
	assert.deepEqual(Buffer.from(after.bytes), Buffer.from(saved, "base64"));
	const recovery = launched.locator("#notice-guide");
	assert.equal(await recovery.getAttribute("href"), "help/saving/");
	const [guide] = await Promise.all([launched.waitForEvent("popup"), recovery.click()]);
	await guide.getByRole("heading", { name: "If the other PC cannot open the copy" }).waitFor();
	await guide.close();
}
