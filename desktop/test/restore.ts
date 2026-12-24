// SPDX-License-Identifier: 0BSD
// The desktop comes back: a machine is saved with an open editor, the browser
// ends, and a new browser opens the saved machine, again and again, each time
// with another size of the window. After each return: the picture, the text
// that was typed, the keyboard, the clipboard both ways, the sound, and the
// same process of the editor.
//
//   node desktop/test/restore.ts [ROUNDS] [kill]
//
// `kill`: the browser is killed after the save, and not closed.
// Environment: see desk.ts. IMAGE is an image with the desktop layer.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { Desk, median, sleep } from "./desk.ts";

const rounds = Number(process.argv[2] ?? 20), kill = process.argv[3] === "kill";
const SIZES = [[1366, 650], [1280, 720], [1600, 800], [1024, 600], [1920, 970]] as const;
const SCRIPT = "/usr/lib/podos/web-desktop", WAV = "/usr/share/sounds/alsa/Front_Center.wav";

const d = new Desk({ name: "restore", memMiB: Number(process.env.MEM ?? 768), query: process.env.QUERY });
const now = () => d.eval<number>("performance.now()");
let text = "";

/** Type a line into the editor, and read all of it back through the clipboard of the page. */
async function typeAndRead(line: string): Promise<void> {
	await d.page.keyboard.press("Control+End");
	await d.page.keyboard.type(line, { delay: 40 });
	await d.page.keyboard.press("Enter");
	text += `${line}\n`;
	await copied(text);
}

/** Select all and copy until the page's clipboard has `want`. */
async function copied(want: string): Promise<void> {
	await d.eval("navigator.clipboard.writeText('nothing')");
	let got = "";
	for (let i = 0; i < 40; i++) {
		await d.page.keyboard.press("Control+a");
		await d.page.keyboard.press("Control+c");
		await sleep(250);
		if ((got = await d.eval<string>("navigator.clipboard.readText()")) === want) return;
	}
	assert.equal(got, want, "the text of the editor");
}

/** Colours of the picture: a black or empty screen has one or two. */
const colours = () => d.eval<number>("(() => { const s = lab.view.screen; return s ? new Set(lab.pixels({ x: 0, y: 0, width: s.width, height: s.height })).size : 0; })()");

async function sound(): Promise<void> {
	const played = () => d.eval<number>("lab.view.speaker.frames"), before = await played();
	const r = await d.sh(`aplay -q ${WAV}; echo rc=$?`, "user");
	assert.match(r, /rc=0/, "aplay");
	await d.until("sound on the page", async () => (await played()) > before + 20_000, 8000);
	assert.equal(await d.eval("lab.view.speaker.stats().state"), "running", "the output of the page");
}

/** One click of the wheel in parts: the pointer still has the steps that the host was told of before the save. */
async function wheel(): Promise<void> {
	const small = (Number.parseInt((await d.sh("grep -A9 'kwinput tablet' /proc/bus/input/devices | sed -n 's/^B: REL=//p'")).trim(), 16) & 0x800) !== 0;
	await d.sh(`rm -f /tmp/wheel; echo ${Buffer.from(`import os, select, struct, time
f, sums, end = os.open("/dev/input/event2", os.O_RDONLY), {}, time.time() + 3
open("/tmp/wheel.on", "w")
while time.time() < end:
    if select.select([f], [], [], 0.1)[0]:
        d = os.read(f, 24 * 64)
        for i in range(0, len(d), 24):
            kind, code, value = struct.unpack_from("HHi", d, i + 16)
            if kind == 2: sums[code] = sums.get(code, 0) + value
open("/tmp/wheel", "w").write("%d %d" % (sums.get(8, 0), sums.get(11, 0)))
`).toString("base64")} | base64 -d >/tmp/wheel.py; rm -f /tmp/wheel.on; systemd-run --quiet --collect python3 /tmp/wheel.py`);
	await d.until("the reader of the wheel", async () => (await d.sh("ls /tmp/wheel.on 2>/dev/null || true")).trim(), 20_000);
	for (let i = 0; i < 4; i++) await d.page.mouse.wheel(0, 25);
	assert.equal((await d.until("the turn of the wheel", () => d.sh("cat /tmp/wheel 2>/dev/null || true"), 20_000)).trim(), small ? "-1 -120" : "-1 0", "clicks and small steps");
}

async function open(size: readonly [number, number]): Promise<Record<string, number>> {
	d.o.size = { width: size[0], height: size[1] };
	d.o.keep = true;
	await d.start();
	await d.allowClipboard();
	await d.page.goto(d.url);
	await d.page.waitForFunction("window.lab && (lab.failed || (lab.view.screen && lab.frames))", null, { timeout: 60_000, polling: 10 });
	const picture = await now();
	assert.equal(await d.eval("lab.failed"), null);
	assert.equal(await d.eval("lab.machine.report.how"), "resumed", String(await d.eval("lab.machine.report.why")));
	await d.until("the size of the window", async () => (await d.eval(`lab.view.screen?.width === ${size[0]} && lab.view.screen?.height === ${size[1]}`)), 20_000, 20);
	const fits = await now();
	await d.until("the agent", () => d.eval("lab.view.agent.up"), 20_000, 20);
	return { picture, fits, agent: await now() };
}

const all: Record<string, number>[] = [];
try {
	d.o.size = { width: 1366, height: 650 };
	await d.start();
	await d.allowClipboard();
	await d.boot();
	await d.overlay();
	await d.sh("mkdir -p ~/.config/bunix && echo 'welcome 0' >~/.config/bunix/look.conf", "user");
	const t0 = await now(), s = await d.sh(`${SCRIPT} start; echo rc=$?`);
	assert.match(s, /rc=0/, s);
	await d.until("the agent", () => d.eval("lab.view.agent.up"), 60_000);
	await d.sh(`${SCRIPT} run -- l3afpad`);
	await d.until("the editor", async () => /l3afpad/.test(await d.sh("pgrep -a l3afpad")), 60_000);
	await d.eval("lab.calm(1500)");
	console.log(`desktop and editor after ${Math.round(await now() - t0)} ms`);
	const pid = (await d.sh("pgrep l3afpad")).trim();
	await d.page.mouse.click(400, 300);
	await typeAndRead("first line before the save");
	await sound();

	for (let i = 1; i <= rounds; i++) {
		const save = await d.eval<number>("(async () => { const t = performance.now(); await lab.machine.suspend(); return performance.now() - t; })()");
		if (kill) d.browser.kill("browser");
		await d.browser.close();
		const size = SIZES[i % SIZES.length]!, r = await open(size);
		assert.ok(await colours() > 30, "the picture is not empty");
		assert.equal((await d.sh("pgrep l3afpad")).trim(), pid, "the editor is the same process");
		await d.page.mouse.click(300, 250);
		await wheel();
		const key = await d.keyDelay("End");
		await typeAndRead(`round ${i} at ${size.join("x")}`);
		// From the page into the guest.
		await d.eval(`navigator.clipboard.writeText("pasted ${i}")`);
		await d.page.keyboard.press("Control+End");
		await d.page.keyboard.press("Control+v");
		await sleep(400);
		await d.page.keyboard.press("Enter");
		text += `pasted ${i}\n`;
		await copied(text);
		await sound();
		all.push({ save, ...r, key });
		console.log(i, size.join("x"), Object.entries(all.at(-1)!).map(([k, v]) => `${k} ${Math.round(v)}`).join(", "));
		if (process.env.SHOT) await d.shot(`${process.env.SHOT}-${i}.png`);
	}
	const sum = Object.fromEntries(Object.keys(all[0]!).map((k) => [k, { median: Math.round(median(all.map((r) => r[k]!))), worst: Math.round(Math.max(...all.map((r) => r[k]!))) }]));
	console.log(JSON.stringify(sum));
	if (process.env.JSON_OUT) writeFileSync(process.env.JSON_OUT, JSON.stringify({ rounds, kill, all, sum }));
} catch (e) {
	console.log(`FAIL in round ${all.length + 1}:`, e);
	await d.shot(`${process.env.WORK}/restore-fail.png`).catch(() => {});
	console.log(JSON.stringify(await d.eval("[lab.log.slice(-8), lab.view.input, lab.view.agent.up]").catch(String)));
	// Each link from the size of the window to the size of the screen.
	const size = () => d.eval("JSON.stringify([innerWidth, innerHeight, lab.view.screen?.width, lab.view.screen?.height])").catch(String);
	const look = () => d.sh("export DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/1000; head -n 3 /sys/class/drm/card0-Virtual-1/modes; xrandr | head -n 5; ps axo pid,etimes,args | grep -E '[x]randr|[w]eb-desktop-set'; journalctl --user -b --no-pager -o short-monotonic -u web-desktop-agent | tail -n 5; tail -n 6 ~/.local/share/xorg/Xorg.0.log", "user").catch(String);
	console.log(await size(), await look());
	await d.sh("DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/1000 /usr/lib/podos/web-desktop-set hotplug", "user").catch(String);
	await sleep(2000);
	console.log("after another xrandr:", await size(), await look());
	process.exitCode = 1;
} finally {
	await d.close();
}
if (!process.exitCode) console.log(`PASS ${rounds} of ${rounds}`);
