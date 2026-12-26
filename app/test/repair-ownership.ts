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
  if [ "$name" = zip ] && [ -n "$dep" ]; then echo "Depends: $dep" >>"$d/DEBIAN/control"; fi
  if [ "$name" = zip ]; then
    mkdir -p "$d/etc"
    echo default >"$d/etc/zip-review.conf"
    echo /etc/zip-review.conf >"$d/DEBIAN/conffiles"
  fi
  if [ "$name" = local-pending ]; then
    printf '%s\\n' '#!/bin/sh' '[ ! -f /tmp/defer-configure ] || exit 1' 'echo configured >/etc/local-review-settings' >"$d/DEBIAN/postinst"
    chmod 755 "$d/DEBIAN/postinst"
  fi
  dpkg-deb --build "$d" "/tmp/$name.deb" >/dev/null
}`;

async function offer(t: Tab) {
	await t.p.evaluate("bunix.programs.start(bunix.session)");
	return String(await t.p.evaluate("document.querySelector('#notice:not([hidden])')?.innerText ?? ''"));
}

async function configure(x: Bench, legacy: boolean) {
	const t = await start(x);
	await t.must(builder + `
make_pkg zip
make_pkg local-pending
dpkg -i /tmp/zip.deb >/dev/null
dpkg --unpack /tmp/local-pending.deb >/dev/null
${legacy ? "touch /tmp/defer-configure; if dpkg --configure local-pending; then exit 1; fi; rm /tmp/defer-configure" : ""}
echo mine >/etc/local-review-settings
printf 'zip deinstall\\n' | dpkg --set-selections
dpkg-query -s zip >/var/lib/dpkg/updates/review-row
mv /var/lib/dpkg/updates/review-row /var/lib/dpkg/updates/0000
sync`);
	await t.p.evaluate(legacy
		? "bunix.session.set({recipe: {...bunix.session.record.recipe, features:['zip']}, features:[], change:undefined})"
		: "bunix.session.set({features:['zip'], change:{add:[],remove:['zip'],removing:['zip'],audit:['zip']}})");
	const words = await offer(t);
	x.note(words);
	x.match(words, legacy ? /Finish removing/ : /Continue/);
	const before = legacy ? "iF" : "iU";
	x.eq(await t.must(state("local-pending")), before, "before the click");
	await t.p.click(controls + (legacy ? ":text-is('Finish removing')" : ":text-is('Continue')"));
	await t.waitFor(legacy ? "bunix.log.some(l => l.includes('repaired what a cut') || l.includes('repair of the packages ended'))"
		: "document.querySelector('#setup').dataset.page === 'ready' || !!document.querySelector('#setup .trouble:not([hidden]) button')", 180_000);
	const after = [await t.must(state("local-pending")), await t.must("cat /etc/local-review-settings")];
	x.note("unrelated package and settings after the click: " + after.join(" / "));
	x.eq(after, [before, "mine"], "the user owns this unfinished installation");
}

async function manual(x: Bench) {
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
	await t.must("apt-mark manual local-library");
	x.eq(await t.must("apt-mark showmanual local-library"), "local-library", "the user now wants this package");
	await t.p.click(controls + ":text-is('Continue')");
	await t.waitFor("document.querySelector('#setup').dataset.page === 'ready' || !!document.querySelector('#setup .trouble:not([hidden]) button')", 180_000);
	const after = await t.must(state("local-library") + " 2>/dev/null || echo absent");
	x.note("manually retained dependency after Continue: " + after);
	x.eq(after, "ii", "a later manual selection survives");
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
	"journal-legacy": { run: (x) => configure(x, true) },
	"journal-continue": { run: (x) => configure(x, false) },
	"manual-after-plan": { run: manual },
	"two-removals": { run: (x) => twoRemovals(x, true) },
	"remove-default": { run: (x) => twoRemovals(x, false) },
});
