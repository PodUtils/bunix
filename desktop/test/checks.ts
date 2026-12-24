// SPDX-License-Identifier: 0BSD
// What product.ts and input.ts share: one machine with its desktop, and checks
// of which each can fail alone.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Desk, sleep } from "./desk.ts";

export const SCRIPT = "/usr/lib/podos/web-desktop";
const only = new Set(process.argv.slice(2));
export const d = new Desk({ name: process.argv[1]!.split(/[\\/]/).at(-1)!.replace(".ts", ""), memMiB: Number(process.env.MEM ?? 1024), query: process.env.QUERY, size: { width: 1280, height: 700 }, paint: "webgl2" });
export const user = (cmd: string) => d.sh(`export XDG_RUNTIME_DIR=/run/user/1000 DISPLAY=:0; ${cmd}`, "user");
export const agentUp = () => d.until("the agent", () => d.eval("lab.view.agent.up"), 60_000);
/** The part of the screen that has another colour than the desktop itself, 0 to 1. */
let failed = 0, passed = 0;
export async function check(name: string, fn: () => Promise<unknown>): Promise<void> {
	if (only.size && !only.has(name)) return;
	const t = Date.now();
	try {
		const note = await fn();
		passed++;
		console.log(`ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)${note ? `: ${note}` : ""}`);
	} catch (e) {
		failed++;
		console.log(`FAIL ${name}: ${(e as Error).message.slice(0, 1500)}`);
	}
	if (process.env.SHOT) await d.shot(`${process.env.SHOT}/${name}.png`).catch(() => {});
}

export async function startDesktop(): Promise<number> {
	const r = await d.eval<{ out: string; ms: number }>(`(async () => { const t = performance.now(), out = await lab.sh("${SCRIPT} start; echo rc=$?"); return { out, ms: performance.now() - t }; })()`);
	assert.match(r.out, /rc=0/, r.out);
	await agentUp();
	// As part.ts does when the desktop is ready.
	await d.eval("(lab.view.box.focus(), 0)");
	return Math.round(r.ms);
}

/** An image with the look must show it, unless the user has chosen the simple one ("web-desktop look simple"). */
const LOOK = "test -x /usr/bin/web-desktop-shell && ! test -e /etc/systemd/user/web-desktop-shell.service && echo look; true";
/** The middle of the start button. The taskbar says it; the plain panel has it at the left end. */
export async function startButton(): Promise<{ x: number; y: number }> {
	if ((await d.sh(LOOK)).trim() !== "look") return { x: 35, y: await d.eval<number>("lab.view.screen.height") - 16 };
	const [x, y, w, h] = await d.until("the taskbar of the look", async () => { const at = (await user("web-desktop-shell where 2>/dev/null || true")).trim().split(/\s+/).map(Number); return at.length === 4 && at; }, 20_000);
	return { x: x! + w! / 2, y: y! + h! / 2 };
}
/** Open the start menu with the mouse, and close it. Says how long it took to come, in ms. */
export async function clickStart(): Promise<number> {
	const b = await startButton(), above = () => d.eval<string>(`lab.pixels({ x: ${Math.max(10, Math.round(b.x) - 50)}, y: ${Math.round(b.y) - 180}, width: 100, height: 120 }).join()`);
	const before = await above(), t = Date.now();
	await d.page.mouse.click(b.x, b.y);
	await d.until("the start menu", async () => await above() !== before, 15_000);
	const ms = Date.now() - t;
	await sleep(500);
	await d.page.keyboard.press("Escape");
	await d.until("the menu goes", async () => await above() === before, 15_000);
	return ms;
}
/** The user has read the note of the first start. */
export const noNote = () => user("mkdir -p ~/.config/bunix && echo 'welcome 0' >~/.config/bunix/look.conf");

/** Put a program of this directory into /tmp of the guest. */
export const program = (name: string) => d.sh(`echo ${readFileSync(new URL(name, import.meta.url)).toString("base64")} | base64 -d >/tmp/${name}; chmod 644 /tmp/${name}`);

/** Put a program that build.sh lab made for the guest into its /tmp. */
export async function binary(name: string): Promise<void> {
	const b = readFileSync(`${process.env.OUT}/${name}`).toString("base64");
	await d.sh(`rm -f /tmp/${name}`);
	for (let i = 0; i < b.length; i += 60_000) await d.sh(`echo ${b.slice(i, i + 60_000)} | base64 -d >>/tmp/${name}`);
	await d.sh(`chmod 755 /tmp/${name}`);
}

/** The text of the editor, through the clipboard of the page. */
export async function copyAll(want: (s: string) => boolean, pause = 400): Promise<string> {
	await d.eval("navigator.clipboard.writeText('nothing yet')");
	let got = "";
	for (let i = 0; i < 24; i++) {
		await d.page.keyboard.press("Control+a");
		await d.page.keyboard.press("Control+c");
		await sleep(pause);
		if (want(got = await d.eval<string>("navigator.clipboard.readText()"))) return got;
	}
	return got;
}

export async function freshEditor(): Promise<void> {
	await user("pkill l3afpad; true");
	await d.sh(`${SCRIPT} run -- l3afpad`);
	await d.until("the window of the editor", async () => (await user("timeout 3 icesh -f getWindowTitle 2>/dev/null; true")).includes("(Untitled)"), 90_000);
	await d.eval("lab.calm(700, 0.3)");
}

/** The middle of the first line of the editor, where the text cursor is, in pixels from the top: each look has other bars over it. The lines are 19 apart. */
export async function firstLine(): Promise<number> {
	const rows = () => d.eval<string[]>("Array.from({ length: 120 }, (_, y) => lab.pixels({ x: 14, y: 30 + y, width: 20, height: 1 }).join())"), before = await rows();
	await d.page.keyboard.type("MMMM");
	const changed = await d.until("letters in the editor", async () => { const now = await rows(), n = now.flatMap((r, y) => r === before[y] ? [] : [y]); return n.length > 4 && n; }, 10_000);
	for (let i = 0; i < 4; i++) await d.page.keyboard.press("Backspace");
	await d.eval("lab.calm(500, 0.3)");
	return 30 + Math.round((changed[0]! + changed.at(-1)!) / 2);
}

/** Start the desktop, do the checks, and say how many passed. */
export async function main(checks: () => Promise<void>): Promise<void> {
	try {
		await d.start();
		await d.allowClipboard();
		await d.boot();
		await d.sh("systemctl is-system-running --wait");
		await d.overlay();
		await noNote();
		console.log(`desktop start: ${await startDesktop()} ms`);
		await d.eval("lab.calm(1000, 0.3)");
		await checks();
		console.log(`${passed} passed, ${failed} failed`);
		process.exitCode = failed ? 1 : 0;
	} catch (e) {
		console.log("FAIL:", e);
		await d.shot(`${process.env.WORK}/${d.o.name}-fail.png`).catch(() => {});
		process.exitCode = 1;
	} finally {
		await d.close();
	}
}
