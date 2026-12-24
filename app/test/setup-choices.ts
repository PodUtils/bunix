// SPDX-License-Identifier: 0BSD
// The browser cases of the page with everything: each single thing by itself,
// one of several, a program by its name; and the way back later. setup.ts
// runs them.

import type { Bench, Case } from "./case.ts";
import { open, own, page, picture, ready, text, until } from "./setup-steps.ts";
import type { Tab } from "./site.ts";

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

export const choices: Record<string, Case> = { everything: { run: everything } };
