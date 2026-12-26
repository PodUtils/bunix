// SPDX-License-Identifier: 0BSD
// Run with the browser test settings. For roundtrip set OLD_SITE to the old page.
import { existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { readSite, Switch } from "./builds.ts";
import { main, type Bench } from "./case.ts";
import { leave, open, press, until } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

const prompt = (label: string) => '#notice-buttons button:text-is(' + JSON.stringify(label) + ')';
const check = "set -e; cat /home/user/keep; dpkg --audit; apt-get check >/dev/null; echo apt-ok";

// This small package comes from the test. No download is needed.
const fixture = `set -eu
d=$(mktemp -d)
mkdir -p "$d/DEBIAN" "$d/etc"
printf '%s\\n' 'Package: review-local' 'Version: 1' 'Architecture: all' 'Maintainer: Test <test@example.invalid>' 'Description: repair test' >"$d/DEBIAN/control"
echo /etc/review-local.conf >"$d/DEBIAN/conffiles"
echo default >"$d/etc/review-local.conf"
cat >"$d/DEBIAN/postrm" <<'HOOK'
#!/bin/sh
set -eu
n=$(cat /home/user/hook-count 2>/dev/null || echo 0)
echo $((n+1)) >/home/user/hook-count
sync
if [ -f /home/user/pause-hook ] && [ "$n" -lt 2 ]; then sleep 45; fi
if [ -f /home/user/refuse-hook ]; then echo "cannot finish the test removal" >&2; exit 1; fi
if [ -f /home/user/fill-each-hook ]; then
  target=$(mktemp /home/user/fill.XXXXXX)
  dd if=/dev/urandom of="$target" bs=1M count=192 conv=fsync status=none
elif [ -f /home/user/fill-hook ] && [ ! -f /home/user/filled ]; then
  dd if=/dev/urandom of=/home/user/fill bs=1M count=96 conv=fsync status=none
  touch /home/user/filled
fi
HOOK
chmod 755 "$d/DEBIAN/postrm"
dpkg-deb --build "$d" /tmp/review-local.deb >/dev/null
dpkg -i /tmp/review-local.deb >/dev/null
echo edited >/etc/review-local.conf
echo mine >/home/user/keep
sync`;

const marked = "printf 'zip deinstall\\n' | dpkg --set-selections; sync";

async function ask(t: Tab): Promise<void> {
	await until(t, "the removal question", "!document.getElementById('notice').hidden && document.getElementById('notice-text').innerText.includes('zip')", 120_000);
	await t.p.click(prompt("Finish removing"));
}

async function start(x: Bench, catalogued = true): Promise<Tab> {
	const t = await x.first();
	await t.waitRunning();
	await t.must(catalogued ? fixture.replaceAll("review-local", "zip") : fixture);
	if (catalogued) {
		// Model the old record after a cut. The first setup chose Zip.
		await t.p.evaluate("bunix.session.set({ recipe: { ...bunix.session.record.recipe, features: ['zip'] } })");
	}
	return t;
}

async function restart(x: Bench, t: Tab): Promise<Tab> {
	await leave(x, t);
	await x.browser();
	const next = await open(x);
	await next.waitRunning();
	return next;
}

async function checked(x: Bench, t: Tab): Promise<void> {
	x.eq(await t.must(check), "mine\napt-ok", "the user file and apt");
	x.eq(await t.must("cat /etc/zip.conf; dpkg-query -W -f '\${db:Status-Abbrev}' zip"), "edited\nrc", "remove preserves edited settings");
	x.eq(await t.p.evaluate("bunix.record.change ?? null"), null, "the page record");
}

async function cuts(x: Bench) {
	let t = await start(x);
	await t.must("touch /home/user/pause-hook; " + marked);
	t = await restart(x, t);
	for (let i = 1; i <= 2; i++) {
		await ask(t);
		const ran = await t.must(`for n in $(seq 1 50); do [ "$(cat /home/user/hook-count 2>/dev/null)" = ${i} ] && { pgrep -fx 'sleep 45'; exit; }; sleep 1; done; exit 1`);
		x.ok(!!ran, "the package script is still waiting");
		x.eq(await t.p.evaluate("bunix.session.machine.sync()"), true, "the guest wrote its counter");
		x.note("killed during package script " + i);
		x.b.kill("browser");
		await x.b.gone();
		await x.browser();
		t = await open(x, "kill");
		await t.mayStartAnew("cut during the package script");
	}
	await ask(t);
	await until(t, "the answer", "bunix.log.some(l => l.includes('repaired what a cut'))", 120_000);
	await checked(x, t);
}

async function full(x: Bench, cuts = 0) {
	let t = await start(x);
	await t.must("touch /home/user/" + (cuts ? "fill-each-hook" : "fill-hook") + "; " + marked);
	t = await restart(x, t);
	await t.waitFor("bunix.session.machine.stats.offline", 240_000);
	const origin = new URL(x.s.url).origin;
	for (let i = 0; i <= cuts; i++) {
		const used = Number(await t.p.evaluate("navigator.storage.estimate().then(x => x.usage)"));
		const cdp = await x.b.ctx.newCDPSession(t.p);
		await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: used + 8 * 1024 ** 2 });
		await ask(t);
		await t.waitFor("document.getElementById('notice').dataset.id === 'space' && document.getElementById('notice-buttons').innerText.includes('Try again')", 240_000);
		x.note("the disk reported no space during the removal");
		if (i === cuts) {
			await t.p.click(prompt("Try again"));
			await sleep(1000);
			x.eq(await t.p.evaluate("!!document.querySelector('#notice:not([hidden])[data-id=space]')"), true, "the stalled disk still has a retry button");
			await cdp.send("Storage.overrideQuotaForOrigin", { origin });
			await t.p.click(prompt("Try again"));
		} else {
			x.b.kill("browser");
			await x.b.gone();
			await x.browser();
			t = await open(x, "kill");
			await t.mayStartAnew("killed while the origin was full");
			x.note("reopened after full-drive cut " + (i + 1));
		}
	}
	await t.waitFor("bunix.log.some(l => l.includes('repaired what a cut'))", 240_000);
	await checked(x, t);
}

async function refused(x: Bench) {
	let t = await start(x);
	await t.must("touch /home/user/refuse-hook; " + marked);
	t = await restart(x, t);
	await ask(t);
	await t.waitFor("bunix.log.some(l => l.includes('the repair of the packages ended with'))");
	x.note("dpkg refused removal");
	x.eq(await t.must("test -e /etc/zip.conf && echo present"), "present", "the edited file survived");
	const words = await t.p.evaluate("document.querySelector('#notice:not([hidden])')?.innerText ?? ''");
	x.note("notice after refusal: " + JSON.stringify(words));
	x.match(String(words), /couldn.t|failed|unfinished|try again/i, "the refusal is visible to the user");
}

// Serve both releases' content at the same origin. Leave service workers enabled.
function site(x: Bench, label: string, dir: string, other: string): string {
	const dest = x.dir + "-" + label;
	mkdirSync(join(dest, "c"), { recursive: true });
	for (const f of readdirSync(dir)) if (f !== "c") symlinkSync(join(dir, f), join(dest, f));
	for (const from of [dir, other]) for (const f of readdirSync(join(from, "c"))) {
		if (!existsSync(join(dest, "c", f))) symlinkSync(join(from, "c", f), join(dest, "c", f));
	}
	return dest;
}

async function visit(x: Bench, t: Tab, show: Switch, dir: string): Promise<Tab> {
	await leave(x, t);
	await show.to(dir);
	const build = readSite(dir).site.build;
	for (let i = 0; i < 4; i++) {
		await x.browser();
		t = await open(x);
		await t.waitRunning();
		if (await t.p.evaluate("bunix.site.build") === build) return t;
		const until = Date.now() + 90_000;
		while (!await t.p.evaluate("navigator.serviceWorker.getRegistration().then(r => !!r?.waiting)")) {
			if (Date.now() >= until) throw new Error("the service worker did not stage build " + build);
			await sleep(200);
		}
		await leave(x, t);
	}
	throw new Error("the next build did not open");
}

async function roundtrip(x: Bench) {
	const old = process.env.OLD_SITE!, now = process.env.OUT!;
	const before = site(x, "before", old, now), after = site(x, "after", now, old);
	const show = new Switch(x, before);
	try {
		await show.to(before);
		let t = await start(x);
		x.eq(await t.p.evaluate("bunix.site.build"), readSite(old).site.build, "the old build");
		t = await visit(x, t, show, after);
		// Wait for the startup check to finish even if it has no notice.
		await t.p.evaluate("bunix.programs.start(bunix.session)");
		x.eq(await t.p.evaluate("document.querySelector('#notice:not([hidden])[data-id=programs]')?.innerText ?? ''"), "", "a clean machine");
		x.eq(await t.must(check), "mine\napt-ok", "before the change");
		await t.must(marked);
		t = await restart(x, t);
		await ask(t);
		await t.waitFor("bunix.log.some(l => l.includes('repaired what a cut'))", 120_000);
		await checked(x, t);
		t = await visit(x, t, show, before);
		await checked(x, t);
		x.note("clean old Linux opened, the approved removal kept the edited file, and the old page reopened it");
	} finally {
		show.end();
	}
}

// Run on the main host. Both pages open the same clean disk from OLD_SITE.
async function clean(x: Bench) {
	const old = process.env.OLD_SITE!, now = process.env.OUT!;
	const before = site(x, "before", old, now), after = site(x, "after", now, old);
	const show = new Switch(x, before);
	try {
		await show.to(before);
		let t = await x.first();
		await t.waitRunning();
		await t.must("printf mine >/home/user/keep; sync");
		for (const dir of [before, after, before, after]) {
			t = await visit(x, t, show, dir);
			const samples: number[] = [];
			for (let n = 0; n < 3; n++) {
				await t.parked();
				await leave(x, t);
				await x.browser();
				const start = performance.now();
				t = await open(x);
				await t.waitRunning();
				x.eq(await t.must("cat /home/user/keep"), "mine", "first guest answer");
				samples.push(Math.round(performance.now() - start));
				x.eq(await t.p.evaluate("bunix.site.build"), readSite(dir).site.build, "the page under test");
				await t.parked();
				x.eq(await t.p.evaluate("document.querySelector('#notice:not([hidden])[data-id=programs]')?.innerText ?? ''"), "", "no program question");
			}
			x.note(readSite(dir).site.build + " origin to first guest answer, ms: " + samples.join(" "));
		}
	} finally {
		show.end();
	}
}

async function mixed(x: Bench) {
	const t = await open(x);
	await press(x, t, ["welcome"]);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.must("echo mine >/home/user/keep; sync");
	await t.p.click("#m-more");
	await t.p.click("[data-do=programs]");
	await t.p.click("#features-all");
	await t.p.click("#feature-browser");
	await t.p.click("#feature-simple-look");
	await t.p.click("#setup button.main");
	await t.waitFor("bunix.record?.change?.remove.includes('browser') || bunix.session?.record.change?.remove.includes('browser')");
	const b = await x.tab();
	await b.p.click("text=Move to this tab");
	await b.waitRunning();
	// A fast run can finish before the handover.
	if (await b.p.evaluate("!!bunix.record.change")) {
		await b.p.click(prompt("Continue"));
		await until(b, "the change", "document.getElementById('setup').dataset.page === 'ready'", 240_000);
	}
	x.eq(await b.must(check), "mine\napt-ok", "the user file and apt");
	x.eq(await b.must("test -s /etc/systemd/user/web-desktop-wm.service.d/simple.conf && ! command -v firefox-esr && echo good"), "good", "both choices");
	x.eq(await b.p.evaluate("bunix.record.features.toSorted()"), ["desktop", "simple-look"], "both choices saved");
}

async function terminal(x: Bench) {
	let t = await start(x, false);
	await t.must("touch /home/user/pause-hook; sync");
	const removing = t.sh("apt-get -y --no-download remove review-local").catch(() => null);
	x.eq(await t.must("for n in $(seq 1 60); do if [ -s /home/user/hook-count ]; then cat /home/user/hook-count; exit; fi; sleep 1; done; exit 1"), "1", "apt reached the package script");
	x.eq(await t.p.evaluate("bunix.session.machine.sync()"), true, "the change reached the disk");
	x.b.kill("browser");
	await x.b.gone();
	await removing;
	await x.browser();
	t = await open(x, "kill");
	await t.mayStartAnew("the terminal removal was cut");
	await t.must("rm -f /home/user/pause-hook");
	await t.p.evaluate("bunix.programs.start(bunix.session)");
	const offered = await t.p.evaluate("document.querySelector('#notice:not([hidden])[data-id=programs]')?.innerText ?? ''");
	x.eq(offered, "", "a terminal removal does not belong to a page change");
	x.eq(await t.must("cat /etc/review-local.conf"), "edited", "apt remove keeps the user's settings");
}

async function extra(x: Bench) {
	let t = await start(x, false);
	await t.must(fixture.replaceAll("review-local", "zip"));
	await t.must("apt-mark auto review-local; sync");
	await t.p.evaluate(`bunix.session.set({
		features: [...bunix.session.record.features ?? [], "zip"],
		change: { add: [], remove: ["zip"], removing: ["zip"], audit: ["zip"] }
	})`);
	t = await restart(x, t);
	await t.p.click(prompt("Continue"));
	const asked = "!!document.querySelector('#setup .trouble:not([hidden]) button')";
	await t.waitFor(asked + " || document.getElementById('setup').dataset.page === 'ready'", 180_000);
	x.eq(await t.p.evaluate(asked), true, "the expanded apt removal needs an answer");
	const status = "dpkg-query -W -f '${binary:Package} ${db:Status-Abbrev}\\n' review-local zip";
	x.eq((await t.must(status)).trim(), "review-local ii \nzip ii", "the hook refused the whole removal");
	await t.must("apt-mark manual review-local; sync");
	await t.p.click("#setup .trouble button:text-is('Try again')");
	await t.waitFor("document.getElementById('setup').dataset.page === 'ready'", 180_000);
	x.match(await t.p.evaluate("document.getElementById('setup').innerText") as string, /Program changes finished/);
	x.eq((await t.must(status)).trim(), "review-local ii \nzip rc", "only the recorded name went");
	x.eq(await t.must("cat /etc/zip.conf /etc/review-local.conf"), "edited\nedited", "both settings survived");
}

async function unrelated(x: Bench) {
	let t = await start(x, false);
	await t.must("printf 'review-local deinstall\\n' | dpkg --set-selections; sync");
	// The saved add is the only request the page owns.
	await t.p.evaluate("bunix.session.set({ change: { add: ['zip'], remove: [] } })");
	t = await restart(x, t);
	await t.waitFor("document.querySelector('#notice:not([hidden])')?.innerText.includes('Continue')");
	const result = await t.sh("cat /etc/review-local.conf; dpkg-query -W -f '\${db:Status-Abbrev}' review-local");
	x.note("before Continue: " + JSON.stringify(result.stdout.trim()) + ", exit " + result.exitCode);
	x.eq(result.stdout.trim(), "edited\nri", "the pending addition preserves the terminal removal and its settings");
}

await main({ extra: { run: extra }, fullcuts: { run: (x) => full(x, 2) }, refused: { run: refused }, clean: { run: clean }, terminal: { run: terminal }, unrelated: { run: unrelated }, cuts: { run: cuts }, full: { run: full }, roundtrip: { run: roundtrip }, mixed: { run: mixed } });
