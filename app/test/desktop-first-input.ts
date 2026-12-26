// SPDX-License-Identifier: 0BSD
// The first input in a GTK editor, on the desktop installed by setup.
//   node app/test/desktop-first-input.ts wheel selection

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
		const t = await editor(x, "seq -f 'scroll row %03g' 200");
		await t.p.keyboard.press("Control+Home");
		const at = await point(t);
		await mouse(t).move(2, 2);
		await sleep(500);
		await mouse(t).move(at.x, at.y);
		await sleep(500);
		// A click to the right of the text places the caret on the row under the pointer.
		const row = async () => {
			await mouse(t).click(at.x, at.y);
			await t.p.keyboard.press("End");
			await t.p.keyboard.press("x");
			await t.p.keyboard.press("Control+s");
			let value = "";
			await until("a newly marked row", async () => {
				value = await t.must("grep -n 'x$' /tmp/first-input.txt | tail -1");
				return value !== "";
			});
			await t.p.keyboard.press("Backspace");
			await t.p.keyboard.press("Control+s");
			await until("the mark was removed", async () => !(await t.must("grep 'x$' /tmp/first-input.txt || true")));
			return Number(value.split(":")[0]);
		};
		const before = await row();
		const trace = "/tmp/first-wheel-xi";
		await t.must(`${RUN} sh -c 'exec stdbuf -oL xinput test-xi2 --root >>${trace}'`);
		await until("the X input trace", async () => (await t.sh(`test -s ${trace}`)).exitCode === 0);
		await mouse(t).move(2, 2);
		await sleep(500);
		await mouse(t).move(at.x, at.y);
		await sleep(500);
		const turn = async () => {
			await t.must(`: >${trace}`);
			await mouse(t).wheel(0, 100);
			await sleep(1000);
			const events = await t.must(`cat ${trace}`);
			console.log("X before the row check:", events.split("\n").filter((line) => /^EVENT type|^\s*\d+:/.test(line)).join(" "));
			return row();
		};
		const first = await turn(), second = await turn();
		console.log(`Editor rows before and after two turns: ${before}, ${first}, ${second}`);
		x.ok(second > first, "the second wheel turn moved the text");
		x.ok(first > before, "the first wheel turn moved the text");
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
		await t.must(`kill -STOP ${owner}`, "user");
		try {
			await mouse(t).click(at.x, at.y);
			await t.p.keyboard.press("x");
			await sleep(700);
		} finally {
			await t.must(`kill -CONT ${owner}`, "user");
		}
		await t.p.keyboard.press("Control+s");
		let got = "";
		await until("the saved letter", async () => (got = await t.must("cat /tmp/first-input.txt")).includes("x"));
		x.eq(got, "first\nsecond\nlastx", "the click placed the letter on the last row");
	} },
});
