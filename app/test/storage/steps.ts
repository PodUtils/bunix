// SPDX-License-Identifier: 0BSD
// What the cases of storage.ts do again and again.

import { Chrome, sleep, Tab, TestSite } from "../site.ts";
import { drop } from "./user-dir.ts";

export interface Ctx {
	s: TestSite;
	b: Chrome;
	t: Tab;
	dir: string;
	/** A folder of the "PC". The page may read and write it. */
	pc: string;
	disk: string;
	/** Start the browser again with the same profile. */
	again(): Promise<void>;
	say(line: string): void;
}

/** Call something of the page (globalThis.bunix). */
export const page = <T>(t: Tab, js: string): Promise<T> => t.p.evaluate(js);

export type CopyNote = { state: string; saved: number; bytes: number; ms: number; error?: { message: string } };
export const state = (c: Ctx) => page<CopyNote>(c.t, "bunix.storage.notes.get('copy')");
export async function wait(c: Ctx, want: string, after: number): Promise<CopyNote> {
	for (const end = Date.now() + 60_000; Date.now() < end; await sleep(100)) {
		const n = await state(c);
		if (n?.state === "failed" && !(n as { disk?: string }).disk) throw new Error(n.error?.message);
		if (n?.state === want && n.saved > after) return n;
	}
	throw new Error(`the copy is ${JSON.stringify(await state(c))}`);
}
/** Give a folder to Linux, as the dialog does. */
export async function add(t: Tab, b: Chrome, path: string): Promise<void> {
	await drop(b, t.p, path);
	await page(t, "bunix.storage.addFolder(dropped, false)");
	for (const end = Date.now() + 30_000; Date.now() < end; await sleep(100)) if (await t.must(`mount | grep -c 'PC/${path.split(/[\\/]/).at(-1)} ' || true`) !== "0") return;
	throw new Error("the folder is not there");
}
