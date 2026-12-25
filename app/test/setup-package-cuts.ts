// SPDX-License-Identifier: 0BSD
// The guest builds a test package with an installed dependency.
// Cut its download or fill its destination while dpkg unpacks it.
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { App } from "../src/main.ts";
import type { Feature } from "../src/release.ts";
import { main, type Bench } from "./case.ts";
import { programs } from "./later-steps.ts";
import { until } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

const DEST = "/usr/share/bunix-space-test";
const build = `set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/tree/DEBIAN" "$d/tree${DEST}" ${DEST}
cat >"$d/tree/DEBIAN/control" <<'END'
Package: bunix-space-test
Version: 1
Architecture: all
Maintainer: bunix <test@example.invalid>
Description: Files for a setup space test
Installed-Size: 256
Depends: dash
END
dd if=/dev/zero of="$d/tree${DEST}/payload" bs=1024 count=256 status=none
dpkg-deb -Zgzip --build "$d/tree" "$d/package.deb" >/dev/null
echo keep >/home/user/setup-space-test
printf '%s\\n' 'Dir::Etc::sourcelist "/dev/null";' 'Dir::Etc::sourceparts "-";' >/etc/apt/apt.conf.d/99-space-test
base64 -w0 "$d/package.deb"`;

async function pictures(tab: Tab, dir: string): Promise<void> {
	const page = tab.p as typeof tab.p & { emulateMedia(o: object): Promise<void> };
	for (const [screen, width, height] of [["laptop", 1000, 700], ["phone", 390, 844]] as const) {
		await page.setViewportSize({ width, height });
		for (const colorScheme of ["light", "dark"]) {
			await page.emulateMedia({ colorScheme });
			await page.screenshot({ path: join(dir, `package-full-${screen}-${colorScheme}.png`) });
		}
	}
}

async function interrupted(x: Bench, fault: "full" | "line"): Promise<void> {
	const tab = await x.first();
	await tab.waitRunning();
	const bytes = Buffer.from(await tab.must(build), "base64");
	if (fault === "full") await tab.must(`mount -t tmpfs -o size=512k tmpfs ${DEST} && dd if=/dev/zero of=${DEST}/reserve bs=1024 count=384 status=none`);
	const part = createHash("sha256").update(bytes).digest("hex"), file = "space-test.deb";
	const feature: Feature = { group: "desktop", needs: [], packages: ["bunix-space-test"], layer: null,
		packs: [], bytes: bytes.length, space: 256 * 1024, seconds: 1, own: { part, brings: ["dash"], version: "1+a", size: bytes.length, space: 256 * 1024 } };
	let sever: (() => void) | undefined, block = fault === "line", requests = 0;
	x.s.options.first = (_, res, path) => {
		if (path !== `/c/${part}/${file}`) return false;
		res.writeHead(200, { "content-type": "application/octet-stream", "content-length": bytes.length });
		requests++;
		if (block) {
			res.write(bytes.subarray(0, Math.floor(bytes.length / 2)), () => { sever = () => res.destroy(); });
		} else res.end(bytes);
		return true;
	};
	await tab.p.evaluate(({ feature, part, file }) => {
		const app = (globalThis as unknown as { bunix: App }).bunix, session = app.session!;
		session.system.features = { desktop: feature };
		session.release.parts[part] = { role: "package", need: "demand", bytes: feature.bytes, files: [file] };
		app.newest = session.release;
	}, { feature, part, file });
	await programs(tab);
	await tab.p.click("#feature-desktop");
	await tab.p.click("#setup button.main");
	if (fault === "line") {
		const deadline = Date.now() + 30_000;
		while (!sever && Date.now() < deadline) await sleep(50);
		if (!sever) throw new Error("The package download did not start");
		await tab.p.context().setOffline(true);
		sever();
		await until(tab, "the offline message", "document.querySelector('.trouble')?.innerText.includes(\"You're offline\")", 60_000);
		x.eq(await tab.must("test ! -e /var/lib/bunix/desktop-install/package.deb && cat /home/user/setup-space-test"), "keep", "a partial download cannot enter dpkg");
		x.eq(await tab.p.evaluate("bunix.session.record.change.add"), ["desktop"], "the install stays pending");
		block = false;
		await tab.p.context().setOffline(false);
	} else {
		await until(tab, "a decision after the unpack fails", "!!document.querySelector('.trouble:not([hidden]) button')", 120_000);
		x.match(await tab.p.textContent("#setup-say"), /No space left on device/i);
		if (process.env.PICTURES) await pictures(tab, process.env.PICTURES);
		x.match(await tab.p.textContent(".trouble"), /Free up space inside Linux/i);
		x.eq(await tab.p.evaluate("document.querySelectorAll('.trouble button').length"), 1, "only retry is offered");
		x.eq(await tab.p.evaluate("bunix.session.record.features?.includes('desktop') ?? false"), false, "the failed install did not add the desktop");
		x.eq(await tab.must("cat /home/user/setup-space-test"), "keep", "the user's file during the stop");
		x.eq(await tab.p.evaluate("bunix.session.record.change.add"), ["desktop"], "the full-drive change stays pending");
		x.eq(await tab.p.evaluate("bunix.log.filter(line => line.includes('setup: install desktop:')).length"), 1, "one attempt before the space warning");
		await tab.must(`rm ${DEST}/reserve`);
		await tab.p.click(".trouble button:text-is('Try again')");
	}
	await until(tab, "the complete installation", "document.getElementById('setup').dataset.page === 'ready'", 120_000);
	if (fault === "line") x.ok(requests >= 2, "the browser requested the package again");
	x.eq(await tab.must(`dpkg-query -W -f='\${Status}' bunix-space-test && echo && wc -c <${DEST}/payload && cat /home/user/setup-space-test`),
		"install ok installed\n262144\nkeep", "dpkg, the whole payload and the user's file after retry");
	x.eq(await tab.p.evaluate("[bunix.record.features.includes('desktop'), !!bunix.record.change]"), [true, false], "the completed change");
}

await main({ full: { run: (x) => interrupted(x, "full") }, line: { run: (x) => interrupted(x, "line") } });
