// SPDX-License-Identifier: 0BSD
// A package of ours on its way into a Linux that is there (setup/bring.ts), and the screen that it brings.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Machine } from "../../../mem/src/machine.ts";
import type { System } from "../../src/release.ts";
import { bring, INSTALL, newer } from "../../src/setup/bring.ts";
import { screenFor } from "../../systems/layers.ts";

const own = { part: "", brings: [], version: "2+b", size: 1, space: 1 };
const file = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

test("the desktop as a package brings the packages of its layer, and no others", () => {
	const layer = file("desktop/feature/desktop/packages.debian").split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean);
	assert.deepEqual(JSON.parse(file("app/systems/debian/features.json")).desktop.own.brings, layer);
});

test("the bytes come into Linux in order, in pieces that one call can take, and Linux gets their hash", async () => {
	const bytes = Uint8Array.from({ length: 100_001 }, (_, i) => i * 7), part = createHash("sha256").update(bytes).digest("hex"), calls: string[][] = [];
	const m = { exec: async ({ args }: { args: string[] }) => (calls.push(args), { stdout: "", stderr: "", exitCode: 0 }) } as unknown as Machine;
	await bring(m, { ...own, part }, bytes);
	const pieces = calls.slice(0, -1);
	assert.deepEqual(Buffer.concat(pieces.map((a) => Buffer.from(a[3]!, "base64"))), Buffer.from(bytes));
	assert.deepEqual(pieces.map((a) => a[4]), ["0", "45000", "90000"]);
	assert.ok(pieces.every((a) => a.join(" ").length < 65_000), "a call of 64 KB or more is refused");
	assert.equal(calls.at(-1)![3], part);
});

test("no room and a refusal are different faults", async () => {
	const says = (stderr: string) => ({ exec: async () => ({ stdout: "", stderr, exitCode: 1 }) }) as unknown as Machine;
	await assert.rejects(bring(says("sh: write error: No space left on device"), { ...own, part: "" }, new Uint8Array(1)), { code: "disk-full" });
	await assert.rejects(bring(says("no"), { ...own, part: "" }, new Uint8Array(1)), { code: "guest-refused" });
});

test("Linux gets no source of packages and no key by it", () => {
	const all = file("app/src/setup/bring.ts") + file("desktop/feature/package.sh");
	assert.doesNotMatch(all, /sources\.list|\/etc\/apt|trusted\.gpg|keyrings|apt-key/i);
	assert.match(INSTALL, /apt-mark auto/, "what came only for ours goes with it");
});

test("only a Linux with the desktop gets a screen, whether it came in a layer or later", () => {
	const f = (own?: object) => ({ desktop: { needs: [], packages: ["bunix-desktop"], ...(own ? { own } : {}) } });
	const p = { desktop: { part: "p" }, selections: [{ features: ["desktop"], layers: [] }], features: f({ part: "d", brings: [] }) } as unknown as System;
	assert.equal(screenFor(p, []), null);
	assert.equal(screenFor(p, ["python"]), null);
	assert.equal(screenFor(p, ["desktop"]), p.desktop);
	assert.equal(screenFor({ ...p, features: {} } as System, []), p.desktop, "an image that has one by itself");
});

test("a desktop is newer only when its files differ; the time of the source says which one, and a layer from before versions is older than all", () => {
	assert.ok(newer("2+b", "1+a"));
	assert.ok(newer("2+b", "0"));
	assert.ok(!newer("2+b", "2+c"), "built again from the same source");
	assert.ok(!newer("3+b", "2+b"), "the same files from a later commit");
	assert.ok(!newer("2+b", "3+a"), "the site went back");
	assert.ok(!newer("2+b", ""), "no desktop, or Linux did not say");
});
