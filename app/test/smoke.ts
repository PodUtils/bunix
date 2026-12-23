// SPDX-License-Identifier: 0BSD
// The short way of a user: the first visit, a prompt, a command, and a
// second visit. It prints the times.
import { Chrome, profile, PROMPT, Tab, TestSite } from "./site.ts";

const s = await new TestSite().start(), dir = profile("smoke");
let b = await Chrome.launch(dir);
try {
	let t = await Tab.open(b, s);
	await t.waitView("setup");
	const t0 = Date.now();
	await t.p.evaluate("void bunix.first()");
	let r = await t.waitRunning();
	await t.waitText(PROMPT);
	console.log(`first visit: ${r.how}, ${Math.round(r.readyMs)} ms to the machine, ${Date.now() - t0} ms from the click to the prompt, ${(s.bytes / 1e6).toFixed(1)} MB; ${r.bar.replace(/\s+/g, " ")}`);
	await t.type("echo $((6 * 7)) $(id -un) $(cat /proc/1/comm)");
	await t.waitText(/42 user systemd/);
	console.log("state:", await t.must("systemctl is-system-running --wait; systemctl --failed --no-legend"));
	await t.p.screenshot({ path: `${dir}.png` });
	await b.close();
	b = await Chrome.launch(dir);
	s.forget();
	t = await Tab.open(b, s);
	const t1 = Date.now();
	r = await t.waitRunning();
	await t.waitText(PROMPT);
	console.log(`second visit: ${r.how} (${r.why?.code}), ${Math.round(r.readyMs)} ms to the machine, ${Date.now() - t1} ms to the prompt, ${(s.bytes / 1e6).toFixed(1)} MB`);
	console.log((await t.report()).log.join("\n"));
} catch (e) {
	console.log(e);
	console.log(b.console.slice(-30).join("\n"));
	const t = new Tab(b.ctx.pages().at(-1)!, s);
	console.log(await t.report().catch(String), (await t.text().catch(String)).slice(-2000));
	process.exitCode = 1;
} finally {
	await b.close();
	await s.stop();
}
