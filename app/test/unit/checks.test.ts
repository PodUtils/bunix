// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { whichBrowser, type Browser } from "../../src/browser.ts";
import { freeSpace, judge, MUCH, NEEDS, type Facts } from "../../src/checks.ts";
import { loopModule, wasmSpeed } from "../../src/probe.ts";

const chrome: Browser = { name: "Chrome", version: 161, chromium: true, desktop: true };
const good: Facts = { files: null, speed: 800e6, jspi: true, browser: chrome, secure: true, isolated: true, basics: true, free: 50e9, hasDisk: false, host: "linux.example" };
const ids = (f: Partial<Facts>) => judge({ ...good, ...f }).map((p) => `${p.id}${p.stops ? "!" : ""}`);
const all = (f: Partial<Facts>) => JSON.stringify(judge({ ...good, ...f }));

test("a good browser has no problem", () => assert.deepEqual(ids({}), []));

test("each missing part gives its own problem", () => {
	assert.deepEqual(ids({ secure: false }), ["secure!"]);
	assert.deepEqual(ids({ jspi: false }), ["jspi!"]);
	assert.deepEqual(ids({ basics: false }), ["basics!"]);
	assert.deepEqual(ids({ files: "SecurityError" }), ["files!"]);
	assert.deepEqual(ids({ free: NEEDS - 1 }), ["space!"]);
	assert.deepEqual(ids({ free: 2e9 }), ["low"]);
	assert.deepEqual(ids({ isolated: false }), ["isolated"]);
	assert.deepEqual(ids({ speed: 20e6 }), ["speed"]);
});

test("a machine that is there starts also with little space", () => assert.deepEqual(ids({ free: 1e6, hasDisk: true }), ["low"]));

test("a full site gives space instructions even with an existing disk", () => {
	for (const name of ["Edge", "Chrome", "Brave"] as const) {
		const facts = { files: "QuotaExceededError", browser: { ...chrome, name }, hasDisk: true };
		assert.deepEqual(ids(facts), ["space!"]);
		assert.match(all(facts), /Free up space/);
		assert.deepEqual(ids({ ...facts, files: "SecurityError" }), ["files!"]);
	}
});

test("Edge without JSPI names its setting, an old Edge its update", () => {
	const edge: Browser = { ...chrome, name: "Edge", version: 160 };
	assert.match(all({ jspi: false, browser: edge }), /Use enhanced security for this site/);
	assert.match(all({ jspi: false, browser: { ...edge, version: 130 } }), /edge:\/\/settings\/help/);
	assert.match(all({ speed: 20e6, browser: edge }), /Use enhanced security for this site/);
});

test("Brave names its shields and its own addresses", () => {
	const brave: Browser = { ...chrome, name: "Brave" };
	assert.match(all({ files: "SecurityError", browser: brave }), /lion/);
	assert.match(all({ jspi: false, browser: brave }), /brave:\/\/settings\/content\/v8/);
	assert.doesNotMatch(all({ jspi: false, browser: brave }), /chrome:\/\//);
});

test("no message has a word of the trade", () => {
	const names: Browser["name"][] = ["Chrome", "Edge", "Brave", "Firefox", "Safari", "browser"];
	for (const name of names) for (const version of [100, 160]) for (const bad of [{ secure: false }, { jspi: false }, { files: "X" }, { free: 1 }, { speed: 1 }, { isolated: false }]) {
		const list = judge({ ...good, ...bad, browser: { name, version, chromium: !["Firefox", "Safari", "browser"].includes(name), desktop: true } });
		const text = list.map((p) => [p.text, ...p.steps].join(" ")).join(" ");
		assert.ok(text);
		assert.doesNotMatch(text, /JSPI|OPFS|SharedArrayBuffer|COOP|COEP|quota|undefined|NaN/i, text);
	}
});

test("the browsers are told apart", () => {
	const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36";
	const brands = (b: string) => ({ brands: [{ brand: "Chromium", version: "160" }, { brand: b, version: "160" }], mobile: false });
	assert.equal(whichBrowser({ userAgent: ua, userAgentData: brands("Google Chrome") }).name, "Chrome");
	assert.equal(whichBrowser({ userAgent: `${ua} Edg/160.0.0.0`, userAgentData: brands("Microsoft Edge") }).name, "Edge");
	assert.equal(whichBrowser({ userAgent: ua, userAgentData: brands("Brave"), brave: {} }).name, "Brave");
	assert.deepEqual(whichBrowser({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:150.0) Gecko/20100101 Firefox/150.0" }), { name: "Firefox", version: 150, chromium: false, desktop: true });
	assert.equal(whichBrowser({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15" }).name, "Safari");
});

test("the module of the speed test is correct and gives a speed", () => {
	const f = new WebAssembly.Instance(new WebAssembly.Module(loopModule())).exports.f as (n: number) => number;
	let x = 0;
	for (let i = 0; i < 1000; i++) x = Math.imul(x, 1103515245) + 12345 | 0;
	assert.equal(f(1000), x);
	assert.ok(wasmSpeed(100) > 1e6);
});

test("the free space is what a file can get, and not what the browser says", async (t) => {
	const had = Object.getOwnPropertyDescriptor(navigator, "storage");
	t.after(() => (had ? Object.defineProperty(navigator, "storage", had) : Reflect.deleteProperty(navigator, "storage")));
	let room = 0, aborted = 0, written = 0;
	const file = { createWritable: async () => ({
		truncate: async (n: number) => { assert.ok(Number.isInteger(n)); if (n > room) throw Object.assign(new Error("full"), { name: "QuotaExceededError" }); },
		abort: async () => void aborted++, close: async () => void written++,
	}) };
	Object.defineProperty(navigator, "storage", { configurable: true, value: { estimate: async () => ({ quota: 10e9, usage: 0 }), getDirectory: async () => ({ getFileHandle: async () => file, removeEntry: async () => {} }) } });
	room = 80e9;
	assert.equal(await freeSpace(), MUCH, "enough is enough");
	// A part of a byte: "it needs 526.4, and there are only 526" stopped each setup.
	assert.ok((await freeSpace(526_000_000.4))! >= 526_000_000.4);
	room = 200e6;
	const free = (await freeSpace(530e6))!;
	assert.ok(free <= room && free > room - 5e6, `${free}`);
	assert.equal(written, 0, "nothing is written");
	assert.ok(aborted > 5);
	room = -1;
	assert.equal(await freeSpace(), 0);
});
