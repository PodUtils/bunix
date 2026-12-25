// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Content } from "../../src/content.ts";
import { contentPath, digestOf, type Feature, type System } from "../../src/release.ts";
import { packageFile } from "../../src/setup/work.ts";
import { look } from "../../src/setup/here.ts";
import { asRoot, MemCaches, MemDir, release, site } from "./fakes.ts";

const desktop = (packages: string[]): Feature => ({
	group: "desktop", needs: [], packages, bytes: 1, space: 1, seconds: 1, layer: null, packs: [],
});
const hasDesktop = (packages: string[]) => (s: System) => { s.features = { desktop: desktop(packages) }; };

test("an installed Linux finds the last published package list for its image", async () => {
	const old = await release({}, hasDesktop([]));
	const tried = await release({}, hasDesktop(["bunix-desktop"]));
	const current = await release({ image: "another image" }, hasDesktop(["other-package"]));
	const saved = old.release.systems.test!, files = new Map([...tried.files, ...current.files]), sent: string[] = [];
	const index = { format: 1, images: { [saved.image]: tried.name }, releases: [current.name, tried.name] };
	files.set("releases.json", new TextEncoder().encode(JSON.stringify(index)));
	const content = new Content({ page: new URL("http://site/"), fetch: site(files, sent), caches: new MemCaches(), root: asRoot(new MemDir()) });
	const inspect = () => look(saved, [], current.release, async () => [], { system: "test", content });
	assert.deepEqual((await inspect()).all.desktop?.packages, ["bunix-desktop"]);
	assert.deepEqual(sent.map((url) => new URL(url).pathname), ["/releases.json", `/c/${tried.name}/release.json`]);
	for (const bad of [
		{ ...index, releases: [current.name] },
		{ ...index, images: { [saved.image]: current.name } },
		{ ...index, images: { [saved.image]: "missing" } },
	]) {
		files.set("releases.json", new TextEncoder().encode(JSON.stringify(bad)));
		assert.deepEqual((await inspect()).never, ["desktop"]);
	}
	files.delete("releases.json");
	assert.deepEqual((await inspect()).never, ["desktop"]);
});

test("the current package list needs no lookup and must match the system as well as the image", async () => {
	const old = await release({}, hasDesktop([])), tried = await release({}, hasDesktop(["bunix-desktop"]));
	const saved = old.release.systems.test!, good = tried.release.systems.test!;
	const newest = { ...tried.release, systems: { other: { ...good, features: { desktop: desktop(["other-package"]) } }, test: good } };
	const sent: string[] = [];
	const content = new Content({ page: new URL("http://site/"), fetch: site(new Map(), sent), caches: new MemCaches(), root: asRoot(new MemDir()) });
	const here = await look(saved, [], newest, async () => [], { system: "test", content });
	assert.deepEqual(here.all.desktop?.packages, ["bunix-desktop"]);
	assert.deepEqual(sent, []);
	assert.deepEqual((await look(saved, [], newest, async () => [])).never, ["desktop"]);
});

test("a desktop supplied by a layer or the base image stays when a package becomes available", async () => {
	const old = await release({}, hasDesktop([]));
	const tried = await release({}, hasDesktop(["bunix-desktop"]));
	const plain = old.release.systems.test!;
	for (const saved of [
		{ ...plain, layered: ["desktop"] },
		{ ...plain, layered: ["desktop"], features: { desktop: {
			...desktop(["bunix-desktop"]), own: { part: "a".repeat(64), brings: [], version: "2+b", size: 1, space: 1 },
		} } },
		{ ...plain, features: { desktop: { ...plain.features!.desktop!, onBase: true as const } } },
	]) {
		for (const recorded of [[], ["desktop"]]) {
			const here = await look(saved, recorded, tried.release, async () => []);
			assert.deepEqual(here.has, ["desktop"]);
			assert.deepEqual(here.stays, ["desktop"]);
		}
	}
	const text = await look(plain, ["desktop"], tried.release, async () => []);
	assert.deepEqual(text.has, []);
	assert.deepEqual(text.all.desktop?.packages, ["bunix-desktop"]);
	const installed = await look(plain, ["desktop"], tried.release, async (names) => names);
	assert.deepEqual(installed.has, ["desktop"]);
	assert.deepEqual(installed.stays, []);
});

test("the archived trial supplies the package file after the site changes its image", async () => {
	const old = await release({}, hasDesktop([]));
	const tried = await release({}, hasDesktop(["bunix-desktop"]));
	const current = await release({ image: "another image" }, hasDesktop([]));
	const bytes = new TextEncoder().encode("package file from the older release");
	const digest = await digestOf(bytes), file = "bunix-desktop.deb";
	tried.release.systems.test!.features!.desktop!.own = { part: digest, brings: [], version: "2+b", size: 1, space: 1 };
	tried.release.parts[digest] = { role: "package", need: "demand", bytes: bytes.length, files: [file] };
	const manifest = new TextEncoder().encode(JSON.stringify(tried.release)), name = await digestOf(manifest);
	const saved = old.release.systems.test!, sent: string[] = [];
	const files = new Map([
		["releases.json", new TextEncoder().encode(JSON.stringify({ format: 1, releases: [name], images: { [saved.image]: name } }))],
		[contentPath(name, "release.json"), manifest], [contentPath(digest, file), bytes],
	]);
	const content = new Content({ page: new URL("http://site/"), fetch: site(files, sent), caches: new MemCaches(), root: asRoot(new MemDir()) });
	const here = await look(saved, [], current.release, async () => [], { system: "test", content });
	assert.equal(here.all.desktop?.own?.part, digest);
	assert.equal(sent.some((url) => url.endsWith(file)), false);
	assert.ok(here.packageRelease);
	assert.deepEqual(await packageFile(content, here.packageRelease, digest), bytes);
});

test("a Linux with an older desktop is offered the newer one, with the switches that came with it", async () => {
	const pack: Feature = { ...desktop(["bunix-desktop"]), own: { part: "a".repeat(64), brings: [], version: "2+b", size: 1, space: 1 } };
	const reader: Feature = { ...desktop(["orca"]), needs: ["desktop"] };
	const old = await release({}, hasDesktop([])), tried = await release({}, (s) => { s.features = { desktop: pack, "screen-reader": reader }; });
	const saved = { ...old.release.systems.test!, layered: ["desktop"] };
	const see = (version: string | null) => look(saved, ["desktop"], tried.release, async () => [], undefined, async () => version);
	const before = await see("0");
	assert.equal(before.desktop?.newer, true);
	assert.deepEqual(before.has, ["desktop"]);
	assert.equal(before.all["screen-reader"], undefined, "the scripts of the old desktop cannot switch it on");
	const after = await see("2+b");
	assert.equal(after.desktop?.newer, false);
	assert.deepEqual(after.all["screen-reader"]?.packages, ["orca"]);
	assert.equal((await see(null)).desktop?.newer, false, "Linux did not say");
});
