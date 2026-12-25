// SPDX-License-Identifier: 0BSD
// What "Add or remove programs" says is what Linux has. Each program of the
// catalogue is added to a Linux that is there, and removed again, as a person
// does it; then Linux itself is asked for its packages and its test. What the
// names of the packages are comes from features.json and not from the site: a
// release with an empty list is the fault that this looks for.
//
//   node test/later-add.ts [usual] [singles] [text] [before]
//   usual   the programs of the usual page once in and once out, in a Linux with a desktop
//   singles the same for each thing of "Show everything" that the usual page does not have
//   text    a Linux with text only: no desktop, the reason, and the way to another Linux
//   before  a Linux that the version OLD_SITE has made, with what it wrote into its record
//
// It needs the internet for the packages (config.json of the site).

import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { CATALOG } from "../src/setup/choices.ts";
import { readSite, Switch } from "./builds.ts";
import { main, type Bench } from "./case.ts";
import { leave, open, own, page, picture, ready, text, until } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

interface Source { packages: string[]; check?: string[]; parts?: string[]; on?: string[] }
const source = JSON.parse(readFileSync(new URL("../systems/debian/features.json", import.meta.url), "utf8")) as Record<string, Source>;
const { entries } = CATALOG;
/** Only a layer brings it. */
const fixed = Object.keys(source).filter((id) => !source[id]!.packages.length && !source[id]!.on);

/** What Linux says: which of its packages are there, without those of the image, and whether it works. */
async function linux(t: Tab, id: string): Promise<{ all: boolean; own: string; works: boolean }> {
	const { packages, check } = source[id]!;
	const r = packages.length ? await t.sh(`for p in ${packages.join(" ")}; do dpkg-query -W -f '\${db:Status-Abbrev}\\n' $p 2>/dev/null | grep -q '^.i' || { echo "no $p"; continue; }; grep -qxF $p /usr/lib/podos/image-packages || echo "own $p"; done`, "root", 60_000) : null;
	const lines = r?.stdout.split("\n").filter(Boolean) ?? [];
	const works = check ? (await t.p.evaluate(([file, args]) => (globalThis as never as { bunix: { session: { machine: { exec(o: object): Promise<{ exitCode: number }> } } } }).bunix.session.machine.exec({ file: "/usr/bin/env", args: [file, ...args as string[]], user: "user", timeout: 120_000 }), [check[0], check.slice(1)] as [string, string[]])).exitCode === 0 : false;
	return { all: !lines.some((l) => l.startsWith("no ")), own: lines.filter((l) => l.startsWith("own ")).map((l) => l.slice(4)).join(" "), works };
}

/** The user opens the page, ticks and unticks, and applies it. A question of the page is written down, and answered with "go on". */
async function change(x: Bench, t: Tab, bad: string[], { on = [], off = [], everything = false }: { on?: string[]; off?: string[]; everything?: boolean }): Promise<void> {
	await programs(t);
	if (everything) await t.p.click("#features-all");
	for (const [ids, want] of [[off, false], [on, true]] as const) for (const id of ids) {
		const one = Object.entries(entries).find(([, e]) => e.one && Object.hasOwn(e.one, id))?.[0], at = `document.getElementById("feature-${one ?? id}")`;
		if (!await t.p.evaluate(`!!${at} && !${at}.disabled`)) { bad.push(`${id}: the page has no box for it`); continue; }
		if (one) await t.p.selectOption(`#feature-${one}`, want ? id : "");
		else if (await t.p.evaluate(`${at}.checked`) !== want) await t.p.click(`#feature-${id}`);
	}
	const says = /(Adds|Removes) [^]*$/.exec(await text(t))?.[0].slice(0, 200) ?? "";
	if (/about 0 MB/.test(says)) bad.push(`the page says: ${says}`);
	const t0 = Date.now();
	await t.p.click("#setup button.main");
	for (const end = Date.now() + 25 * 60_000; await page(t) !== "ready"; await sleep(200)) {
		if (Date.now() > end) throw new Error(`25 minutes for ${on} / ${off}: ${await text(t)}`);
		const asks = await t.p.evaluate("document.querySelector('.trouble:not([hidden]) button') && document.querySelector('.trouble').innerText") as string | null;
		if (!asks) continue;
		bad.push(`a question: ${asks.replace(/\s+/g, " ")}`);
		await t.p.evaluate("[...document.querySelectorAll('.trouble:not([hidden]) button')].at(-1).click()");
		await sleep(1000);
	}
	x.note(`${on.length ? `in: ${on.join(", ")}. ` : ""}${off.length ? `out: ${off.join(", ")}. ` : ""}${((Date.now() - t0) / 1000).toFixed(0)} s`);
	const last = await text(t);
	for (const re of [/Still installed: .*/, /Left out: .*/, /.* didn't pass a quick test/]) if (re.test(last)) bad.push(`at the end: ${re.exec(last)![0]}`);
	await t.p.click("#setup button.main");
	for (const id of on) {
		const l = await linux(t, id);
		if (!l.all || !l.works) bad.push(`${id}: added, and Linux ${l.all ? "has it, but it does not work" : "does not have it"}`);
	}
	for (const id of off) {
		const l = await linux(t, id);
		// A program of a bundle can need the same package as one that stays or comes.
		const own = l.own.split(" ").filter((p) => p && !on.some((x) => source[x]!.packages.includes(p)));
		if (own.length || l.works) bad.push(`${id}: removed, and Linux still has ${own.join(" ") || "it"}`);
	}
}

async function programs(t: Tab): Promise<void> {
	await t.p.click("#m-more");
	await t.p.click("[data-do=programs]");
	await until(t, "the list of the programs", "document.body.dataset.view === 'setup' && document.getElementById('setup').dataset.page === 'features'", 30_000);
}

const well = (t: Tab) => t.must("dpkg --audit; apt-get check >/dev/null && echo good");

/** Everything that a Linux can get later, in the two cases that share it. */
async function each(x: Bench, which: "usual" | "singles"): Promise<void> {
	const t = await open(x), bad: string[] = [];
	await own(t, "use");
	await t.p.click("#use-desktop");
	await t.p.click("#setup button.main");
	await until(t, "the programs", "document.getElementById('setup').dataset.page === 'features'", 20_000);
	if (await t.p.evaluate("document.getElementById('feature-browser').checked")) await t.p.click("#feature-browser");
	for (const p of ["features", "pc", "summary"]) {
		x.eq(await page(t), p, "the page");
		await t.p.click("#setup button.main");
	}
	await ready(x, t);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.must("echo mine >/home/user/file; sync");
	// As most people see it, with the bundles; or each single thing: two of one bundle that share a package are not there at the same time.
	const usual = Object.keys(source).filter((id) => !fixed.includes(id) && !entries[id]?.more && !Object.values(entries).some((e) => e.of?.includes(id) || e.one && Object.hasOwn(e.one, id)));
	const late = ["calc", "paint", "player", "shell-fish", "screen-reader"], more = Object.keys(source).filter((id) => !fixed.includes(id) && !usual.includes(id) && !late.includes(id) && id !== "fish");
	if (which === "usual") {
		await change(x, t, bad, { on: usual });
		await change(x, t, bad, { off: usual });
	} else {
		await change(x, t, bad, { on: more, everything: true });
		await change(x, t, bad, { off: more, on: [...late, "fish"], everything: true });
		await change(x, t, bad, { off: [...late, "fish"], everything: true });
	}
	x.note(`${which === "usual" ? usual.length : more.length + late.length + 1} of ${Object.keys(source).length} programs, each once in and once out; not to be changed: ${fixed.join(", ")}`);
	const { works } = await linux(t, "desktop");
	if (!works) bad.push("the desktop does not work any more");
	const rec = await t.p.evaluate("bunix.record.features");
	if (JSON.stringify(rec) !== '["desktop"]') bad.push(`the record at the end: ${JSON.stringify(rec)}`);
	x.eq(bad, [], "faults");
	x.eq(await well(t), "good", "the packages");
	x.eq(await t.must("cat /home/user/file"), "mine", "the file of the user");
}

/** The list in a Linux with text only: nothing that needs a desktop, and the page says why. */
async function noDesktop(x: Bench, t: Tab, name: string): Promise<void> {
	await programs(t);
	for (const everything of [false, true]) {
		if (everything) await t.p.click("#features-all");
		const ids = await t.p.evaluate("[...document.querySelectorAll('.feature input[type=checkbox]')].map((x) => x.id.replace('feature-', ''))") as string[];
		x.eq(ids.filter((id) => id === "desktop" || entries[id]?.needs?.includes("desktop")), [], "programs in the list that this Linux cannot get");
		x.ok(ids.includes("python"), `the others are there: ${ids}`);
		await picture(t, `${name}${everything ? "-all" : ""}`);
	}
	x.match(await text(t), /This Linux is text only, and you can't add a desktop to it yet[^]*set up another Linux with a desktop\. That downloads up to \d+ MB\. This Linux and its files stay as they are\. You can't move files/);
	x.eq(await t.p.evaluate("[bunix.record.features, document.getElementById('m-desktop').checkVisibility()]"), [[], false], "the record, and the button of the desktop");
}

async function textOnly(x: Bench): Promise<void> {
	const t = await open(x);
	x.match(await text(t), /Install text only: \d+ MB[^]*It has no desktop, and you can't add one later yet\./, "the first page says it before the click");
	await picture(t, "first-page");
	await t.p.click("#setup-text");
	await ready(x, t);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.must("echo mine >/home/user/file; sync");
	await noDesktop(x, t, "text-only");
	await t.p.click("#programs-new");
	await t.waitFor("document.getElementById('setup')?.dataset.page === 'welcome'");
	x.match(await text(t), /Set up another Linux/);
	await t.p.goto(x.s.url);
	await t.waitRunning();
	x.eq(await t.must("cat /home/user/file"), "mine", "the old Linux and its file");
}

/** The files of a site as links, with the relay of the one under test, and the content of both, as a host keeps it. */
function site(out: string, files: string, ...content: string[]): string {
	const now = process.env.OUT!;
	rmSync(out, { recursive: true, force: true });
	mkdirSync(join(out, "c"), { recursive: true });
	for (const f of readdirSync(files)) if (f !== "c") cpSync(join(files, f), join(out, f), { recursive: true });
	for (const f of ["config.json", "relay.json"]) if (existsSync(join(now, f))) copyFileSync(join(now, f), join(out, f));
	for (const from of content) for (const d of readdirSync(join(from, "c"))) if (!existsSync(join(out, "c", d))) symlinkSync(join(from, "c", d), join(out, "c", d), "junction");
	return out;
}

/**
 * The version before wrote programs into the record that were never installed,
 * and took out some that never went. The new one opens such a Linux, says what
 * is there, and can now do what the user had asked for.
 */
async function before(x: Bench): Promise<void> {
	const now = process.env.OUT!, old = process.env.OLD_SITE;
	if (!old) throw new Error("OLD_SITE: the files of the version before");
	const from = site(`${x.dir}-old`, old, old), to = site(`${x.dir}-new`, now, now, old), dir = x.dir;
	const ask = async (t: Tab, id: string) => {
		await programs(t);
		await t.p.click(`#feature-${id}`);
		await t.p.click("#setup button.main");
		for (const end = Date.now() + 5 * 60_000; await page(t) !== "ready"; await sleep(300)) {
			if (Date.now() > end) throw new Error(`5 minutes: ${await text(t)}`);
			await t.p.evaluate("[...document.querySelectorAll('.trouble:not([hidden]) button')].at(-1)?.click()");
		}
		await t.p.click("#setup button.main");
	};
	/** The first visit after a deployment can still show the old page, and gets the new one behind it. */
	const visit = async (): Promise<Tab> => {
		for (let i = 0; i < 4; i++) {
			await x.browser();
			const t = await open(x);
			await t.waitRunning();
			if (await t.p.evaluate("bunix.site.build") === readSite(to).site.build) return t;
			for (const end = Date.now() + 60_000; Date.now() < end && !await t.p.evaluate("navigator.serviceWorker.getRegistration().then((r) => !!r?.waiting)"); await sleep(100));
			await leave(x, t);
		}
		throw new Error("the new page did not come");
	};
	try {
		for (const kind of ["text", "desktop"]) {
			(x as { dir: string }).dir = `${dir}-${kind}`;
			const show = new Switch(x, from), bad: string[] = [];
			await x.b.close();
			await show.to(from);
			await x.browser();
			let t = await open(x);
			if (kind === "text") {
				await own(t, "summary", "terminal");
				await t.p.click("#setup button.main");
			} else await t.p.click("#setup button.main");
			await ready(x, t);
			await t.p.click("#setup button.main");
			await t.waitRunning();
			await t.must("echo mine >/home/user/file; sync");
			for (const id of kind === "text" ? ["browser"] : ["office", "browser"]) await ask(t, id);
			const wrote = await t.p.evaluate("bunix.record.features") as string[];
			x.note(`${kind}: the version before wrote ${JSON.stringify(wrote)}`);
			x.eq([...wrote].sort(), kind === "text" ? ["browser", "desktop"] : ["desktop", "office"], "the record of the version before");
			await until(t, "a save", "bunix.session.machine.stats?.saved", 60_000);
			await leave(x, t);
			await show.to(to);
			t = await visit();
			if (kind === "text") {
				await noDesktop(x, t, "before-text");
				await t.p.click("#setup-back");
			} else {
				await programs(t);
				x.eq(await t.p.evaluate("['browser', 'office'].map((id) => document.getElementById('feature-' + id).checked)"), [true, false], "Firefox never went, and Office never came");
				await t.p.click("#setup-back");
				await change(x, t, bad, { on: ["office"], off: ["browser"] });
				x.eq(bad, [], "faults");
				x.eq((await t.p.evaluate("bunix.record.features") as string[]).toSorted(), ["desktop", "office"], "the record");
			}
			// Now this Linux as any other one: each kind of program in and out, with a new start in the middle, which also brings the kernel of the new version.
			const mine = kind === "text" ? ["desktop", "browser", "office"] : [], can = (ids: string[]) => ids.filter((id) => !mine.includes(id));
			await change(x, t, bad, { on: can(["browser", "tools"]), off: can(["office"]) });
			const boot = () => t.sh("cat /proc/sys/kernel/random/boot_id").then((r) => r.stdout.trim(), () => ""), was = await boot();
			await t.p.click("#m-more");
			await t.p.click("[data-do=restart]");
			await t.p.click("#ask-yes");
			for (const end = Date.now() + 120_000; ; await sleep(200)) {
				const id = await t.p.evaluate("bunix.session.state") === "running" ? await boot() : "";
				if (id && id !== was) break;
				if (Date.now() > end) throw new Error(`Linux did not start again: ${await t.p.evaluate("document.body.dataset.view")}, ${await t.p.evaluate("bunix.session.state")}`);
			}
			await t.mayStartAnew("the user restarted Linux");
			x.note(`${kind}: after the restart the kernel is ${await t.p.evaluate("bunix.session.system.kernel.slice(0, 12)")}, before ${readSite(from).system.kernel.slice(0, 12)}`);
			await change(x, t, bad, { off: can(["browser", "tools"]) });
			x.eq(bad, [], "faults");
			x.eq(await t.p.evaluate("bunix.record.features"), kind === "text" ? [] : ["desktop"], "the record at the end");
			x.eq(await well(t), "good", "the packages");
			x.eq(await t.must("cat /home/user/file"), "mine", "the file of the user");
			show.end();
		}
	} finally {
		(x as { dir: string }).dir = dir;
		for (const d of [from, to]) rmSync(d, { recursive: true, force: true });
	}
}

await main({ usual: { run: (x) => each(x, "usual") }, singles: { run: (x) => each(x, "singles") }, text: { run: textOnly }, before: { run: before } });
