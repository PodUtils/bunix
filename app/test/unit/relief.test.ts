// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { composition } from "../../../design/src/composition.ts";
import { Scene, type SceneState } from "../../src/scene.ts";

function picture(change: Partial<SceneState> = {}) {
	return composition({
		...new Scene().now, system: "debian", features: ["desktop", "browser", "office"],
		life: "making", page: "progress", step: "loading", ...change
	}, "light");
}

test("a time estimate cannot finish a download or install a program", () => {
	const s = picture({ part: 1, share: { kernel: 10, image: 90 }, parts: { kernel: 1 } });
	assert.equal(s.pose, "making");
	assert.ok(s.layers.some(l => l.id === "writer"));
	assert.ok(s.layers.every(l => !l.colour));
});

test("system layers follow the bytes, including roles that have not reported", () => {
	const share = { kernel: 10, image: 90 };
	const base = (parts: Record<string, number>) => picture({ parts, share }).layers
		.filter(l => l.id !== "writer" && l.id !== "firefox");
	const first = base({ kernel: 1 });
	const middle = base({ kernel: 0, image: .7 });
	const nearly = base({ kernel: 0, image: 1 });
	const last = base({ kernel: 1, image: 1 });
	assert.ok(middle.filter(l => l.colour).length > first.filter(l => l.colour).length);
	assert.ok(nearly.some(l => !l.colour));
	assert.ok(last.every(l => l.colour));
});

test("no colour is asked for before the first parts of Linux are here", () => {
	const share = { kernel: 10, image: 90 };
	assert.equal(picture({ share, parts: {} }).first, false);
	assert.equal(picture({ share, parts: { kernel: 1 } }).first, false);
	assert.ok(picture({ features: ["desktop"], share, parts: { kernel: 1, image: .08 } }).layers.every(l => !l.colour));
	assert.equal(picture({ share, parts: { kernel: 1, image: .2 } }).first, true);
	assert.equal(picture({ share, parts: {}, step: "starting" }).first, true);
});

test("the dock and the icons show only programs that are chosen, and during setup only what is installed", () => {
	const ids = (change: Partial<SceneState>) => picture(change).layers.map(l => l.id).filter(id => /^(dock|icons)/.test(id)).sort().join(" ");
	const choose = { life: "none", page: "features", step: null } as const;
	assert.equal(ids({ ...choose, features: ["desktop"] }), "dock-plain icons-plain");
	assert.equal(ids({ ...choose, features: ["desktop", "browser"] }), "dock-browser icons");
	assert.equal(ids({ ...choose, features: ["desktop", "office"] }), "dock-office icons-plain");
	assert.equal(ids({ ...choose, features: ["desktop", "browser", "office"] }), "dock icons");
	assert.equal(ids({ step: "features", done: ["desktop"] }), "dock-plain icons-plain");
	assert.equal(ids({ step: "features", done: ["desktop", "browser"] }), "dock-browser icons");
});

test("the simple look of setup has its own picture, and nothing of the other look", () => {
	const s = picture({ life: "none", page: "features", step: null, features: ["desktop", "browser", "simple-look"] });
	assert.equal(s.system, "debian-simple");
	assert.deepEqual(s.layers.map(l => l.id), ["wall"]);
});

test("each program follows its own installation result", () => {
	const layers = picture({ step: "features", done: ["desktop", "office"], part: .99 }).layers;
	assert.equal(layers.find(l => l.id === "writer")?.colour, true);
	assert.equal(layers.find(l => l.id === "firefox")?.colour, false);
	const ready = picture({ page: "ready", step: null, done: ["desktop", "office"], part: 1 });
	assert.equal(ready.pose, "ready");
	assert.ok(ready.layers.some(l => l.id === "writer" && l.colour));
	assert.ok(!ready.layers.some(l => l.id === "firefox" && l.colour));
});

test("the same editor can come from either installed feature", () => {
	for (const feature of ["code", "python"]) {
		const layers = picture({ features: ["desktop", "code", "python"], done: [feature], step: "features" }).layers;
		assert.deepEqual(layers.filter(l => l.id === "editor").map(l => l.colour), [true]);
	}
});

test("three windows fit beside the shortcuts and above the dock", () => {
	const s = picture({ features: ["desktop", "browser", "python", "office"] });
	const windows = s.layers.filter(l => !/^(wall|dock|clock|icons)/.test(l.id));
	assert.equal(windows.length, 3);
	const icons = s.layers.find(l => l.id.startsWith("icons"))!;
	const dock = s.layers.find(l => l.id.startsWith("dock"))!;
	for (const w of windows) {
		assert.ok(w.x >= icons.x + icons.w && w.x + w.w <= 800, w.id);
		assert.ok(w.y >= 0 && w.y + w.h <= dock.y, w.id);
	}
});

test("a system with terminal photography uses its own session", () => {
	for (const system of ["alpine", "arch", "ubuntu"]) {
		const s = picture({ system, life: "off" });
		assert.equal(s.pose, "asleep");
		assert.ok(s.layers.some(l => l.id.startsWith("text")));
		assert.ok(s.layers.every(l => (l.id === "wall" || l.id.startsWith("text")) && !l.colour));
	}
});
