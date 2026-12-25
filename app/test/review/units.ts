// SPDX-License-Identifier: 0BSD
// When does the daily work of Linux run in a first visit? Its timer counts from the boot, and a golden machine brings its uptime with it.
import { main } from "../case.ts";
import { sleep, Tab } from "../site.ts";
await main({ units: { async run(x) {
	const t = await Tab.open(x.b, x.s, `globalThis.bunixTest = ${JSON.stringify({ session: { background: false, auto: false } })}`);
	await t.waitView("setup"); const t0 = Date.now(); await t.p.evaluate(`void bunix.first("debian")`); await t.waitRunning(300_000); await t.waitText(/[$#%] ?$/, 300_000);
	const click = Date.now() - t0, up = Number((await t.sh("cut -d' ' -f1 /proc/uptime", "root", 60_000)).stdout); await sleep(14_000);
	const s = (await t.sh("systemctl show guest-maintenance.service -p ExecMainStartTimestampMonotonic -p ExecMainExitTimestampMonotonic --value | tr '\\n' ' '; cat /proc/uptime", "root", 60_000)).stdout.trim().split(/\s+/).map(Number);
	const sent = [...x.s.sent].filter(([p]) => p.startsWith("/c/")).reduce((n, [, b]) => n + b, 0) / 1e6;
	console.log(`UNITS ${process.env.VERSION}: prompt ${click} ms after the click, uptime then ${up} s; the daily work began at ${(s[0]! / 1e6).toFixed(1)} s, so ${(s[0]! / 1e6 - up).toFixed(1)} s after the prompt, and took ${((s[1]! - s[0]!) / 1e6).toFixed(1)} s; ${sent.toFixed(1)} MB of /c/ in all`);
} } });
