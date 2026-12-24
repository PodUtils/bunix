// SPDX-License-Identifier: 0BSD
// Programs with a browser window of their own, in the lab.
//
//   node desktop/test/displays.ts [CASE...]
//
// Environment: see desk.ts.

import { strict as assert } from "node:assert";
import { Desk, median, sleep } from "./desk.ts";
import { shares } from "./profile.ts";

const SCRIPT = "/usr/lib/podos/web-desktop", SHOTS = process.env.SHOTS;
type Popup = { screenshot(o: object): Promise<void>; evaluate<T>(js: string): Promise<T>; keyboard: { press(k: string): Promise<void>; type(t: string, o?: object): Promise<void> }; mouse: { click(x: number, y: number, o?: object): Promise<void>; move(x: number, y: number): Promise<void>; wheel(x: number, y: number): Promise<void> }; setViewportSize(o: object): Promise<void>; bringToFront(): Promise<void>; close(): Promise<void>; viewportSize(): { width: number; height: number } };
const d = new Desk({ name: "displays", memMiB: Number(process.env.MEM ?? 1024), size: { width: 1280, height: 720 }, query: `profile${process.env.QUERY ? `&${process.env.QUERY}` : ""}` });
const t0 = Date.now(), log = (...a: unknown[]) => console.log(((Date.now() - t0) / 1000).toFixed(1), ...a);
const list = () => d.eval<{ id: number; parent: number; display: number; width: number; height: number; kind: string; title: string; unit: string }[]>("lab.programs.windows.map(({ icon, ...w }) => ({ ...w, icon: icon && [icon.width, icon.height] }))");
const calm = () => d.eval("lab.calm(700)");

async function run(cmd: string, kind: RegExp): Promise<number> {
	const had = new Set((await list()).map((w) => w.id));
	const said = await d.sh(`${SCRIPT} run -- ${cmd}; echo rc=$?`);
	assert.match(said, /rc=0/);
	const w = await d.until(`a window of ${cmd}`, async () => (await list()).find((w) => !had.has(w.id) && !w.parent && kind.test(w.kind)), 180_000);
	await calm();
	return w.id;
}

async function open(id: number, width: number, height: number): Promise<Popup> {
	const [p] = await Promise.all([(d.page as never as { waitForEvent(e: string): Promise<Popup> }).waitForEvent("popup"), d.eval(`(lab.open(${id}, ${width}, ${height}), 0)`)]);
	await d.until("the program fills its window", () => p.evaluate<boolean>(`!!window.pane?.screen && pane.screen.width === (innerWidth & ~1) && pane.screen.height === innerHeight`).catch(() => false), 20_000);
	await d.until("the window has its size", async () => { const w = (await list()).find((w) => w.id === id)!, v = await p.evaluate<number[]>("[innerWidth & ~1, innerHeight]"); return w.width === v[0] && w.height === v[1]; }, 10_000);
	return p;
}

const shot = (p: { screenshot(o: object): Promise<unknown> }, name: string) => SHOTS ? p.screenshot({ path: `${SHOTS}/${name}.png` }) : undefined;

const cases: Record<string, () => Promise<void>> = {
	/** The editor: size, letters, a menu, a new size, back to the desktop. */
	async editor() {
		const id = await run("l3afpad", /l3afpad/i), p = await open(id, 900, 600);
		await sleep(500);
		await shot(p, "editor");
		await shot(d.page, "editor-desktop");
		await p.mouse.click(300, 300);
		await p.keyboard.type("Hello from a window", { delay: 30 });
		await calm();
		await p.mouse.click(20, 12);
		await calm();
		await shot(p, "editor-menu");
		await shot(d.page, "editor-menu-desktop");
		await p.keyboard.press("Escape");
		await p.setViewportSize({ width: 1100, height: 500 });
		await d.until("the new size", () => p.evaluate("pane.screen?.width === 1100 && pane.screen.height === 500"), 10_000);
		await calm();
		await shot(p, "editor-large");
		log("windows", JSON.stringify(await list()), "shared", await p.evaluate("pictures.shared"));
		await d.eval("(lab.shown.get(1).close(), lab.shown.delete(1), 0)");
		await d.until("the editor is on the desktop", async () => (await list())[0]!.display === 0, 5000);
		await p.close();
		await calm();
		await shot(d.page, "editor-back");
	},
	/** The delay of a key, in turns: the parts of its way, and the whole. */
	async delay() {
		const id = await run("l3afpad", /l3afpad/i), all: Record<string, number[][]> = { desktop: [], own: [] };
		const keys = async (name: string, p: Popup | null) => {
			const js = p ? <T>(s: string) => p.evaluate<T>(s) : <T>(s: string) => d.eval<T>(s), keyboard = (p ?? d.page).keyboard;
			await keyboard.press("Control+a");
			await keyboard.press("Delete");
			await js(`(window.way = [], window.wayKey ??= (addEventListener("keydown", (e) => way.push([performance.timeOrigin + e.timeStamp, "event"]), { capture: true }), 1), ${p ? "pane" : "lab.view"}.onDraw = (r, at) => { if (r.some((x) => x.width > 100 && x.height > 30)) way.push([performance.timeOrigin + at, "drawn"]); }, 0)`);
			await sleep(800);
			await d.eval("lab.machine.ask('keytrace')");
			for (let i = 0; i < 40; i++) {
				await keyboard.press("abcdefgh"[i % 8]!);
				await sleep(150);
			}
			const marks = [...await d.eval<[number, string][]>("lab.machine.ask('keytrace')"), ...await js<[number, string][]>("way")].sort((x, y) => x[0] - y[0]);
			for (const [i, [t, what]] of marks.entries()) {
				if (what !== "event") continue;
				const next = (re: RegExp) => marks.slice(i).find((m) => re.test(m[1]))?.[0] ?? NaN, key = next(/^key .* down/), flush = next(p ? /^flush [1-9]/ : /^flush 0 .* [2-9]\d\dx/), drawn = next(/drawn/);
				all[name]!.push([key - t, flush - key, drawn - flush, drawn - t]);
			}
		};
		for (let round = 0; round < Number(process.env.ROUNDS ?? 4); round++) {
			await d.page.mouse.click(400, 300);
			await sleep(800);
			await keys("desktop", null);
			const p = await open(id, 600, 400);
			await sleep(1200);
			await keys("own", p);
			await d.eval("(lab.shown.get(1).close(), lab.shown.delete(1), 0)");
			await p.close();
			await d.until("the editor is on the desktop", async () => (await list())[0]!.display === 0, 5000);
		}
		const of = (name: string) => [0, 1, 2, 3].map((k) => median(all[name]!.map((v) => v[k]!).filter(Number.isFinite)).toFixed(1));
		for (const name of ["desktop", "own"]) log(`${name}: to the worker ${of(name)[0]}, in Linux ${of(name)[1]}, to the canvas ${of(name)[2]}, all ${of(name)[3]} ms (median of ${all[name]!.length} keys)`);
	},
	/** The work of the guest for each key: on the desktop, on a display of its own, and with a copy by Composite (the way that was tried before; COPY names its program). */
	async work() {
		const id = await run("l3afpad", /l3afpad/i), n = 40, profile = () => d.eval<never>("lab.machine.ask('profile')");
		const cost = async (name: string, k: { press(k: string): Promise<void> }) => {
			const out: number[] = [];
			let last: unknown;
			for (let round = 0; round < 3; round++) {
				await k.press("Control+a");
				await k.press("Delete");
				await sleep(1500);
				const a = await profile();
				await sleep(n * 100);
				const b = await profile();
				for (let i = 0; i < n; i++) { await k.press("abcdefgh"[i % 8]!); await sleep(80); }
				await sleep(500);
				const c = await profile(), rest = (await shares(b, a, "/nonexistent", 8)).minsns, all = await shares(c, b, "/nonexistent", 10);
				out.push((all.minsns - rest) / n);
				last = all.files.map(([f, v]) => `${f.split("/").pop()} ${v}`).join(", ");
			}
			log(`${name}: ${median(out).toFixed(2)} M instructions for a key (${out.map((x) => x.toFixed(2)).join(", ")}); ${last}`);
		};
		await d.eval(`(lab.programs.find(${id}), 0)`);
		await d.page.mouse.click(400, 300);
		await cost("desktop", d.page.keyboard);
		if (process.env.COPY) {
			const copy = process.env.COPY;
			assert.match(copy, /^\/[a-zA-Z0-9_./-]+$/);
			const pid = (await d.sh(`export DISPLAY=:0; ${copy} ${id} </dev/null >/dev/null 2>/tmp/composite.log & echo $!`, "user")).trim();
			assert.match(pid, /^\d+$/);
			const active = async () => assert.equal((await d.sh(`readlink /proc/${pid}/exe`, "user")).trim(), copy, "the Composite sampler must run throughout the measurement");
			await sleep(1000);
			await active();
			try {
				await cost("desktop with a copy by Composite", d.page.keyboard);
				await active();
			} finally {
				await d.sh(`test "$(readlink /proc/${pid}/exe)" != "${copy}" || kill ${pid}`, "user");
			}
			await sleep(500);
		}
		const p = await open(id, 600, 400);
		await sleep(1500);
		await cost("own display", p.keyboard);
	},
	/** Firefox and Writer beside each other: menus, a dialog, copy and paste between them, and the end of one of them. */
	async two() {
		const fx = await run("firefox-esr file:///usr/share/web-desktop/start.html", /firefox/i);
		const f = await open(fx, 1000, 700);
		await calm();
		await shot(f, "two-firefox");
		const wr = await run("libreoffice --writer --norestore", /writer/i), w = await open(wr, 1000, 700);
		await calm();
		await sleep(2000);
		await shot(w, "two-writer");
		log(JSON.stringify(await list()));
		await w.mouse.click(500, 400);
		await w.keyboard.type("Text from Writer", { delay: 40 });
		await calm();
		await w.keyboard.press("Control+a");
		await w.keyboard.press("Control+c");
		await sleep(1000);
		// The menu "File", and a dialog of it.
		await w.keyboard.press("Alt+f");
		await calm();
		await shot(w, "two-writer-menu");
		await w.keyboard.press("Escape");
		await w.keyboard.press("Escape");
		await w.keyboard.press("Control+s");
		await d.until("the dialog to save", async () => (await list()).find((x) => x.parent), 60_000);
		await calm();
		await shot(w, "two-writer-save");
		log(JSON.stringify(await list()));
		await w.keyboard.press("Escape");
		await calm();
		// Firefox: the text goes into the address line.
		await f.bringToFront();
		await f.mouse.click(500, 60);
		await sleep(500);
		await f.keyboard.press("Control+l");
		await f.keyboard.press("Control+v");
		await calm();
		await shot(f, "two-firefox-paste");
		await f.keyboard.press("Escape");
		await f.keyboard.press("F10");
		await calm();
		await shot(f, "two-firefox-menu");
		await f.keyboard.press("Escape");
		await d.eval(`(lab.programs.close(${fx}), 0)`);
		await d.until("Firefox has ended", async () => !(await list()).some((x) => x.id === fx), 30_000);
		log("after the end of Firefox", JSON.stringify(await list()), await f.evaluate("document.title"));
		await w.mouse.click(500, 300);
		await w.keyboard.type(" and more", { delay: 40 });
		await calm();
		await shot(w, "two-writer-end");
	},
	/** The way of single keys, in each window. */
	async trace() {
		const id = await run("l3afpad", /l3afpad/i);
		const keys = async (p: Popup | null) => {
			const js = p ? <T>(s: string) => p.evaluate<T>(s) : <T>(s: string) => d.eval<T>(s);
			await js(`(window.log2 = [], addEventListener("keydown", (e) => log2.push([performance.timeOrigin + e.timeStamp, "event"], [performance.timeOrigin + performance.now(), "handler"]), { capture: true }), 0)`);
			await js(p ? "(pane.onDraw = (r, at) => log2.push([performance.timeOrigin + at, 'drawn']), 0)" : "(lab.view.onDraw = (r, at) => log2.push([performance.timeOrigin + at, 'drawn']), 0)");
			for (let i = 0; i < 40; i++) { await (p ?? d.page).keyboard.press("abcdef"[i % 6]!); await sleep(60); }
			await sleep(500);
			for (let i = 0; i < 6; i++) {
				await d.eval("lab.machine.ask('keytrace')");
				await js("(log2.splice(0), 0)");
				await (p ?? d.page).keyboard.press("abcdef"[i]!);
				await sleep(400);
				const all = [...await d.eval<[number, string][]>("lab.machine.ask('keytrace')"), ...await js<[number, string][]>("log2")].sort((a, b) => a[0] - b[0]), from = all.find((x) => x[1] === "event")![0];
				log(p ? "own " : "desk", all.filter((x) => x[0] >= from - 5).slice(0, 14).map(([t, w]) => `${(t - from).toFixed(1)} ${w}`).join(" | "));
			}
		};
		await d.page.mouse.click(400, 300);
		await sleep(1000);
		await keys(null);
		const p = await open(id, 600, 400);
		await sleep(1500);
		await keys(p);
		log(await d.sh("export DISPLAY=:0; xrandr | grep '*' -B1", "user"));
	},
	/** The wheel and a finger in a window of its own, while the same program is on the desktop too: each comes to the right one. */
	async hands() {
		await d.sh("seq 1 400 >/home/user/long.txt", "user");
		const other = await run("l3afpad /home/user/long.txt", /l3afpad/i), id = await run("l3afpad /home/user/long.txt", /l3afpad/i), p = await open(id, 700, 500);
		await calm();
		const look = (js: (s: string) => Promise<unknown>, own: boolean) => js(`(() => { const s = ${own ? "pane.screen" : "lab.view.screen"}, p = s.pixels; let h = 0; for (let y = ${own ? 60 : 90}; y < 300; y++) for (let x = 5; x < 200; x++) h = (h * 31 + p[s.offset + y * s.stride + x * 4]) | 0; return h; })()`);
		const both = async () => [await look((s) => p.evaluate(s), true), await look((s) => d.eval(s), false)];
		const first = await both();
		await p.mouse.move(300, 250);
		// GTK takes the first turn after the pointer came as the place to count from.
		for (let i = 0; i < 4; i++, await sleep(150)) await p.mouse.wheel(0, 200);
		await d.until("the wheel turns the text of the window", async () => (await both())[0] !== first[0], 5000).catch(async (e: Error) => {
			await shot(p, "hands-wheel");
			await shot(d.page, "hands-wheel-desktop");
			throw new Error(`${e.message}: ${await d.eval("JSON.stringify([lab.view.input])")}`);
		});
		await calm();
		const wheel = await both();
		assert.equal(wheel[1], first[1], "and not that of the desktop");
		// The first touch makes the device. X finds it a moment later.
		const ctx = d.browser.ctx as unknown as { newCDPSession(p: unknown): Promise<{ send(m: string, o: object): Promise<void> }> }, cdp = await ctx.newCDPSession(p);
		const tap = async (x: number, y: number) => {
			await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
			await sleep(60);
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		};
		await tap(300, 250);
		await d.until("a touch screen in Linux", () => d.eval<boolean>("!!(lab.view.agent.devices & 1)"), 10_000);
		await sleep(500);
		await p.evaluate("(window.rects = [], pane.onDraw = (r) => rects.push(...r), 0)");
		await tap(20, 12);
		await d.until("the menu under the finger", () => p.evaluate<boolean>("rects.some((r) => r.y >= 20 && r.y < 40 && r.width > 150 && r.width < 400 && r.height > 150)"), 5000).catch(async (e: Error) => { throw new Error(`${e.message}: ${await p.evaluate("JSON.stringify(rects.slice(0, 9))")}`); });
		await shot(p, "hands");
		assert.equal((await both())[1], first[1], "nothing on the desktop moved");
		void other;
	},
	/** Copy in Firefox in a window of its own. */
	async copy() {
		await d.sh("printf '<title>empty</title><textarea autofocus></textarea>' >/home/user/form.html", "user");
		const f = await open(await run("firefox-esr file:///home/user/form.html", /firefox/i), 900, 600);
		await calm();
		await d.eval("(window.heard = [], ['copied', 'not-copied', 'log'].forEach((n) => lab.view.addEventListener(n, (e) => heard.push(n + ' ' + e.detail))), 0)");
		await d.eval("(window.sent = [], (() => { const p = lab.view.agent, r = p.receive.bind(p); p.receive = (b) => { if (b.length > 4) sent.push(Math.round(performance.now()) + ' ' + String.fromCharCode(b[4]) + b.length); r(b); }; const c = p.userCopies.bind(p); p.userCopies = () => { sent.push(Math.round(performance.now()) + ' user copies'); c(); }; })(), 0)");
		await f.mouse.click(60, 110);
		for (let i = 0; i < 2; i++) {
			await f.keyboard.type(`word${i} `);
			await f.keyboard.press("Control+a");
			await f.keyboard.press("Control+c");
			await sleep(5000);
			log(await f.evaluate("navigator.clipboard.readText().catch(String)"), await d.eval("JSON.stringify([heard.splice(0), sent.splice(0).filter((x) => !/ [wy]/.test(x))])"));
			await f.keyboard.press("End");
		}
		await shot(f, "copy");
		await f.setViewportSize({ width: 1040, height: 480 });
		await d.until("the new size", () => f.evaluate("pane.screen?.width === 1040 && pane.screen.height === 480"), 10_000);
		await calm();
		await shot(f, "copy-large");
		log(JSON.stringify(await list()));
		await d.eval("(lab.shown.get(1).close(), lab.shown.delete(1), 0)");
		await calm();
		await shot(d.page, "copy-back");
	},
	/** A menu, step by step. */
	async menu() {
		const id = await run("l3afpad", /l3afpad/i), p = await open(id, 900, 600);
		await sleep(1000);
		await p.evaluate("(window.seen = [], new MutationObserver(() => 0), pane.onDraw = (r, at) => { drawn.push(at); seen.push([Math.round(at), ...r.map((x) => `${x.x},${x.y},${x.width}x${x.height}`)].join(' ')); }, 0)");
		for (const way of ["quick", "slow"]) {
			await p.mouse.move(20, 12);
			await sleep(300);
			await p.evaluate("(seen.push('click'), 0)");
			await p.mouse.click(20, 12, { delay: way === "slow" ? 200 : 0 });
			for (const ms of [150, 400, 1000]) {
				await sleep(ms);
				await shot(p, `menu-${way}-${ms}`);
			}
			log(way, await p.evaluate("seen.splice(0).join(' | ')"), "new pictures of the display:", await p.evaluate("pictures.screens"));
			log(await d.sh("export DISPLAY=:0; w-clients --popups 2>&1 | cut -c1-200", "user"));
			await p.keyboard.press("Escape");
			await sleep(500);
		}
	},
};

try {
	await d.start();
	await d.boot();
	await d.overlay();
	await d.allowClipboard();
	assert.match(await d.sh(`${SCRIPT} start; echo rc=$?`), /rc=0/);
	await d.until("a picture", () => d.eval<boolean>("lab.frames > 0"));
	await d.until("the windows", () => d.eval<boolean>("lab.programs.ready"), 30_000);
	await calm();
	log("desktop", JSON.stringify(await list()));
	for (const name of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(cases)) {
		await cases[name]!();
		log(`${name}: ok`);
	}
} catch (e) {
	process.exitCode = 1;
	log("FAILED", e);
	log(await list().then(JSON.stringify, String), await d.eval<string[]>("lab.log.slice(-8)").catch(String));
	await shot(d.page, "failed");
	log(await d.sh("journalctl -b --no-pager -n 25 -o cat _UID=1000 | cut -c1-200").catch(String));
} finally {
	await d.close();
}
