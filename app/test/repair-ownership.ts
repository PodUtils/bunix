// SPDX-License-Identifier: 0BSD
// Offline cases on a disposable Debian guest. Run with the browser test settings.
import { main, type Bench } from "./case.ts";
import type { Tab } from "./site.ts";

const controls = "#notice-buttons button";
const state = (name: string) => "dpkg-query -W -f '${db:Status-Abbrev}' " + name;
const start = async (x: Bench) => {
	const t = await x.first();
	await t.waitRunning();
	return t;
};

// The helper exists only inside the test guest.
const builder = `set -eu
dep=
make_pkg() {
  name=$1
  version=1
  if [ "$name" = mc ]; then version=3:9000; fi
  d=$(mktemp -d)
  mkdir -p "$d/DEBIAN"
  printf '%s\\n' "Package: $name" "Version: $version" 'Architecture: all' 'Maintainer: Test <test@example.invalid>' 'Description: local test' >"$d/DEBIAN/control"
  if [ -n "$dep" ] && [ "$name" != local-library ]; then echo "Depends: $dep" >>"$d/DEBIAN/control"; fi
  if [ "$name" = zip ]; then
    mkdir -p "$d/etc"
    echo default >"$d/etc/zip-review.conf"
    echo /etc/zip-review.conf >"$d/DEBIAN/conffiles"
  fi
  dpkg-deb --build "$d" "/tmp/$name.deb" >/dev/null
}`;

async function offer(t: Tab) {
	await t.p.evaluate("bunix.programs.start(bunix.session)");
	return String(await t.p.evaluate("document.querySelector('#notice:not([hidden])')?.innerText ?? ''"));
}

async function keepDependency(x: Bench, why: "manual" | "hold" | "needed", queuedRemoval = false) {
	const t = await start(x);
	await t.must(builder + `
dep=local-library
make_pkg local-library
make_pkg zip
dpkg -i /tmp/local-library.deb /tmp/zip.deb >/dev/null
apt-mark auto local-library >/dev/null`);
	const plan = (await t.must("LC_ALL=C apt-get -s --auto-remove remove zip | awk '$1 == \"Remv\" {print $2}'")).split("\n");
	x.eq(plan.toSorted(), ["local-library", "zip"], "the original apt plan");
	const record = { features: ["zip"], change: { remove: ["zip"], add: [], removing: plan, audit: plan } };
	await t.p.evaluate("bunix.session.set(" + JSON.stringify(record) + ")");
	x.match(await offer(t), /Continue/);
	if (why === "needed") {
		await t.must(builder + "\ndep=local-library; make_pkg other-app; dpkg -i /tmp/other-app.deb; apt-mark manual other-app");
	} else {
		await t.must("apt-mark " + why + " local-library");
		x.eq(await t.must("apt-mark show" + why + " local-library"), "local-library", "current package selection");
	}
	if (queuedRemoval) {
		await t.must("echo 'local-library deinstall' | dpkg --set-selections");
		x.eq(await t.must(state("local-library")), "ri", "the user queued removal after the page recorded its plan");
	}
	await t.p.click(controls + ":text-is('Continue')");
	await t.waitFor("document.querySelector('#setup').dataset.page === 'ready' || !!document.querySelector('#setup .trouble:not([hidden]) button')", 180_000);
	const after = await t.must(state("local-library") + " 2>/dev/null || echo absent");
	x.note(why + " dependency after Continue: " + after);
	if (queuedRemoval) {
		x.eq(after, "ri", "Continue preserves the user's queued removal");
		x.eq(await t.must("apt-mark showmanual local-library"), "local-library", "the dependency stays manual");
		x.eq(await t.p.evaluate("!!bunix.session.record.change"), false, "the page finished its saved removal");
	} else {
		x.eq(after, why === "hold" ? "hi" : "ii", "the selected dependency survives");
	}
	x.eq(await t.must(state("zip")), "rc", "the requested program was removed");
	x.match(String(await t.p.evaluate("document.querySelector('#setup').innerText")), /Program changes finished/);
}

async function twoRemovals(x: Bench, purge: boolean) {
	const t = await start(x);
	await t.must(builder + `
make_pkg mc
make_pkg zip
dpkg -i /tmp/mc.deb /tmp/zip.deb >/dev/null
echo mine >/etc/zip-review.conf
echo 'APT::Get::Purge "${purge}";' >/etc/apt/apt.conf.d/99-review-default
sync`);
	const change = { remove: ["tools", "zip"], add: [], removing: ["mc"], audit: ["mc", "zip"] };
	await t.p.evaluate("bunix.session.set(" + JSON.stringify({ features: ["tools", "zip"], change }) + ")");
	x.match(await offer(t), /Continue/);
	await t.p.click(controls + ":text-is('Continue')");
	await t.waitFor("document.querySelector('#setup').dataset.page === 'ready' || !!document.querySelector('#setup .trouble:not([hidden]) button')", 180_000);
	const settings = await t.must("cat /etc/zip-review.conf 2>/dev/null || echo missing");
	const observed = await t.must("dpkg-query -W -f '${db:Status-Abbrev}' zip 2>/dev/null || echo absent");
	x.note("second program state and settings: " + observed + " / " + settings);
	x.match(String(await t.p.evaluate("document.querySelector('#setup').innerText")), /Program changes finished/, "both operations ended");
	x.eq(settings, "mine", "every removal preserves the edited conffile");
	x.eq(observed, "rc", "the second program was removed");
}

await main({
	"manual-after-plan": { run: (x) => keepDependency(x, "manual") },
	"manual-after-plan-selection": { run: (x) => keepDependency(x, "manual", true) },
	"hold-after-plan": { run: (x) => keepDependency(x, "hold") },
	"needed-after-plan": { run: (x) => keepDependency(x, "needed") },
	"two-removals": { run: (x) => twoRemovals(x, true) },
	"remove-default": { run: (x) => twoRemovals(x, false) },
});
