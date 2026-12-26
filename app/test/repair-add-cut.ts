// SPDX-License-Identifier: 0BSD
// The local apt source and package run only in the disposable Debian guest.
import { main, type Bench } from "./case.ts";
import { open } from "./setup-steps.ts";

const localPackage = `set -eu
repo=/var/local/review-repo
src=/tmp/review-mc
mkdir -p "$repo" "$src/DEBIAN" "$src/usr/bin"
printf '%s\\n' 'Package: mc' 'Version: 3:9000' 'Architecture: all' 'Maintainer: Test <test@example.invalid>' 'Description: local setup fixture' >"$src/DEBIAN/control"
printf '%s\\n' '#!/bin/sh' 'test "$1" = --version && echo "test mc"' >"$src/usr/bin/mc"
cat >"$src/DEBIAN/postinst" <<'HOOK'
#!/bin/sh
set -eu
if [ ! -f /home/user/started-install ]; then
  echo started >/home/user/started-install
  sync
  sleep 90
fi
echo complete >/home/user/completed-install
HOOK
chmod 755 "$src/usr/bin/mc" "$src/DEBIAN/postinst"
cd "$repo"
dpkg-deb --build "$src" mc.deb >/dev/null
dpkg-deb -f mc.deb > Packages
printf 'Filename: ./mc.deb\\nSize: %s\\nSHA256: %s\\n\\n' "$(stat -c %s mc.deb)" "$(sha256sum mc.deb | cut -d' ' -f1)" >> Packages
echo "deb [trusted=yes] file:$repo ./" > /etc/apt/review.list
printf '%s\\n' 'Dir::Etc::sourcelist "review.list";' 'Dir::Etc::sourceparts "-";' >/etc/apt/apt.conf.d/99-review-source
apt-get update >/tmp/review-update.log 2>&1
apt-get -s install mc >/dev/null
apt-cache policy mc | grep -F 'Candidate: 3:9000'
echo mine >/home/user/keep
sync`;

async function addCut(x: Bench) {
	let tab = await x.first();
	await tab.waitRunning();
	await tab.must(localPackage);
	await tab.p.evaluate("void bunix.programs.run({add:['tools'],remove:[]})");
	await tab.must("for n in $(seq 1 75); do test ! -f /home/user/started-install || { pgrep -fx 'sleep 90'; exit; }; sleep 1; done; exit 1", "root", 100_000).catch(async (error: Error) => {
		x.note(String(await tab.p.evaluate("document.querySelector('#setup-say pre')?.textContent")));
		throw error;
	});
	x.eq(await tab.p.evaluate("bunix.session.record.change.add"), ["tools"], "saved addition before the cut");
	x.eq(await tab.p.evaluate("bunix.session.machine.sync()"), true, "guest files reached disk");
	x.b.kill("browser");
	await x.b.gone();
	await x.browser();
	tab = await open(x, "kill");
	await tab.mayStartAnew("cut while installing a package");
	await tab.waitRunning();
	await tab.p.click("#notice-buttons button:text-is('Continue')");
	await tab.waitFor("document.querySelector('#setup').dataset.page === 'ready' || !!document.querySelector('#setup .trouble:not([hidden]) button')", 180_000);
	const result = await tab.p.evaluate("document.querySelector('#setup').innerText");
	x.match(String(result), /Program changes finished/, "the page confirmed the addition");
	x.eq(await tab.must("dpkg-query -W -f '${db:Status-Abbrev}\\n' mc; cat /home/user/completed-install /home/user/keep; apt-get check >/dev/null && echo apt-ok"), "ii \ncomplete\nmine\napt-ok", "installed, configured and saved");
	x.eq(await tab.p.evaluate("[bunix.record.features.includes('tools'), bunix.record.change ?? null]"), [true, null], "the page record");
}

async function foreignPending(x: Bench) {
	const t = await x.first();
	await t.waitRunning();
	await t.must(localPackage + `
touch /home/user/started-install
d=$(mktemp -d)
mkdir -p "$d/DEBIAN"
printf '%s\\n' 'Package: other-install' 'Version: 1' 'Architecture: all' 'Maintainer: Test <test@example.invalid>' 'Description: foreign install' >"$d/DEBIAN/control"
printf '%s\\n' '#!/bin/sh' 'echo configured >/etc/other-install.conf' >"$d/DEBIAN/postinst"
chmod 755 "$d/DEBIAN/postinst"
dpkg-deb --build "$d" /tmp/other.deb >/dev/null
dpkg --unpack /tmp/other.deb >/dev/null
echo edited >/etc/other-install.conf`);
	await t.p.evaluate("bunix.session.set({change:{add:['tools'],remove:[]}})");
	await t.p.evaluate("bunix.programs.start(bunix.session)");
	await t.p.click("#notice-buttons button:text-is('Continue')");
	await t.waitFor("document.querySelector('#setup').dataset.page === 'ready' || !!document.querySelector('#setup .trouble:not([hidden]) button')", 180_000);
	x.eq(await t.must("cat /etc/other-install.conf; dpkg-query -W -f '${db:Status-Abbrev}' other-install"), "edited\niU", "a saved addition leaves the unrelated installer alone");
}

await main({ "add-cut": { run: addCut }, "foreign-pending": { run: foreignPending } });
