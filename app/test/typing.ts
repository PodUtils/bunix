// SPDX-License-Identifier: 0BSD
// What a person does in the first seconds of a page, and what a test easily
// forgets: typing at once, a click, a look at the status line.
//
//   node test/typing.ts [early] [before] [cold] [coldpaste] [resumepaste] [boot] [clipboard] [marked] [rest]

import { readFileSync } from "node:fs";
import { words } from "../src/words.ts";
import { main, type Bench } from "./case.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

async function wait(fn: () => Promise<unknown>, what: string, ms = 60_000): Promise<void> {
	for (const end = Date.now() + ms; !(await fn().catch(() => false));) {
		if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
		await sleep(50);
	}
}
/** The keys go to the page as it is: no click and no focus first. */
const press = async (t: Tab, line: string) => {
	await t.p.keyboard.type(line);
	await t.p.keyboard.press("Enter");
};
/** The page may read and write the clipboard with no question. */
const clipboard = (x: Bench) => (x.b.ctx as unknown as { grantPermissions(p: string[], o: { origin: string }): Promise<void> }).grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(x.s.url).origin });
/** The page loads again, and the test does not wait for it. */
const reload = (t: Tab) => t.p.evaluate("setTimeout(() => location.reload(), 0)");
const born = (t: Tab) => t.p.evaluate("performance.timeOrigin").catch(() => 0) as Promise<number>;
const quiet = (t: Tab) => wait(() => t.p.evaluate("bunix.session?.machine?.state === 'parked'"), "the machine stands still");

/** Watch every way into the clipboard, from the first moment of a page. */
const SPY = `(() => {
	const seen = globalThis.clipboardWrites = [];
	for (const f of ["writeText", "write"]) { const old = navigator.clipboard?.[f]?.bind(navigator.clipboard); if (old) navigator.clipboard[f] = (...a) => (seen.push(f), old(...a)); }
	const exec = document.execCommand.bind(document); document.execCommand = (c, ...a) => (/copy|cut/.test(c) && seen.push("execCommand " + c), exec(c, ...a));
	for (const e of ["copy", "cut"]) addEventListener(e, (x) => queueMicrotask(() => seen.push(e + (x.defaultPrevented ? " with data" : ""))));
})()`;

await main({
	/** Commands typed at each moment of a reload: all of them run, one time and in their order. */
	early: { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.type("cd ~; W=kept; echo up");
		await t.waitText(/\nup\n/);
		let n = 0, shown = 0;
		for (const after of [0, 50, 150, 300, 500, 800, 1200, 1700, 2500]) {
			await quiet(t);
			const old = await born(t);
			await reload(t);
			await wait(async () => ![0, old].includes(await born(t)), "the new page");
			await sleep(after);
			const see = (async () => { for (let i = 0; i < 40; i++, await sleep(20)) if (await t.p.evaluate("!document.getElementById('typed')?.hidden && !!document.getElementById('typed')?.textContent").catch(() => false)) return 1; return 0; })();
			for (let i = 0; i < 2; i++) await press(t, `echo $W ${++n} >>typed`);
			shown += await see;
			await t.waitRunning();
			await wait(async () => (await t.sh("tail -1 /home/user/typed")).stdout.trim() === `kept ${n}`, `command ${n}, typed ${after} ms after the page came`, 20_000);
			x.eq(await t.p.evaluate("document.activeElement?.className"), "xterm-helper-textarea", "the focus after it");
			x.eq(await t.p.evaluate("document.getElementById('typed').hidden"), true, "the line with the keys is gone");
		}
		x.eq((await t.must("cat /home/user/typed")).trim().split("\n"), Array.from({ length: n }, (_, i) => `kept ${i + 1}`), "all commands, one time each");
		x.ok(shown > 0, "the page shows what is typed");
		x.note(`${n} commands at 9 moments of a reload, shown before the shell went on ${shown} times`);

		// A key while nothing has the focus.
		await t.p.evaluate("document.activeElement.blur()");
		await press(t, "echo nobody >>typed");
		await wait(async () => /nobody\s*$/.test((await t.sh("cat /home/user/typed")).stdout), "a command typed without a focus", 10_000);
		// And a pasted text right after a reload: the shell shows it, and runs it with Enter.
		await clipboard(x);
		await t.p.evaluate("navigator.clipboard.writeText('echo pasted >>typed')");
		await quiet(t);
		const old = await born(t);
		await reload(t);
		await wait(async () => ![0, old].includes(await born(t)), "the new page");
		await t.p.keyboard.press("Control+v");
		await t.p.keyboard.press("Enter");
		await t.waitRunning();
		await wait(async () => /pasted\s*$/.test((await t.sh("cat /home/user/typed")).stdout), "the pasted command", 20_000);
	} },

	/** On a slow connection the page is there long before its program, and the user types already. */
	before: { async run(x) {
		x.s.options.first = (_, res, path) => /\/p\/\w+\/app\.js$/.test(path) &&
			!!setTimeout(() => res.writeHead(200, { "content-type": "text/javascript", "cross-origin-resource-policy": "same-origin" }).end(readFileSync(`${x.s.dir}${path}`)), 1500);
		const t = await x.tab(`setTimeout(() => {
			globalThis.before = !globalThis.bunix;
			for (const key of "echo") document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
		}, 500)`);
		x.eq(await t.p.evaluate("before"), true, "the keys come before the program");
		await t.waitView("setup", 15_000);
		const drop = (what: string) => t.p.evaluate(`(() => {
			const d = new DataTransfer(), e = new DragEvent("drop", { dataTransfer: d, bubbles: true, cancelable: true });
			${what};
			document.getElementById("top").dispatchEvent(e);
			return e.defaultPrevented;
		})()`);
		x.eq([await drop('d.items.add(new File(["x"], "a.txt"))'), await drop('d.setData("text/plain", "x")')], [true, false], "a dropped file does not replace the page, and a text is no file");
	} },

	/** The first command waits for login on a slow disk boot. Run with a whole-browser CPU quota. */
	cold: { async run(x) {
		const t = await x.tab();
		await t.waitView("setup");
		await t.p.evaluate("bunix.hooks.session = { cold: true }; void bunix.first()");
		await t.waitFor('["steps", "machine"].includes(document.body.dataset.view)');
		x.ok(!PROMPT.test(await t.text()), "the keys must arrive before the first prompt");
		await press(t, "echo EARLY-$TERM");
		x.eq((await t.waitRunning()).how, "booted", "the machine starts from disk");
		const prompt = /user@[\w-]+:~\$/;
		const screen = await t.waitText(prompt, 240_000);
		x.ok(!screen.slice(0, screen.search(prompt)).includes("EARLY-"), "the guest echoes the command after login");
		await t.waitText(/\nEARLY-xterm-256color\n/, 240_000);
	} },

	/** A paste into the focused terminal before login still uses the shell's paste mode. */
	coldpaste: { async run(x) {
		const t = await x.tab();
		await clipboard(x);
		await t.waitView("setup");
		await t.p.evaluate("navigator.clipboard.writeText('echo ONE-$TERM\\necho TWO-$TERM')");
		await t.p.evaluate("bunix.hooks.session = { cold: true }; void bunix.first()");
		x.eq((await t.waitRunning()).how, "booted", "the machine starts from disk");
		x.eq(await t.p.evaluate("document.activeElement === bunix.screen.term.textarea"), true, "the terminal has focus");
		await t.p.keyboard.press("Control+v");
		await t.waitFor("bunix.typed.waits");
		const line = await t.waitText(/echo TWO-\$TERM/, 240_000);
		x.ok(!/^ONE-xterm-256color$/m.test(line), "the pasted commands wait for Enter");
		await t.p.keyboard.press("Enter");
		x.match(await t.waitText(/\nTWO-xterm-256color\n/), /^ONE-xterm-256color$/m);
	} },

	/** Paste as soon as the restored terminal takes focus, while its saved screen can still be in the parser. */
	resumepaste: { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.type("W=kept; echo ready");
		await t.waitText(/\nready\n/);
		await quiet(t);
		await t.p.addInitScript(`addEventListener("focusin", function paste(event) {
			if (!event.target.matches("#term textarea") || document.body.dataset.view !== "machine") return;
			removeEventListener("focusin", paste);
			queueMicrotask(() => {
				const data = new DataTransfer();
				data.setData("text/plain", "echo ONE-$W\\necho TWO-$W");
				event.target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
			});
		})`);
		await t.p.reload();
		x.eq((await t.waitRunning()).how, "resumed", "the saved shell resumes");
		const screen = await t.waitText(/echo TWO-\$W/);
		x.ok(!/^ONE-kept$/m.test(screen), "both pasted lines wait for Enter");
		await t.p.keyboard.press("Enter");
		x.match(await t.waitText(/\nTWO-kept\n/), /^ONE-kept$/m);
	} },

	/** The same with a Linux that starts from its disk: the login throws nothing away. */
	boot: { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must("sync");
		for (const after of [0, 600, 1500]) {
			await t.p.evaluate("bunix.session.powerOff()");
			await t.waitView("off");
			await t.p.click("#on");
			await sleep(after);
			await press(t, `echo boot ${after} >>~/typed`);
			await wait(async () => (await t.sh("tail -1 /home/user/typed")).stdout.trim() === `boot ${after}`, `the command typed ${after} ms after the start`, 40_000);
		}
		x.eq((await t.must("cat /home/user/typed")).trim(), "boot 0\nboot 600\nboot 1500", "each one time");
	} },

	/** Clicks into the terminal leave the clipboard of the PC alone. Ctrl+C with a selection writes it. */
	clipboard: { async run(x) {
		await clipboard(x);
		const t = await x.tab(SPY), mine = "what the user had copied";
		// The way of a person: setup, and then "Open Linux".
		await t.waitView("setup");
		await t.p.evaluate(`navigator.clipboard.writeText(${JSON.stringify(mine)}).then(() => (clipboardWrites.length = 0))`);
		const same = async (what: string) => x.eq([await t.p.evaluate("clipboardWrites.splice(0)"), await t.p.evaluate("navigator.clipboard.readText()")], [[], mine], what);
		await t.p.click("#setup button.main");
		await wait(() => t.p.evaluate("document.getElementById('setup').dataset.page === 'ready'"), "the end of setup", 240_000);
		await same("setup");
		await t.p.click("#setup button.main");
		await t.waitRunning();
		await same("Open Linux");
		const box = await t.p.evaluate("(({ x, y, width, height }) => ({ x, y, width, height }))(document.getElementById('term').getBoundingClientRect())") as { x: number; y: number; width: number; height: number };
		const mouse = (t.p as unknown as { mouse: { click(x: number, y: number, o?: object): Promise<void> } }).mouse, at = [box.x + 60, box.y + box.height * 0.7] as const;
		await mouse.click(...at);
		await same("the first click");
		await mouse.click(...at, { button: "right" });
		await same("a right click");
		await mouse.click(...at, { button: "middle" });
		await same("a middle click");
		await t.p.keyboard.press("Control+c");
		await t.type("sleep 1000");
		await sleep(500);
		await mouse.click(...at, { clickCount: 2 });
		await same("a double click");
		await t.p.keyboard.press("Control+c");
		await same("Ctrl+C with nothing selected");
		// Not every shell prints ^C. The prompt says that the program ended.
		await t.waitText(/sleep 1000\n(\^C)?\s*user@\S+ ?$/);
		await t.type("echo wordtocopy");
		await t.waitText(/\nwordtocopy\n/);
		await t.p.evaluate("bunix.screen.term.selectAll()");
		await t.p.keyboard.press("Control+c");
		await wait(async () => (await t.p.evaluate("navigator.clipboard.readText()") as string).includes("wordtocopy"), "a copy of a selection", 5000);
	} },

	/** Text that is marked on the page is copied with Ctrl+C, and the program in Linux goes on. */
	marked: { async run(x) {
		await clipboard(x);
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.type("sleep 600; echo ended");
		const sleeps = async () => (await t.sh("pgrep -c -x sleep")).stdout.trim();
		await wait(async () => await sleeps() === "1", "the program");
		await t.p.evaluate("navigator.clipboard.writeText('old')");
		const text = await t.p.evaluate("(() => { document.activeElement.blur(); const e = document.getElementById('s-disk'); getSelection().selectAllChildren(e); return getSelection().toString(); })()") as string;
		x.match(text, /^Drive: /);
		await t.p.keyboard.press("Control+c");
		await wait(async () => await t.p.evaluate("navigator.clipboard.readText()") === text, "the marked text in the clipboard", 5000);
		await sleep(1000);
		x.eq(await sleeps(), "1", "the program goes on");
		// With nothing marked it is the key for the program.
		await t.p.evaluate("(() => { getSelection().removeAllRanges(); document.activeElement.blur(); })()");
		await t.p.keyboard.press("Control+c");
		await wait(async () => await sleeps() === "0", "Ctrl+C ends the program", 10_000);
	} },

	/** The status line says that something is missing only when it is so, and never counts back. */
	rest: { async run(x) {
		const watch = `(() => { const seen = globalThis.restSeen = []; setInterval(() => { const e = document.getElementById("s-rest"); const v = !e || e.hidden || document.body.dataset.view !== "machine" ? "" : e.textContent; if (v !== seen.at(-1)) seen.push(v); }, 50); })()`;
		const all = words.rest("A", "B", false).split("A of B")[1]!, number = (s: string) => Number(/^([\d.]+)/.exec(s)?.[1]);
		const look = async (t: Tab, what: string) => {
			const seen = (await t.p.evaluate("restSeen") as string[]).filter(Boolean), have = seen.map(number);
			x.ok(have.every((n, i) => !i || n >= have[i - 1]!), `${what}: the number goes back: ${seen.join(" | ")}`);
			x.ok(seen.every((s) => { const [a, b] = s.split(all)[0]!.split(" of "); return a !== b; }), `${what}: all is here, and it says so as if not: ${seen.join(" | ")}`);
			return seen;
		};
		const t = await x.first(watch);
		await t.waitRunning();
		await wait(() => t.p.evaluate("document.body.dataset.offline === 'ready'"), "all of the system", 90_000);
		const first = await look(t, "the first visit");
		for (let i = 0; i < 3; i++) {
			const old = await born(t);
			await reload(t);
			await wait(async () => ![0, old].includes(await born(t)), "the new page");
			await t.waitRunning();
			await wait(() => t.p.evaluate("document.body.dataset.offline === 'ready'"), "all of the system", 60_000);
			x.eq(await look(t, `reload ${i + 1}`), [], "nothing is missing, so the line is empty");
		}
		x.note(`in the first visit: ${first.length} numbers, the last one "${first.at(-1) ?? "none"}"`);
	} },
});
