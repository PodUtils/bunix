// SPDX-License-Identifier: 0BSD
// The windows of the guest on the page (programs.ts, surfaces.ts), and the
// pictures of one display (outlet.ts), without a guest.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Outlet } from "../../src/outlet.ts";
import { Programs, type ShowOptions } from "../../src/programs.ts";
import { DamageRing, type ToPage } from "../../src/protocol.ts";
import { Surfaces } from "../../src/surfaces.ts";
import type { DesktopView } from "../../src/view.ts";

const tick = () => new Promise((r) => setTimeout(r, 0)), text = new TextEncoder();

/** A view whose agent keeps the orders, and says what the test says. */
function world() {
	const view = Object.assign(new EventTarget(), {
		orders: [] as string[], displays: [] as unknown[], ports: [] as number[], panes: new Map<number, unknown>(),
		agent: { up: true, can: new Set(["displays"]), whenUp: async () => true, windows: (o: string) => (view.orders.push(o), true) },
		join(n: number, take: unknown) {
			view.panes.set(n, take);
			return { out: (m: unknown) => view.orders.push(JSON.stringify(m)), leave: () => view.panes.delete(n) };
		},
		setDisplay: (n: number, size: unknown) => void view.displays.push([n, !!size]),
		showDisplay: (n: number, p: MessagePort) => (view.ports.push(n), p.close()),
		tell() {},
	});
	const programs = new Programs(view as unknown as DesktopView);
	const say = (line: string, more: Uint8Array | string = "") => {
		const b = typeof more === "string" ? text.encode(more) : more;
		view.dispatchEvent(new CustomEvent("windows", { detail: Uint8Array.from([...text.encode(line), 10, ...b]) }));
	};
	const mark = (id: number) => id.toString(16).padStart(16, "0");
	const window = (id: number, o: { parent?: number; display?: number; flags?: string; pid?: number; unit?: string; kind?: string; title?: string; mark?: string } = {}) =>
		say(`window ${id} ${o.parent ?? 0} ${o.display ?? 0} 640 480 ${o.flags ?? (o.parent ? "d" : "-")} ${o.pid ?? id} ${o.unit ?? "-"} ${o.mark ?? mark(id)}`, `${o.kind ?? "L3afpad"}\n${o.title ?? "Letter"}`);
	const told = () => { say("displays 7"); say("all"); };
	return { view, programs, say, window, told, orders: () => view.orders.splice(0) };
}
const options = (o: Partial<ShowOptions> = {}): ShowOptions => ({ take() {}, pictures: (p) => p.close(), placed() {}, gone() {}, ...o });

test("windows come, change and go, and what the guest writes has its limits", () => {
	const { programs, say, window, told } = world(), seen: string[] = [];
	programs.addEventListener("change", (e) => { const { id, what } = (e as CustomEvent).detail; seen.push(`${what} ${id}`); });
	window(5, { title: "a\u202eb\u0007 \n c", unit: "run-1.service" });
	assert.deepEqual(programs.windows.map(({ icon, ...w }) => w), [{ id: 5, parent: 0, display: 0, width: 640, height: 480, dialog: false, full: false, pid: 5, unit: "run-1.service", kind: "L3afpad", mark: "0000000000000005", title: "ab  c" }]);
	say("icon 5 1 1", Uint8Array.of(1, 2, 3, 4));
	assert.deepEqual([...programs.find(5)!.icon!.rgba], [3, 2, 1, 4]);
	say("icon 5 2 2", Uint8Array.of(1, 2, 3, 4));
	say("icon 5 1000 1000", new Uint8Array(4_000_000));
	assert.equal(programs.find(5)!.icon!.width, 1, "a picture with wrong bytes is none");
	window(0);
	say("window x");
	told();
	assert.equal(programs.windows.length, 1);
	for (let i = 10; i < 400; i++) window(i);
	assert.equal(programs.windows.length, 128);
	say("gone 5");
	assert.equal(programs.find(5), undefined);
	assert.deepEqual([seen[0], seen[1], seen.at(-1)], ["window 5", "icon 5", "gone 5"]);
	// The agent answers again: what it does not name any more has closed meanwhile.
	programs.view.dispatchEvent(new Event("agent-up"));
	window(11);
	told();
	assert.deepEqual(programs.windows.map((w) => w.id), [11]);
});

test("a program gets a display, keeps it over a new worker, and gives it back", () => {
	const { view, programs, say, window, told, orders } = world(), gone: string[] = [];
	window(5);
	window(6);
	told();
	orders();
	const a = programs.show(5, options({ gone: (why) => gone.push(why) }))!, b = programs.show(6, options())!;
	assert.deepEqual([a.display, b.display, programs.free], [1, 2, 4]);
	assert.deepEqual(view.displays, [1, 2, 3, 4, 5, 6].map((n) => [n, true]), "plugged in one time, all together");
	a.out({ t: "size", width: 900.4, height: 600, dpi: 96 });
	a.out({ t: "size", width: 901, height: 600, dpi: 96 });
	a.out({ t: "size", width: 1e9, height: 600, dpi: 96 });
	assert.deepEqual(orders(), ["put 1 5 900 600", "size 1 901 600"]);
	view.ports.length = 0;
	view.dispatchEvent(new Event("connected"));
	assert.deepEqual(view.ports, [1, 2], "the pictures come from the new worker");
	view.dispatchEvent(new Event("agent-up"));
	window(5, { display: 1 });
	window(6);
	told();
	assert.deepEqual(orders(), ["watch", "put 1 5 901 600"]);
	say("gone 5");
	assert.deepEqual(gone, ["closed"]);
	assert.deepEqual([view.panes.has(1), view.panes.has(2), programs.free], [false, true, 5]);
	b.close();
	assert.deepEqual(orders(), ["take 1", "take 2"]);
	const c = programs.show(6, options({ gone: (why) => gone.push(why) }));
	assert.ok(c);
	programs.ended();
	assert.deepEqual([gone, programs.windows.length, programs.ready], [["closed", "closed"], 0, false], "the end of X is the end of all windows");
	orders();
	for (let i = 20; i < 27; i++) window(i);
	assert.deepEqual([20, 21, 22, 23, 24, 25, 26].map((i) => programs.show(i, options())?.display ?? null), [1, 2, 3, 4, 5, 6, null]);
	programs.end();
});

test("the page finds the window of the program that it started", async () => {
	const { programs, say, window, told, view, orders } = world(), all = new Surfaces(programs);
	told();
	const list = all.apps();
	await tick();
	say("app l3afpad 1", "Editor\n\nl3afpad\ntext/plain;");
	say("app firefox-esr 1", "Firefox\nfirefox-esr\nfirefox-esr\n");
	say("app ../bad 1", "Bad\n\nbad\n");
	say("apps 1");
	assert.deepEqual((await list).map((a) => [a.id, a.name, a.types]), [["l3afpad", "Editor", ["text/plain"]], ["firefox-esr", "Firefox", []]]);
	window(5, { kind: "Firefox-esr" });
	assert.equal(all.list()[0]!.info().app, "firefox-esr");
	orders();
	const editor = all.openApp("l3afpad");
	await tick();
	const [, name, token] = orders()[0]!.split(" ");
	assert.equal(name, "l3afpad");
	window(7, { kind: "Other" });
	window(8, { kind: "Python", unit: `bunix-app-${token}.service` });
	assert.equal((await editor)!.info().id, "x8", "by its unit, whatever its name is");
	assert.equal((await editor)!.info().app, "l3afpad");
	const second = all.openApp("firefox-esr");
	await tick();
	window(9, { kind: "Firefox-esr", unit: "run-old.service" });
	assert.equal((await second)!.info().id, "x9", "a process that runs already opens the window");
	assert.equal(await all.openApp("nothing"), null);
	view.agent.windows = (() => false) as never;
	assert.equal(await all.openApp("l3afpad"), null, "the agent does not answer");
	all.close();
});

test("a timed out or disconnected query can start again and ignores late replies", async (t) => {
	const { programs, view, orders, say } = world();
	t.mock.timers.enable({ apis: ["setTimeout"] });
	orders();
	const first = programs.apps(), icon = programs.picture("editor");
	assert.equal(programs.apps(), first);
	assert.equal(programs.picture("editor"), icon);
	assert.deepEqual(orders(), ["apps 1", "icon editor 2"]);
	t.mock.timers.tick(15_000);
	assert.deepEqual(await Promise.all([first, icon]), [[], null]);

	const retry = programs.apps(), nextIcon = programs.picture("editor");
	assert.deepEqual(orders(), ["apps 3", "icon editor 4"]);
	say("app stale 1", "Stale");
	say("apps 1");
	say("none editor 2");
	say("app editor 3", "Editor");
	say("apps 3");
	say("picture editor 4 png", Uint8Array.of(1, 2));
	assert.deepEqual((await retry).map((app) => app.name), ["editor"]);
	assert.equal((await nextIcon)?.size, 2);

	const interrupted = programs.apps(), lostIcon = programs.picture("editor");
	view.dispatchEvent(new CustomEvent("agent", { detail: false }));
	assert.deepEqual(await Promise.all([interrupted, lostIcon]), [[], null]);
	const reconnected = programs.apps();
	say("apps 5");
	say("app next 7", "Next");
	say("apps 7");
	assert.deepEqual((await reconnected).map((app) => app.name), ["next"]);
	programs.end();
});

test("two launches of one program get their own windows in reverse order", async () => {
	const { programs, say, window, orders } = world(), all = new Surfaces(programs);
	const list = all.apps();
	say("app editor 1", "Editor\nEditor\neditor\n");
	say("apps 1");
	await list;
	orders();
	const first = all.openApp("editor"), second = all.openApp("editor");
	const units = orders().map((order) => `bunix-app-${order.split(" ")[2]}.service`);
	try {
		window(10, { kind: "Editor", unit: "another.service" });
		window(12, { kind: "Editor", unit: units[1]! });
		window(11, { kind: "Editor", unit: units[0]! });
		assert.deepEqual((await Promise.all([first, second])).map((s) => s?.info().id), ["xb", "xc"]);
	} finally {
		all.close();
	}
});

test("one more window of a program goes to its first window, and an ID that X gives again is another surface", () => {
	const { programs, window, told, say } = world(), all = new Surfaces(programs), heard: string[] = [];
	window(5, { pid: 77 });
	told();
	const [first] = all.list();
	first!.watch((event, other) => heard.push(`${event} ${other?.info().id ?? ""}`));
	window(6, { pid: 77 });
	assert.deepEqual(heard, [], "nobody has a window of the browser for it");
	const shown = first!.show()!, c = shown.port();
	c.close();
	Object.assign(first!, { used: performance.now() });
	window(7, { pid: 77 });
	window(8, { pid: 78 });
	window(9, { pid: 77, parent: 5 });
	assert.deepEqual(heard, ["another x7"]);
	const { instance } = first!;
	window(5, { pid: 90, mark: "00000000000000ff" });
	assert.equal(heard.at(-1), "ended ");
	assert.notEqual(all.list().find((s) => s.info().id === "x5")!.instance, instance);
	say("gone 5");
	all.close();
});

test("without shared memory a slow window gets fewer pictures, and all of what changed", () => {
	const sent: ToPage[] = [], pixels = new Uint8Array(64 * 64 * 4), root = { x: 0, y: 0, width: 64, height: 64 };
	const gpu = { scanoutPixels: (n: number) => (n === 2 ? { pixels, offset: 0, stride: 256, width: 64, height: 64, root } : null) };
	const o = new Outlet(2, () => gpu as never, false, (m) => sent.push(m));
	const parts = () => sent.splice(0).flatMap((m) => (m.t === "pixels" ? m.parts.map((p) => `${p.x},${p.y} ${p.width}x${p.height} ${p.data.length}`) : [m.t]));
	o.screen();
	assert.deepEqual(parts(), ["screen", "0,0 64x64 16384"]);
	o.damage({ x: 1, y: 2, width: 3, height: 4 });
	o.damage({ x: 5, y: 6, width: 1, height: 1 });
	assert.deepEqual(parts(), [], "the last ones are not drawn yet");
	pixels[(2 * 64 + 1) * 4] = 99;
	o.drawn();
	assert.equal((sent[0] as ToPage & { t: "pixels" }).parts[0]!.data[0], 99, "the pixels of now");
	assert.deepEqual(parts(), ["1,2 3x4 48", "5,6 1x1 4"]);
	o.look(false);
	o.drawn();
	for (let i = 0; i < 40; i++) o.damage({ x: i, y: i, width: 1, height: 1 });
	assert.deepEqual(parts(), [], "nobody sees the window");
	o.look(true);
	const all = parts();
	assert.ok(all.length <= 16 && all[0]!.startsWith("0,0 "), all.join(" | "));
	assert.ok(all.at(-1)!.startsWith("39,39 "));
});

test("with shared memory one word wakes the window for many changes", () => {
	Object.assign(globalThis, { crossOriginIsolated: true });
	const sent: ToPage[] = [], pixels = new Uint8Array(new SharedArrayBuffer(16)), root = { x: 0, y: 0, width: 2, height: 2 };
	const o = new Outlet(1, () => ({ scanoutPixels: () => ({ pixels, offset: 0, stride: 8, width: 2, height: 2, root }) }) as never, true, (m) => sent.push(m));
	o.screen();
	for (let i = 0; i < 5; i++) o.damage({ x: i, y: 0, width: 1, height: 1 });
	assert.deepEqual(sent.map((m) => m.t), ["screen", "wake"]);
	const { screen } = sent[0] as ToPage & { t: "screen" };
	assert.equal(screen!.pixels, pixels);
	assert.equal((new DamageRing(screen!.ring!).take() as unknown[]).length, 5);
});
