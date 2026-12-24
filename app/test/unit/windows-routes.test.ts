// SPDX-License-Identifier: 0BSD
// How a browser window with a program finds its machine: the addresses, the
// way through the service worker, the popup, and the shortcut for the Start menu.

import assert from "node:assert/strict";
import { test } from "node:test";
import { launcher } from "../../src/windows/catalog.ts";
import { connectWindow, type ConnectionOptions } from "../../src/windows/connect.ts";
import type { Surface } from "../../src/windows/desktop.ts";
import { locate } from "../../src/windows/discovery.ts";
import type { WindowHost } from "../../src/windows/host.ts";
import { openInstaller } from "../../src/windows/install.ts";
import { PopupHost } from "../../src/windows/popup.ts";
import type { Target, ToView } from "../../src/windows/protocol.ts";
import { relayRequest, type RelayOptions } from "../../src/windows/relay.ts";
import { appManifest, windowResource } from "../../src/windows/resources.ts";
import { windowRoute, windowURL } from "../../src/windows/routes.ts";

const MACHINE = "ab".repeat(16), base = new URL("https://example.invalid/preview/"), app = "org.example.Draw";
const url = windowURL(base, MACHINE, app), read = (s: string) => windowRoute(base, s), signal = () => new AbortController().signal;
const wanted: Target = { t: "app", app }, one: Target = { t: "surface", id: "x1", instance: "0123456789abcdef" };

test("an address keeps the site, the machine, the program and the window", () => {
	assert.equal(url.href, `${base}w/${MACHINE}/${app}/`);
	assert.deepEqual(read(url.href), { machine: MACHINE, app, file: "page", target: wanted });
	assert.deepEqual(read(windowURL(base, MACHINE, app, one).href)?.target, one);
	for (const file of ["manifest.webmanifest", "icon-192.png", "icon-512.png"]) assert.equal(read(new URL(file, url).href)?.file, file);
	for (const path of ["page", "icon.svg", "a/b", "?m=else", "#s=one", "#s=one&i=two&i=three", "#s=one&i=two&x=1", "icon-192.png#s=one&i=two"]) assert.equal(read(url + path), null, path);
	for (const path of [url.href.replace("/preview/", "/"), url.href.replace(MACHINE, "abc"), url.href.replace(app, "x%2fy"), url.href.replace(".invalid/", ".invalid.other/")]) assert.equal(read(path), null, path);
	assert.throws(() => windowURL(base, MACHINE, "../x"));
	assert.throws(() => windowURL(base, "bad", app));
});

type Client = Awaited<ReturnType<RelayOptions["windows"]>>[number];
function worker(holders: (string | null)[], clients: Client[] = [], from = url.href) {
	let asked = 0;
	const w = { visits: 0, postMessage(data: unknown, ports: MessagePort[]) {
		void relayRequest({ base, timeoutMs: 50, holder: async () => holders[Math.min(asked++, holders.length - 1)]!, windows: async () => { w.visits++; return clients; } }, { data, ports, source: { type: "window", url: from } });
	} };
	return w as typeof w & Pick<ServiceWorker, "postMessage">;
}
const answers = (port: () => MessagePort, at = base.href): Client => ({ id: "c", type: "window", url: at, postMessage(_: unknown, [reply]: Transferable[]) {
	(reply as MessagePort).postMessage({ t: "found", version: 1 }, [port()]);
	(reply as MessagePort).close();
} });

test("the way through the service worker", async () => {
	assert.deepEqual(await locate(worker([null]), wanted, signal()), { t: "absent" });
	assert.deepEqual(await locate(worker(["page"]), wanted, signal()), { t: "busy" }, "somebody has the machine and does not answer");
	for (const from of [`${base}index.html`, url.href.replace("/preview/", "/other/"), url.href.replace(app, "mail")]) {
		const w = worker(["page"], [], from);
		assert.deepEqual(await locate(w, wanted, signal()), { t: "invalid" }, from);
		assert.equal(w.visits, 0);
	}
	let probes = 0;
	const c = new MessageChannel(), page = answers(() => (probes++, c.port2)), found = await locate(worker(["page"], [page, { ...page, url: `${base}other.html` }]), wanted, signal());
	assert.ok(found.t === "found");
	assert.equal(probes, 1, "only a page that can have a machine is asked");
	const heard = new Promise((done) => (c.port1.onmessage = (e) => done(e.data)));
	found.port.postMessage("hello");
	assert.equal(await heard, "hello");
	c.port1.close();
	const d = new MessageChannel();
	assert.deepEqual(await locate(worker(["first", "second"], [answers(() => d.port2)]), wanted, signal()), { t: "busy" }, "the machine moved in the middle");
	d.port1.close();
	assert.equal(relayRequest({} as RelayOptions, { data: { t: "else" }, ports: [], source: null }), null);
});

test("a window starts a machine only when nobody has it", async () => {
	const o = (more: Partial<ConnectionOptions>): ConnectionOptions => ({
		route: read(url.href)!, begin: () => assert.fail("a start"), locate: () => assert.fail("a search"), ...more,
	});
	const c = new MessageChannel(), { port1: port } = c;
	assert.equal(await connectWindow(o({ popup: () => port }), wanted, signal()), port, "the opener answers");
	assert.equal(await connectWindow(o({ locate: async () => ({ t: "found", port }) }), wanted, signal()), port);
	for (const [t, why] of [["busy", "ownership"], ["invalid", "target"]] as const) await assert.rejects(connectWindow(o({ locate: async () => ({ t }) }), wanted, signal()), { why });
	let begun = 0;
	const got = await connectWindow(o({ begin: async (id) => { assert.equal(id, MACHINE); begun++; }, locate: async () => (begun ? { t: "found", port } : { t: "absent" }) }), wanted, signal());
	assert.equal(got, port);
	assert.equal(begun, 1);
	await assert.rejects(connectWindow(o({}), { t: "app", app: "other" }, signal()), { why: "target" });
	const abort = new AbortController(), late = Promise.withResolvers<Awaited<ReturnType<ConnectionOptions["locate"]>>>();
	let closed = 0;
	const call = connectWindow(o({ locate: () => late.promise }), wanted, abort.signal);
	abort.abort();
	late.resolve({ t: "found", port: { close: () => closed++ } as unknown as MessagePort });
	await assert.rejects(call, { name: "AbortError" });
	assert.equal(closed, 1);
	c.port2.close();
});

test("only the window that the page opened can join, at the address that it was opened with", () => {
	type Child = { closed: boolean; location: { href: string }; focused: number; focus(): void };
	const accepted: Target[] = [], children: Child[] = [];
	let blocked = false;
	const win = Object.assign(new EventTarget(), {
		screen: { availWidth: 1000, availHeight: 700 }, asked: "",
		open(href: string, _: string, how: string) {
			if (blocked) return null;
			win.asked = how;
			children.push({ closed: false, location: { href }, focused: 0, focus() { this.focused++; } });
			return children.at(-1)!;
		},
	});
	const host = { o: { machine: MACHINE }, held: true, accept: (_: MessagePort, t: Target) => accepted.push(t) } as unknown as WindowHost;
	const popups = new PopupHost(host, base, win as unknown as Window), s = { instance: one.t === "surface" ? one.instance : "", info: () => ({ id: "x1", app, title: "", width: 1600, height: 500, icon: null }) } as unknown as Surface;
	const join = (source: unknown, target: Target) => {
		const sent: ToView[] = [], event = new Event("message");
		Object.assign(event, { source, origin: base.origin, ports: [{ postMessage: (m: ToView) => sent.push(m), close() {} }], data: { t: "bunix-window-popup", version: 1, machine: MACHINE, target } });
		win.dispatchEvent(event);
		return sent[0]?.t;
	};
	blocked = true;
	assert.deepEqual(popups.open(s), { error: "blocked" });
	blocked = false;
	popups.open(s);
	assert.equal(win.asked, "popup,width=960,height=500", "not larger than the screen");
	popups.open(s);
	assert.equal(children.length, 1);
	assert.equal(children[0]!.focused, 1, "a window that is there comes to the front");
	assert.equal(join({ location: children[0]!.location }, one), "error");
	assert.equal(join(children[0], one), "bunix-popup-accepted");
	children[0]!.location.href = url.href;
	assert.equal(join(children[0], one), "error");
	popups.start(app);
	assert.equal(children[1]!.location.href, url.href);
	children[1]!.location.href = windowURL(base, MACHINE, app, one as Target & { t: "surface" }).href;
	popups.open(s);
	assert.equal(children[1]!.focused, 1, "also one that has started the program itself");
	assert.deepEqual(accepted, [one]);
	popups.close();
});

test("a shortcut has one identity, and the service worker answers for it", async () => {
	const a = launcher(MACHINE, "one", "One", null), b = launcher(MACHINE, "two", "Tw\u202eo", null), root = windowURL(base, MACHINE, "one"), m = appManifest(base, a);
	for (const k of ["id", "scope", "start_url"] as const) assert.equal(m[k], root.pathname);
	assert.equal(appManifest(base, b).name, "Two (bunix)");
	assert.equal(appManifest(base, { ...a, name: "New name" }).id, m.id);
	assert.notEqual(appManifest(base, b).id, m.id);
	assert.throws(() => launcher(MACHINE, "../one", "One", null));
	const known: boolean[] = [], sizes: number[] = [], o = {
		base, catalog: { get: async (id: string, name: string) => (id === MACHINE && name === "one" ? a : null) },
		shell: async (_: unknown, k: boolean) => (known.push(k), new Response("shell", { headers: { "content-type": "text/html" } })),
		defaultIcon: async (n: number) => (sizes.push(n), new Response("png")),
	}, ask = (path: string) => windowResource(o, new Request(new URL(path, root)));
	const shell = (await ask("./"))!;
	assert.equal(shell.headers.get("cross-origin-opener-policy"), "same-origin");
	assert.equal(shell.headers.get("cross-origin-embedder-policy"), "require-corp");
	await ask("../absent/");
	assert.deepEqual(known, [true, false]);
	assert.equal(((await (await ask("manifest.webmanifest"))!.json()) as { id: string }).id, root.pathname);
	assert.equal((await ask("../absent/manifest.webmanifest"))!.status, 404);
	await ask("icon-512.png");
	assert.deepEqual(sizes, [512]);
	assert.equal(ask("extra.js"), null);
	assert.equal(windowResource(o, new Request(root, { method: "POST" })), null);
});

test("the page for the installation opens in the click, and waits for the record", async () => {
	const make = () => {
		const stored = Promise.withResolvers<void>(), calls: unknown[] = [], child = { opener: {}, closed: false, document: { title: "", body: { textContent: "" } }, location: { href: "about:blank", replace(to: string) { this.href = to; } } };
		return { stored, calls, child, win: { open: () => (calls.push("open"), child) } as unknown as Window, store: { remember: (...a: unknown[]) => (calls.push(a), stored.promise) } };
	};
	const editor = { id: "editor", name: "Wr\u202eiter" }, icon = async () => null, x = make(), done = openInstaller(MACHINE, base, editor, icon, x.store, x.win);
	assert.deepEqual(x.calls, ["open"], "in the click");
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(x.child.location.href, "about:blank");
	x.stored.resolve();
	assert.equal(await done, "opened");
	assert.deepEqual(x.calls[1], [MACHINE, "editor", "Writer", null]);
	const r = read(x.child.location.href)!;
	assert.deepEqual([r.install, r.app, x.child.opener], [true, "editor", null]);
	const bad = make(), failed = openInstaller(MACHINE, base, editor, icon, bad.store, bad.win);
	bad.stored.reject(new Error("quota"));
	assert.equal(await failed, "failed");
	assert.equal(bad.child.location.href, "about:blank");
	assert.equal(await openInstaller(MACHINE, base, editor, icon, bad.store, { open: () => null } as unknown as Window), "blocked");
});
