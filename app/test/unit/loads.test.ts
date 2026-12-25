// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { loads, PAUSES, type Place } from "../../src/loads.ts";

/** One tab: what it remembers stays over its loads. */
function tab(store: Place["store"] = new Memory()) {
	const waits: [number, () => void][] = [];
	let reloads = 0;
	const page = () => loads({ store, key: "k", reload: () => void reloads++, after: (ms, fn) => void waits.push([ms, fn]) });
	return { page, waits, reloads: () => reloads, run: () => { for (const [, fn] of waits.splice(0)) fn(); } };
}
class Memory {
	readonly #m = new Map<string, string>();
	getItem(k: string) { return this.#m.get(k) ?? null; }
	setItem(k: string, v: string) { this.#m.set(k, v); }
	removeItem(k: string) { this.#m.delete(k); }
}
const el = (tagName: string, more = {}) => {
	const put: unknown[] = [];
	return { tagName, ...more, put, cloneNode: () => "copy", replaceWith: (x: unknown) => void put.push(x) };
};
const program = () => el("SCRIPT", { type: "module" });

test("a page without its program loads again twice, and then it waits for the user", () => {
	const t = tab();
	for (const ms of PAUSES) {
		const p = t.page();
		p.failed(program());
		// The event "load" comes all the same.
		p.loaded();
		assert.deepEqual(t.waits.map(([n]) => n), [ms]);
		t.run();
	}
	assert.equal(t.reloads(), 2);
	t.page().failed(program());
	assert.equal(t.waits.length, 0, "no third time by itself");
	// The user loads it again: that is a new beginning.
	t.page().failed(program());
	assert.equal(t.waits.length, 1);
});

test("a page that came whole forgets the failed ones", () => {
	const t = tab();
	t.page().failed(program());
	t.run();
	t.page().loaded();
	const p = t.page();
	p.failed(program());
	assert.deepEqual(t.waits.map(([n]) => n), [PAUSES[0]]);
});

test("without a place for the number the page never loads again by itself", () => {
	const no = () => { throw new Error("SecurityError"); }, t = tab({ getItem: no, setItem: no, removeItem: no }), p = t.page();
	p.failed(program());
	p.loaded();
	assert.equal(t.waits.length, 0);
});

test("a lost style sheet comes again without a new load, and a picture is of no interest", () => {
	const t = tab(), p = t.page(), css = el("LINK", { rel: "stylesheet" });
	p.failed(el("IMG"));
	p.failed(el("SCRIPT", { type: "" }));
	assert.equal(t.waits.length, 0);
	for (let i = 0; i < 4; i++) p.failed(css);
	t.run();
	assert.deepEqual([css.put.length, t.reloads()], [PAUSES.length, 0]);
});
