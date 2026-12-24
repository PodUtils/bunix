// SPDX-License-Identifier: 0BSD
// The browser case of an upgrade: a new Linux gets the files of the old one,
// the old one stays as it was, and a kill in the copy loses nothing. The site
// has one system, so it is an upgrade to the same one. setup.ts runs it.

import type { Bench, Case } from "./case.ts";
import { leave, open, picture, press, reach, ready, text, until } from "./setup-steps.ts";
import type { Tab } from "./site.ts";

const FILES = "cat ~user/notes; stat -c '%U %a' ~user/secret; readlink ~user/link; ls -A ~user/deep/er; [ -e ~user/.bashrc ] && echo still || echo removed; md5sum <~user/big; ls /usr/games/sl; ls /etc/mine 2>/dev/null || echo 'no /etc'";

async function upgrade(x: Bench): Promise<void> {
	let t = await open(x);
	await press(x, t, ["welcome"]);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	// What a person leaves in a Linux, and one thing that the disk may not have yet.
	await t.must("cd ~user && echo one >notes && echo s >secret && chmod 600 secret && ln -s notes link && mkdir -p 'deep/er' && echo x >'deep/er/a b' && rm .bashrc && head -c 60000000 /dev/urandom >big && touch /etc/mine && chown -h user: notes secret link deep deep/er big");
	await t.must("apt-get update -q >/dev/null 2>&1; apt-get install -y -q sl >/dev/null 2>&1; ls /usr/games/sl");
	await t.type("echo two >>notes; echo w$((40+2))");
	await t.waitText(/\nw42\s/);
	const want = (await t.must(FILES)).replace("/etc/mine", "no /etc"), old = await t.p.evaluate("bunix.record.id") as string;
	await t.p.evaluate("bunix.upgrade.same = true");
	await t.p.click("#m-more");
	await t.p.click("[data-do=upgrade]");
	x.match(await text(t), /Upgrade to the newest Debian/);
	await picture(t, "upgrade");
	await Promise.all([t.p.waitForEvent("load"), t.p.click("#setup button.main")]);
	await t.waitFor("!!globalThis.bunix");
	await reach(x, t, "files", "document.getElementById('setup-bar').value > 0");
	x.b.kill("browser");
	await x.b.gone();
	await x.browser();
	// Two of them now: the start page has the one with the cut setup first.
	t = await x.tab();
	await t.waitFor("document.body.dataset.view === 'home'");
	await t.p.click("#home button.main");
	await until(t, "the setup goes on", "document.body.dataset.sceneStep || document.getElementById('setup').dataset.page === 'ready'", 60_000);
	await picture(t, "upgrade-files");
	await ready(x, t);
	x.match(await text(t), /Your old Linux is still there/);
	await picture(t, "upgrade-ready");
	await t.p.click("#setup button.main");
	await t.waitRunning();
	x.eq(await t.must(FILES), want, "the files in the new Linux");
	x.eq(await t.must("systemctl is-system-running; mount | grep -c /run/old || :; ls /run/old 2>/dev/null | wc -l"), "running\n0\n0", "nothing is left of the old disk");
	await leave(x, t);

	// The old one is as it was, and it goes on where it stood.
	await x.browser();
	t = await x.tab();
	await t.p.goto(`${x.s.url}?m=${old}`);
	const seen = await t.waitRunning();
	x.eq(seen.how, "resumed", "the old Linux");
	x.eq((await t.must(FILES)).replace("/etc/mine", "no /etc"), want, "the files in the old Linux");
	x.match(await t.p.evaluate("bunix.record.title") as string, /before the upgrade/);
}

export const upgrades: Record<string, Case> = { upgrade: { run: upgrade } };
