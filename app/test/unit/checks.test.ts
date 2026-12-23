// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { whichBrowser, type Browser } from "../../src/browser.ts";
import { judge, NEEDS, type Facts } from "../../src/checks.ts";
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
