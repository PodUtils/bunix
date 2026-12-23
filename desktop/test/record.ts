// SPDX-License-Identifier: 0BSD
// Counts the code that the guest runs in real use, for a pack (aot/). The
// translator is off meanwhile, so this is slow: 5 to 30 minutes for each part.
//
//   node desktop/test/record.ts boot|desktop|firefox|office OUT.json
//
// Environment: see desk.ts. OUT is a test page whose SDK takes packs. For
// firefox, QUERY has a way to the internet. SHOT: a directory for pictures.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { Desk, sleep } from "./desk.ts";

const [what, out] = process.argv.slice(2), SCRIPT = "/usr/lib/podos/web-desktop";
if (!out || !["boot", "desktop", "firefox", "office"].includes(what!)) {
	console.error("usage: record.ts boot|desktop|firefox|office OUT.json");
	process.exit(64);
}
const d = new Desk({ name: `record-${what}`, memMiB: 1536, size: { width: 1366, height: 650 }, query: `record${process.env.QUERY ? `&${process.env.QUERY}` : ""}` });
const say = async (m: string) => console.log(Math.round(await d.eval<number>("performance.now()") / 1000), m);
const calm = (ms = 1500) => d.eval(`lab.calm(${ms}, 0.3, 240000)`).catch(() => say("not calm"));
const windows = () => d.sh("DISPLAY=:0 icesh list 2>/dev/null", "user");
const window = (name: RegExp) => d.until(String(name), async () => name.test(await windows()), 1_800_000, 2000);
const shot = (n: string) => process.env.SHOT ? d.shot(`${process.env.SHOT}/record-${n}.png`) : null;
/** One key after the other, as fast as a slow guest takes them. */
async function type(text: string): Promise<void> {
	for (const c of text) {
		await d.page.keyboard.press(c === " " ? "Space" : /[A-Z]/.test(c) ? `Shift+Key${c}` : c);
		await sleep(150);
	}
	await calm(700);
}
async function run(cmd: string, name: RegExp): Promise<void> {
	assert.equal(await d.sh(`${SCRIPT} run -- ${cmd}`), "");
	await window(name);
	await calm();
	await say(cmd);
}

try {
	await d.start();
	await d.allowClipboard();
	await d.page.goto(d.url);
	// The page waits 30 s for the guest's program, which is too short without the translator. The prompt says the same.
	await d.page.waitForFunction("window.lab && (lab.failed || lab.console.includes('user@'))", null, { timeout: 900_000, polling: 500 });
	assert.equal(await d.eval("lab.failed"), null);
	await d.sh("systemctl is-system-running --wait");
	await say("up");
	await d.overlay();
	if (what !== "boot") {
		assert.match(await d.sh(`${SCRIPT} start; echo rc=$?`), /rc=0/);
		await d.eval("(lab.view.box.focus(), 0)");
		await calm();
		await say("desktop");
	}
	if (what === "desktop") {
		await d.page.mouse.click(35, 634);
		await calm();
		for (let i = 0; i < 6; i++) await d.page.keyboard.press("ArrowUp");
		await d.page.keyboard.press("Escape");
		for (const [cmd, name, close] of [["l3afpad", /Untitled/, "Alt+F4"], ["lxterminal", /user@|LXTerminal/i, "Alt+F4"], ["pcmanfm /home/user", /\buser\b/, "Alt+F4"]] as const) {
			await run(cmd, name);
			await type("the quick brown fox jumps ");
			if (cmd === "l3afpad") for (const k of ["Control+a", "Control+c", "End", "Control+v", "Control+v", "Control+s"]) {
				await d.page.keyboard.press(k);
				await calm(700);
			}
			await shot(cmd.split(" ")[0]!);
			if (cmd === "l3afpad") await d.page.keyboard.press("Escape");
			await d.page.keyboard.press(close);
			await calm();
			await d.sh(`pkill -x ${cmd.split(" ")[0]}; true`);
		}
	}
	if (what === "firefox") {
		await run("firefox-esr", /Mozilla Firefox/);
		await shot("firefox");
		for (const url of ["https://example.com/", "https://en.wikipedia.org/wiki/Portal:Current_events"]) {
			await d.page.keyboard.press("Control+l");
			await type(url.replace(":", ":"));
			await d.page.keyboard.press("Enter");
			await sleep(15_000);
			await calm();
			await say(url);
			await shot(`firefox-${new URL(url).hostname}`);
		}
		await d.page.mouse.move(600, 350);
		for (let i = 0; i < 15; i++) {
			await d.page.mouse.wheel(0, 200);
			await sleep(1500);
		}
		await calm();
		await say("scrolled");
	}
	if (what === "office") {
		await run("libreoffice --norestore --writer", /LibreOffice Writer/);
		await type("A sentence that somebody types. ");
		await shot("writer");
		await d.sh("pkill soffice; true");
		await calm();
		await run("libreoffice --norestore --calc", /LibreOffice Calc/);
		for (const c of ["12", "30", "=A1+A2"]) {
			await type(c.replace("A1+A2", "a1+a2"));
			await d.page.keyboard.press("Enter");
		}
		await calm();
		await shot("calc");
	}
	const s = JSON.parse(await d.eval<string>("lab.machine.ask(\"packs\")")) as { profile?: { counts: object } };
	assert.ok(s.profile, "no profile: is this a page and a kernel for packs?");
	writeFileSync(out, JSON.stringify(s.profile));
	await say(`${out}: ${Object.keys(s.profile.counts).length} pages`);
} catch (e) {
	console.log("FAIL", String((e as Error).stack).slice(0, 800));
	await shot(`${what}-fail`)?.catch(() => {});
	process.exitCode = 1;
} finally {
	await d.close();
}
