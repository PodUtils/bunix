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
export const covered = (r: string) => d.eval<number>(`(() => { if (!lab.view.screen) return 0; const p = lab.pixels(${r}), s = lab.view.screen, w = lab.pixels({ x: s.width - 4, y: 4, width: 1, height: 1 })[0]; return p.filter((c) => c !== w).length / p.length; })()`);
/** A part of the start menu that it covers with few programs too. */
export const MENU = "{ x: 10, y: lab.view.screen.height - 200, width: 100, height: 150 }";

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

export async function clickStart(): Promise<void> {
	const h = await d.eval<number>("lab.view.screen.height");
	await d.page.mouse.click(35, h - 16);
	await d.until("the start menu", async () => await covered(MENU) > 0.5, 15_000);
	await d.page.keyboard.press("Escape");
	await d.until("the menu goes", async () => await covered(MENU) < 0.05, 15_000);
}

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
	await d.until("the window of the editor", async () => await covered("{ x: 200, y: 100, width: 300, height: 200 }") > 0.9 || await covered("{ x: 20, y: 20, width: 300, height: 200 }") > 0.9, 90_000);
	await d.eval("lab.calm(700, 0.3)");
}

/** Start the desktop, do the checks, and say how many passed. */
export async function main(checks: () => Promise<void>): Promise<void> {
	try {
		await d.start();
		await d.allowClipboard();
		await d.boot();
		await d.sh("systemctl is-system-running --wait");
		await d.overlay();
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
