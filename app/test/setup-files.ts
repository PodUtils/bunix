// SPDX-License-Identifier: 0BSD
// The browser cases of the setup file (docs/setup-file.md). setup.ts runs them.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Bench } from "./case.ts";
import { open, page, reach, ready, text, until } from "./setup-steps.ts";
import type { Tab } from "./site.ts";

async function pickRecipe(t: Tab, path: string): Promise<void> {
	const [picker] = await Promise.all([t.p.waitForEvent("filechooser"), t.p.click("#setup-file")]);
	await picker.setFiles(path);
	await until(t, "the file review", "document.getElementById('setup').dataset.page === 'summary'", 5000);
}

/** Two first-visit tabs approve different recipes: one of them wins, and the other keeps its page. */
export async function fileRace(x: Bench): Promise<void> {
	const a = await open(x), b = await open(x);
	const first = join(x.dir, "first.bunix.json"), other = join(x.dir, "other.bunix.json");
	writeFileSync(first, JSON.stringify({ bunix: 1, features: [], commands: ["date", "pwd"] }), "utf8");
	writeFileSync(other, JSON.stringify({ bunix: 1, features: [], commands: ["pwd", "date"] }), "utf8");
	await pickRecipe(a, first);
	await pickRecipe(b, other);
	await a.p.click("#setup-next");
	await until(a, "the first installation record", "bunix.record?.id", 30_000);
	await b.p.click("#setup-next");
	await until(b, "a conflict on the review", "document.getElementById('setup-no')", 15_000);
	x.eq([await b.view(), await page(b), await b.p.evaluate("bunix.record")], ["setup", "summary", null], "the second tab stays with its reviewed choices");
	x.ok((await text(b)).includes("pwd"), "the reviewed command remains visible");
	await b.p.click("#setup-no a");
	await b.waitView("home");
	x.eq(await b.p.evaluate("document.querySelectorAll('#home h2').length"), 1, "only the first machine exists");
}

/** Review, install and export a recipe. `cut`: the browser is killed in a shell command after its predecessor was recorded. */
export async function file(x: Bench, cut = false): Promise<void> {
	let t = await open(x);
	const commands = ["id -un >> setup-proof", ...(cut ? ["if [ ! -e began ]; then touch began && sync && echo interrupt-here && sleep 120; fi"] : []), "pwd >> setup-proof", "printf '%s\\n' 'café' >> setup-proof"];
	const recipe = { bunix: 1, system: "debian", features: [], settings: { title: "Lab" }, packages: ["dash"], commands };
	const path = join(x.dir, "lab.bunix.json");
	writeFileSync(path, JSON.stringify(recipe), "utf8");
	await pickRecipe(t, path);
	const review = await text(t);
	for (const line of commands) x.ok(review.includes(line), "the full command is visible");
	x.match(review, /run twice/);
	x.eq(await t.p.evaluate("bunix.machines.unfinished().then(xs => xs.length)"), 0, "nothing installed before consent");
	await t.p.click("#setup-next");
	if (cut) {
		await reach(x, t, "commands", "bunix.record.setup.nextCommand === 1 && document.querySelector('#setup-say pre').textContent.split('\\n').includes('interrupt-here')");
		x.b.kill("browser");
		await x.b.gone();
		await x.browser();
		t = await open(x, "kill");
	}
	await ready(x, t);
	await t.p.click("#setup-next");
	await t.waitRunning();
	x.eq(await t.must("cat /home/user/setup-proof"), "user\n/home/user\ncafé", "each completed command ran once in the user's home");
	x.eq(await t.must("dpkg-query -W -f='${Status}' dash"), "install ok installed", "the named package");
	await t.p.click("#m-more");
	const [download] = await Promise.all([t.p.waitForEvent("download"), t.p.click("[data-do=recipe]")]);
	const saved = join(x.dir, "saved.bunix.json");
	await download.saveAs(saved);
	const doc = JSON.parse(readFileSync(saved, "utf8"));
	x.eq([doc.bunix, doc.system, doc.features, doc.settings.title, doc.commands], [1, "debian", [], "Lab", commands], "exported recipe");
	x.ok(doc.packages.includes("dash"), "the saved package choice");
}
