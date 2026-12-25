// SPDX-License-Identifier: 0BSD
// The browser cases of the page with everything: each single thing by itself,
// one of several, a program by its name; and the way back later. setup.ts
// runs them.

import { join } from "node:path";
import type { Bench, Case } from "./case.ts";
import { open, own, page, picture, press, ready, text, until, works } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

const on = (page: string) => `document.getElementById('setup').dataset.page === '${page}'`;
/** The rows that the user sees. */
const rows = (t: Tab) => t.p.evaluate("[...document.querySelectorAll('.feature')].filter((x) => x.offsetParent).map((x) => x.querySelector('input, select, button').id.replace('feature-', ''))") as Promise<string[]>;
const installed = "PATH=$PATH:/usr/games; for p in mc jq zsh sl; do command -v $p >/dev/null && echo $p; done; sed -n 's/^user:.*://p' /etc/passwd";

async function everything(x: Bench): Promise<void> {
	const t = await open(x);
	await own(t, "features", "terminal");
	const few = await rows(t);
	await picture(t, "choose");
	await t.p.click("#features-all");
	const all = await rows(t);
	x.note(`${few.length} usual choices, ${all.length} with everything`);
	x.ok(few.includes("tools") && !few.includes("jq") && all.includes("jq") && all.includes("shell"), `rows: ${few} / ${all}`);
	await picture(t, "everything");
	// A name that the list has too: its box is ticked, now and later, and nothing is installed by a second way.
	await t.p.fill("#features-name", "mc");
	await t.p.click("#features-add");
	x.eq(await t.p.evaluate("[document.getElementById('feature-tools').checked, document.querySelectorAll('.named li').length, document.getElementById('features-name-help').lastChild.textContent.trim()]"),
		[true, 0, "mc is Midnight Commander. It's ticked in the list above now."], "a typed name that is a program of the list");
	await t.p.click("#feature-tools");
	x.ok(!/ticked in the list/.test(await text(t)), "the word about the tick goes with the tick");
	x.match(await text(t), /sudo apt remove/);
	await t.p.fill("#features-find", "file manager");
	x.eq(await rows(t), ["tools"], "the search");
	await picture(t, "everything-find");
	await t.p.click("#feature-tools");
	await t.p.fill("#features-find", "nothing like this");
	x.match(await text(t), /Nothing found here/);
	await t.p.fill("#features-find", "");
	await t.p.selectOption("#feature-shell", "shell-zsh");
	x.match(await text(t), /Setup also added Zsh to your selection/);
	await t.p.fill("#features-name", "Not A Name!");
	await t.p.click("#features-add");
	x.match(await text(t), /isn't the name of a program/);
	await t.p.fill("#features-name", "sl");
	await t.p.press("#features-name", "Enter");
	for (const p of ["features", "pc"]) {
		x.eq(await page(t), p, "the page");
		await t.p.click("#setup button.main");
	}
	x.match(await text(t), /Midnight Commander, Zsh, Zsh as your shell and sl/);
	await picture(t, "everything-summary");
	await t.p.click("#setup button.main");
	await ready(x, t);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	x.eq(await t.must(installed), "mc\nzsh\nsl\n/usr/bin/zsh", "exactly what was chosen");
	await t.type("echo $ZSH_VERSION-$((6*7))");
	await t.waitText(/\n5[.\d]*-42\n/);

	// Later: the same page, the other way round.
	await t.p.click("#m-more");
	await t.p.click("[data-do=programs]");
	await t.p.click("#features-all");
	await t.p.selectOption("#feature-shell", "");
	await t.p.click("#feature-zsh");
	await t.p.click("#feature-jq");
	await picture(t, "everything-later");
	await t.p.click("#setup button.main");
	await until(t, "the end of the change", on("ready"), 10 * 60_000);
	await t.p.click("#setup button.main");
	x.eq(await t.must(installed), "mc\njq\nsl\n/usr/bin/bash", "after the change");
	x.eq(await t.p.evaluate("bunix.record.features"), ["tools", "jq"], "the record");
}

/** Bytes a second: 320 Mbit/s. A test server on the same PC is so quick that the page does not take its two pieces for a measurement (measure.ts), and then it names no time. */
const LINE = 40e6;
/** "Text only" on the first page: its size and time, and a Linux without a desktop. */
async function light(x: Bench): Promise<void> {
	const t = await open(x), words = (id: string) => t.p.evaluate(`document.getElementById(${JSON.stringify(id)}).textContent`) as Promise<string>;
	await until(t, "the time on this line, at both", "/ Setup takes /.test(document.getElementById('setup-offer').textContent) && / MB, (about|less)/.test(document.getElementById('setup-text').textContent)", 60_000);
	const full = Number(/about (\d+) MB/.exec(await words("setup-offer"))?.[1]), less = Number(/only: (\d+) MB/.exec(await words("setup-text"))?.[1]);
	x.ok(less > 0 && less < full, `text only is smaller: ${less} of ${full} MB`);
	await own(t, "use");
	x.match(await t.p.evaluate("document.getElementById('setup').innerText") as string, new RegExp(`Downloads ${less} MB in all\\.`), "the same size on the page of the desktop");
	await t.p.goto(x.s.url);
	await until(t, "the first page", "document.getElementById('setup').dataset.page === 'welcome'", 60_000);
	await t.p.click("#setup-text");
	await ready(x, t);
	await works(x, t, []);
}

/**
 * The time on the first page is that of the line, also when the page has much
 * to do while the pieces come. Then it reads all bytes in one go at the end,
 * and by its own clock the line looks many times too quick, or like none.
 */
async function busy(x: Bench): Promise<void> {
	const said: string[] = [];
	for (const ms of [0, 2500]) {
		const t = await x.tab(`(() => { const real = fetch; let once = ${ms}; globalThis.fetch = (...a) => {
			const r = real(...a);
			if (once && /1024k-0001$/.test(String(a[0]?.url ?? a[0]))) { const n = once; once = 0; setTimeout(() => { for (const end = performance.now() + n; performance.now() < end;); }, 30); }
			return r;
		}; })()`);
		await until(t, "the first page", "document.getElementById('setup').dataset.page === 'welcome'", 60_000);
		await until(t, "the time on it", "/ Setup takes /.test(document.getElementById('setup-offer').textContent)", 30_000).catch(() => {});
		said.push(await t.p.evaluate("/ Setup takes ([^.]*)/.exec(document.getElementById('setup-offer').textContent)?.[1] ?? 'no time'") as string);
		await t.p.close();
	}
	x.note(`at rest: ${said[0]}; busy: ${said[1]}`);
	const [rest, full] = said.map((s) => Number(/(\d+) minutes/.exec(s)?.[1] ?? 0)) as [number, number];
	x.ok(rest >= 4 && Math.abs(full - rest) <= 1, `minutes at 1.2 MB a second: ${rest} at rest, ${full} when the page is busy`);
}

/** Right after setup, in the same visit: Linux starts again when the user wants it, with other memory too, and when they say it in Linux. */
async function again(x: Bench): Promise<void> {
	const t = await open(x), boot = () => t.sh("cat /proc/sys/kernel/random/boot_id").then((r) => r.stdout.trim(), () => "");
	await own(t, "summary", "terminal");
	await t.p.click("#setup button.main");
	await ready(x, t);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.must("echo mine >/home/user/file; sync");
	const ways: [string, () => Promise<unknown>][] = [
		["Restart in the menu", async () => { await t.p.click("#m-more"); await t.p.click("[data-do=restart]"); await t.p.click("dialog[open] button:not([value=cancel]):last-of-type"); }],
		["another size of memory", async () => { await t.p.click("#m-more"); await t.p.click("[data-do=memory]"); await t.p.selectOption("#memory", "768"); await t.p.click("#memory-ok"); }],
		["sudo reboot", () => t.type("sudo reboot")],
	];
	for (const [name, go] of ways) {
		const was = await boot();
		await go();
		for (const end = Date.now() + 60_000; ; await sleep(200)) {
			const now = await t.p.evaluate("bunix.session.state") === "running" ? await boot() : "";
			if (now && now !== was) break;
			x.ok(Date.now() < end, `${name}: Linux did not start again, and the page shows "${await t.p.evaluate("document.body.dataset.view")}" with a session that is ${await t.p.evaluate("bunix.session.state")}`);
		}
		await t.mayStartAnew(name);
		x.eq(await t.must("cat /home/user/file"), "mine", `the file after: ${name}`);
	}
	x.eq(await t.p.evaluate("bunix.session.memoryMiB"), 768, "the memory");
}

const LOOK = "/home/user/.config/bunix/look.conf";
/** The desktop opens as the page has shown it: dark on a dark page, and with no word about it on a light one. */
async function dark(x: Bench): Promise<void> {
	const dir = x.dir;
	for (const colorScheme of ["dark", "light"]) {
		(x as { dir: string }).dir = `${dir}-${colorScheme}`;
		await x.b.close();
		await x.browser();
		const t = await open(x);
		await (t.p as unknown as { emulateMedia(o: object): Promise<void> }).emulateMedia({ colorScheme });
		await press(x, t, ["welcome"]);
		await t.p.click("#setup button.main");
		await t.waitRunning();
		x.eq(await t.must(`grep ^dark ${LOOK}; stat -c %U ${LOOK} 2>/dev/null; true`), colorScheme === "dark" ? "dark 1\nuser" : "", colorScheme);
		// The bar reads that at its start, and sets the windows and the programs to it.
		await t.p.click("#m-desktop");
		const theme = () => t.must("sed -n 's/^gtk-theme-name=//p' /home/user/.config/gtk-3.0/settings.ini 2>/dev/null; true");
		for (const end = Date.now() + 90_000; !await theme(); await sleep(500)) x.ok(Date.now() < end, "the desktop started");
		x.eq(await theme(), `bunix-${colorScheme}`, "the look of the desktop");
		await sleep(5000);
		if (process.env.PICTURES) await t.p.screenshot({ path: join(process.env.PICTURES, `desktop-${colorScheme}.png`) });
	}
	(x as { dir: string }).dir = dir;
}

export const choices: Record<string, Case> = { everything: { run: everything }, light: { options: { rate: LINE }, run: light }, busy: { options: { rate: 1.2e6 }, run: busy }, again: { run: again }, dark: { run: dark } };
