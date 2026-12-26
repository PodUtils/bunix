// SPDX-License-Identifier: 0BSD
// The first input in a GTK editor, on the desktop installed by setup.
//   node app/test/desktop-first-input.ts wheel selection

import { readFileSync } from "node:fs";
import { main, type Bench } from "./case.ts";
import { linux, readNote, ready, RUN, SCREEN, title, until } from "./desktop-steps.ts";
import { sleep, type Tab } from "./site.ts";
import type { Mouse } from "../../desktop/test/desk.ts";

async function editor(x: Bench, makeText: string): Promise<Tab> {
	const t = await linux(x);
	await t.waitRunning();
	await t.p.click("#m-desktop");
	await ready(t);
	await readNote(t, x);
	await t.must(`${makeText} >/tmp/first-input.txt`, "user");
	await t.must(`${RUN} l3afpad /tmp/first-input.txt`);
	await until("the first editor", async () => (await title(t)).includes("first-input.txt"));
	return t;
}

async function point(t: Tab) {
	const geometry = await t.must("DISPLAY=:0 timeout 3 icesh -f getGeometry", "user");
	const match = /(\d+)x(\d+)\+(\d+)\+(\d+)/.exec(geometry);
	if (!match) throw new Error(`unreadable window geometry: ${geometry}`);
	const [width, height, x, y] = match.slice(1).map(Number) as [number, number, number, number];
	const frame = await t.p.evaluate<{ left: number; top: number; k: number }, void>(
		`(({left, top, width}, w) => ({left, top, k: width / w}))(${SCREEN}.getBoundingClientRect(), ${SCREEN}.width)`);
	return { x: frame.left + (x + width / 2) * frame.k, y: frame.top + (y + height / 2) * frame.k };
}

const mouse = (t: Tab) => (t.p as unknown as { mouse: Mouse }).mouse;
await main({
	wheel: { async run(x) {
		const t = await linux(x);
		await t.waitRunning();
		await t.p.click("#m-desktop");
		await ready(t);
		await readNote(t, x);
		const source = readFileSync(new URL("../../desktop/test/first-wheel.py", import.meta.url)).toString("base64");
		await t.must(`echo ${source} | base64 -d >/tmp/first-wheel.py`, "user");
		await t.must(`${RUN} sh -c 'exec python3 /tmp/first-wheel.py >>/tmp/gtk-events 2>/tmp/gtk-error'`);
		await until("the GTK window", async () => (await title(t)).includes("Wheel events"));
		const at = await point(t), trace = "/tmp/first-wheel-xi";
		await t.must(`${RUN} sh -c 'exec stdbuf -oL xinput test-xi2 --root >>${trace}'`);
		await until("the X input trace", async () => (await t.sh(`test -s ${trace}`)).exitCode === 0);
		await mouse(t).move(at.x, at.y);
		await until("the pointer enters GTK", async () => (await t.must("tail -1 /tmp/gtk-events")) === "enter");
		await mouse(t).move(2, 2);
		await until("the pointer leaves GTK", async () => (await t.must("tail -1 /tmp/gtk-events")) === "leave");
		await mouse(t).move(at.x, at.y);
		await until("the pointer enters again", async () => (await t.must("tail -1 /tmp/gtk-events")) === "enter");
		const turn = async () => {
			await t.must(`: >${trace}; : >/tmp/gtk-events`, "user");
			await mouse(t).wheel(0, 100);
			await sleep(1000);
			const events = await t.must(`cat ${trace}`);
			const axes = events.split("\n").filter((line) => /^EVENT type|^\s*\d+:/.test(line)).join(" ");
			const gtk = (await t.must("cat /tmp/gtk-events")).replaceAll("\0", "").trim();
			console.log(`X: ${axes}. GTK: ${gtk || "no event"}`);
			return gtk.split("\n").some(line => line === "direction 1" || /^delta /.test(line) && Number(line.split(" ")[2]) > 0);
		};
		const first = await turn(), second = await turn();
		x.ok(second, "GTK received the second wheel turn");
		x.ok(first, "GTK received the first wheel turn after entry");
	} },
	selection: { async run(x) {
		const t = await editor(x, "printf 'first\\nsecond\\nlast'");
		const target = await t.must("pgrep -x l3afpad");
		x.match(target, /^\d+$/, "one target editor");
		await t.must("echo 'the other selection' >/tmp/selected.txt", "user");
		await t.must(`${RUN} l3afpad /tmp/selected.txt`);
		await until("the second editor", async () => (await title(t)).includes("selected.txt"));
		const owner = await t.must(`pgrep -x l3afpad | grep -vx ${target}`);
		x.match(owner, /^\d+$/, "one other editor");
		const primary = () => t.must(`DISPLAY=:0 python3 -c 'import ctypes as c
x=c.CDLL("libX11.so.6")
x.XOpenDisplay.restype=c.c_void_p
x.XGetSelectionOwner.argtypes=[c.c_void_p,c.c_ulong]
print(x.XGetSelectionOwner(x.XOpenDisplay(None),1))'`, "user");
		const previous = await primary();
		await t.p.keyboard.press("Control+a");
		await until("the selected editor owns PRIMARY", async () => (await primary()) !== previous);
		const selected = await primary();
		x.ok(Number(selected) > 0, "the selection has an owner");
		await t.must(`DISPLAY=:0 icesh -pid ${target} activate`, "user");
		await until("the target is active", async () => (await title(t)).includes("first-input.txt"));
		await t.p.keyboard.press("Control+Home");
		const at = await point(t);
		x.eq(await primary(), selected, "the other selection still has the same owner");
		const source = readFileSync(new URL("../../desktop/test/click-key.py", import.meta.url)).toString("base64");
		await t.must(`echo ${source} | base64 -d >/tmp/click-key.py`, "user");
		const save = async (letter: string) => {
			await t.p.keyboard.press("Control+s");
			let text = "";
			await until("the saved letter", async () => (text = await t.must("cat /tmp/first-input.txt")).includes(letter));
			return text;
		};
		// Check the coordinates before delaying any reply.
		await mouse(t).click(at.x, at.y);
		await sleep(1000);
		await t.p.keyboard.press("q");
		let before = await save("q");
		x.eq(before, "first\nsecond\nlastq", "the same click with time to finish");
		const misplaced: string[] = [];
		for (const path of ["page", "XTEST"]) {
			await t.p.keyboard.press("Control+Home");
			x.eq(await primary(), selected, "the second editor still owns PRIMARY");
			const letter = path === "page" ? "x" : "y";
			await t.must(`kill -STOP ${owner}`, "user");
			try {
				if (path === "page") {
					await mouse(t).click(at.x, at.y);
					await t.p.keyboard.press(letter);
				} else {
					await t.must("DISPLAY=:0 python3 /tmp/click-key.py", "user");
				}
				await sleep(700);
			} finally {
				await t.must(`kill -CONT ${owner}`, "user");
			}
			const got = await save(letter);
			console.log(`${path}: ${JSON.stringify(got)}`);
			if (got !== before + letter) misplaced.push(path);
			before = got;
		}
		x.eq(misplaced, [], "paths that put the letter before the click");
	} },
});
