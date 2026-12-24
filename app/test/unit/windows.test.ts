// SPDX-License-Identifier: 0BSD
// The host of the program windows, with a desktop and viewers that are made up.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { View } from "../../../mem/src/machine.ts";
import { icon, key, size, surfaceInfo, title } from "../../src/windows/data.ts";
import type { Surface, WindowDesktop } from "../../src/windows/desktop.ts";
import { MAX_VIEWS, WindowHost } from "../../src/windows/host.ts";
import type { Target, ToHost, ToView } from "../../src/windows/protocol.ts";
import { ProgramVisibility } from "../../src/windows/visibility.ts";

const MACHINE = "ab".repeat(16), LIFE = "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f";
// The viewer lives as long as nobody frees its lock.
Object.defineProperty(navigator, "locks", { configurable: true, value: { request: (_: string, o: { signal?: AbortSignal }) => new Promise((_, no) => o.signal?.addEventListener("abort", () => no(new Error("aborted")))) } });
const tick = () => new Promise((r) => setTimeout(r, 0));

type Watcher = Parameters<Surface["watch"]>[0];
class Fake implements Surface {
	readonly instance: string;
	readonly id: string;
	app = "editor";
	watchers = new Set<Watcher>();
	/** What happened, in its order. */
	calls: string[] = [];
	room = true;
	constructor(id: string) {
		this.id = id;
		this.instance = `life-${id}`;
	}
	info() {
		return { id: this.id, app: this.app, title: `Title ${this.id}`, width: 640, height: 480, icon: null };
	}
	watch(fn: Watcher) {
		this.watchers.add(fn);
		return () => void this.watchers.delete(fn);
	}
	show() {
		if (!this.room) return null;
		this.calls.push("show");
		return { port: () => { this.calls.push("port"); return new MessageChannel().port1; }, close: () => void this.calls.push("desktop") };
	}
	requestClose() {
		this.calls.push("close");
	}
	tell(...m: Parameters<Watcher>) {
		for (const fn of [...this.watchers]) fn(...m);
	}
}

/** The end of a port that the host has. The test plays the viewer. */
class Port extends EventTarget {
	sent: ToView[] = [];
	closed = false;
	onmessage: ((e: { data: unknown }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	postMessage(m: ToView, transfer: { close?(): void }[] = []) {
		this.sent.push(m);
		for (const p of transfer) p.close?.();
	}
	close() {
		this.closed = true;
	}
	say(m: ToHost) {
		this.onmessage?.({ data: m });
	}
	last<T extends ToView["t"]>(t: T) {
		return this.sent.findLast((m): m is ToView & { t: T } => m.t === t);
	}
}

function world(...surfaces: Fake[]) {
	const w = {
		surfaces, held: true, visible: [] as boolean[], asks: [] as Surface[], starts: [] as string[],
		open: null as (() => Promise<Surface | null>) | null,
		host: null as unknown as WindowHost,
		view(target: Target, hello = true, windowClosed?: () => boolean): Port {
			const p = new Port();
			w.host.accept(p as unknown as MessagePort, target, windowClosed);
			if (hello) p.say({ t: "hello", version: 1, machine: MACHINE, target, lifetime: LIFE });
			return p;
		},
		of: (s: Fake): Target => ({ t: "surface", id: s.id, instance: s.instance }),
	};
	const desktop: WindowDesktop = {
		module: "pane.js", onWish: null, ready: async () => true, list: () => w.surfaces, watch: () => () => {}, apps: async () => [],
		openApp: (app) => (w.starts.push(app), w.open ? w.open() : Promise.resolve(null)),
	};
	w.host = new WindowHost({
		machine: MACHINE, desktop: async () => desktop, current: () => desktop, address: (f) => `https://example.invalid/${f}`, held: () => w.held,
		visibility: (v) => void w.visible.push(v), asks: (s) => void w.asks.push(s), lifetime: Promise.resolve(LIFE),
	});
	return w;
}

test("a viewer gets its window, and news of it", async () => {
	const s = new Fake("one"), w = world(s), p = w.view(w.of(s));
	await tick();
	const got = p.last("surface")!;
	assert.equal(got.instance, s.instance);
	assert.equal(got.module, "https://example.invalid/pane.js");
	s.tell("metadata");
	assert.equal(p.last("metadata")!.info.title, "Title one");
	const other = new Fake("two");
	s.tell("another", other);
	assert.deepEqual(p.last("another")!.target, w.of(other));
	assert.equal(p.last("another")!.info.width, 640);
	other.tell("ended");
	assert.equal(p.last("dialog-ended")?.instance, other.instance);
	assert.equal(other.watchers.size, 0);
	s.tell("ended");
	assert.ok(p.last("ended") && p.closed);
	assert.equal(s.watchers.size, 0);
	w.host.close();
});

test("a viewer that greets wrongly gets nothing", async () => {
	const s = new Fake("one"), w = world(s), of = w.of(s);
	for (const [m, why] of [
		[{ t: "hello", version: 2, machine: MACHINE, target: of, lifetime: LIFE }, "version"],
		[{ t: "hello", version: 1, machine: "cd".repeat(16), target: of, lifetime: LIFE }, "target"],
		[{ t: "hello", version: 1, machine: MACHINE, target: { ...of, instance: "other" }, lifetime: LIFE }, "target"],
		[{ t: "hello", version: 1, machine: MACHINE, target: of, lifetime: "x" }, "target"],
		[{ t: "close-program" }, "version"],
	] as [ToHost, string][]) {
		const p = w.view(of, false);
		p.say(m);
		assert.equal(p.last("error")?.why, why);
		assert.ok(p.closed);
	}
	assert.deepEqual(s.calls, []);
	assert.equal(w.view({ t: "surface", id: "../x", instance: "y" }).last("error")?.why, "target");
	w.held = false;
	assert.equal(w.view(of).last("error")?.why, "ownership");
});

test("a window that is loaded again keeps its program; closing its popup ends it, and only it", async (t) => {
	const a = new Fake("a"), b = new Fake("b"), w = world(a, b), first = w.view(w.of(a)), other = w.view(w.of(b));
	await tick();
	t.mock.timers.enable({ apis: ["setTimeout"] });
	first.say({ t: "detach" });
	t.mock.timers.tick(2900);
	const again = w.view(w.of(a), true, () => true);
	for (let i = 0; i < 8; i++) await Promise.resolve();
	assert.ok(again.last("surface"));
	t.mock.timers.tick(60_000);
	assert.deepEqual(a.calls, ["show", "port", "port"], "no close, and no way over the desktop");
	again.say({ t: "detach" });
	t.mock.timers.tick(3000);
	assert.deepEqual(a.calls.slice(3), ["close"]);
	assert.deepEqual(w.asks, []);
	t.mock.timers.tick(5000);
	assert.deepEqual(a.calls.slice(4), ["desktop"], "it did not close: it asks something, on the desktop");
	assert.deepEqual(w.asks, [a]);
	assert.deepEqual(b.calls, ["show", "port"]);
	assert.equal(other.closed, false);
});

test("a ten-second reload keeps the same display", async (t) => {
	const s = new Fake("one"), w = world(s), first = w.view(w.of(s));
	await tick();
	t.mock.timers.enable({ apis: ["setTimeout"] });
	first.say({ t: "detach" });
	t.mock.timers.tick(10_000);
	const second = w.view(w.of(s));
	for (let i = 0; i < 8; i++) await Promise.resolve();
	assert.equal(second.last("surface")?.instance, s.instance);
	assert.deepEqual(s.calls, ["show", "port", "port"]);
	w.host.close();
});

test("a viewer that loses its port can return after the reload timer", async (t) => {
	const s = new Fake("one"), w = world(s);
	const p = w.view(w.of(s), true, () => false);
	await tick();
	t.mock.timers.enable({ apis: ["setTimeout"] });
	p.dispatchEvent(new Event("close"));
	t.mock.timers.tick(3000);
	t.mock.timers.tick(60_000);
	assert.deepEqual(s.calls, ["show", "port", "desktop"]);
	assert.deepEqual(w.asks, []);
	const again = w.view(w.of(s));
	for (let i = 0; i < 8; i++) await Promise.resolve();
	assert.equal(again.last("surface")?.instance, s.instance);
	w.host.close();
});

test("the user moves a program to the desktop: it does not end", async () => {
	const s = new Fake("one"), w = world(s), p = w.view(w.of(s));
	await tick();
	assert.equal(w.host.shows(s), true);
	p.say({ t: "to-desktop" });
	assert.deepEqual(s.calls, ["show", "port", "desktop"]);
	assert.equal(w.host.shows(s), false);
});

test("a second window of the same program window takes it over", async () => {
	const s = new Fake("one"), w = world(s), a = w.view(w.of(s));
	await tick();
	const b = w.view(w.of(s));
	await tick();
	assert.equal(a.last("error")?.why, "target");
	assert.ok(b.last("surface"));
	assert.deepEqual(s.calls, ["show", "port", "port"]);
	w.host.close();
	assert.ok(b.last("paused"));
	assert.deepEqual(s.calls, ["show", "port", "port"], "the end of the session changes nothing for the program");
});

test("each start of a program is one start, also when its window goes away meanwhile", async () => {
	const s = new Fake("new"), w = world(), wait = Promise.withResolvers<Surface | null>();
	w.open = () => wait.promise;
	const p = w.view({ t: "app", app: "editor" });
	await tick();
	assert.ok(p.last("starting"));
	p.say({ t: "detach" });
	wait.resolve(s);
	await tick();
	assert.deepEqual(w.starts, ["editor"]);
	assert.equal(p.last("surface"), undefined);
	assert.deepEqual(s.calls, [], "the program stays on the desktop");
});

test("no room, no window, too many windows", async () => {
	const s = new Fake("one"), w = world(s);
	s.room = false;
	const p = w.view(w.of(s)), gone = w.view({ t: "surface", id: "one", instance: "earlier" });
	await tick();
	assert.deepEqual(p.last("on-desktop")?.target, w.of(s));
	assert.equal(gone.last("error")?.why, "unavailable");
	const many = Array.from({ length: MAX_VIEWS + 1 }, () => w.view(w.of(s), false));
	assert.equal(many.at(-1)!.last("error")?.why, "limit");
	assert.equal(many[0]!.closed, false);
	w.host.close();
	assert.ok(many.every((x) => x.closed));
});

test("Linux stays awake as long as one window is on the screen", async () => {
	const s = new Fake("one"), w = world(s), p = w.view(w.of(s));
	await tick();
	p.say({ t: "visible", on: false });
	p.say({ t: "visible", on: true });
	p.say({ t: "detach" });
	assert.deepEqual(w.visible, [true, false, true, false]);
	const page = { hidden: false, all: new Set<() => void>(), onChange(fn: () => void) { this.all.add(fn); return () => void this.all.delete(fn); } }, v = new ProgramVisibility(page as View), seen: boolean[] = [];
	const off = v.onChange(() => seen.push(v.hidden));
	const show = (on: boolean) => { page.hidden = !on; for (const fn of page.all) fn(); };
	v.programs(true);
	show(false);
	assert.equal(v.hidden, false);
	v.programs(false);
	show(true);
	assert.deepEqual(seen, [true, false]);
	off();
	assert.equal(page.all.size, 0);
	w.host.close();
});

test("what the guest names has its limits", () => {
	for (const name of ["a", "libreoffice-writer", "org.gnome.Maps", "python3.13", "Z".repeat(64)]) assert.equal(key(name), true, name);
	for (const name of ["", "a".repeat(65), ".", "..", ".hidden", "-x", "a/b", "a\\b", "%2f", "x?y", "#", "app\n", "α", null, 12, ["x"]]) assert.equal(key(name), false, String(name));
	for (const [w, h, ok] of [[1, 1, true], [8192, 8192, true], [0, 1, false], [1, 8193, false], [1.5, 2, false], [NaN, 1, false], ["12", 12, false]] as const) assert.equal(size(w, h), ok);
	assert.equal(title("a\u0000b\u0085c\u202ed\u2069e\u200ff"), "abcdef");
	assert.equal(title("x".repeat(119) + "🗀" + "z"), "x".repeat(119) + "🗀");
	const all = new Uint8Array(64).fill(57), got = icon({ width: 2, height: 1, rgba: all.subarray(8, 16) })!;
	all.fill(0);
	assert.deepEqual([...got.rgba], Array(8).fill(57), "a copy of its own");
	for (const v of [null, "data:image/svg+xml,x", { width: 257, height: 1, rgba: new Uint8Array(257 * 4) }, { width: 1, height: 1, rgba: new Uint8Array(3) }, { width: 1, height: 1, rgba: [0, 1, 2, 3] }]) assert.equal(icon(v), null);
	const s = { id: "x1", app: "editor", title: "Doc\u202eument", width: 640, height: 480, icon: "https://example.invalid/icon", exec: "no" };
	assert.deepEqual(surfaceInfo(s), { id: "x1", app: "editor", title: "Document", width: 640, height: 480, icon: null });
	for (const change of [{ id: "../1" }, { app: "/command" }, { width: 0 }, { height: 8193 }]) assert.equal(surfaceInfo({ ...s, ...change }), null);
});
