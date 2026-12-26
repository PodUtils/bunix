// SPDX-License-Identifier: 0BSD
// Fill the origin during a first setup without fetching packages.
import { PLAIN } from "../src/setup/recipe.ts";
import { main, type Bench } from "./case.ts";
import { open, page } from "./setup-steps.ts";
import { sleep } from "./site.ts";

async function quota(x: Bench, early: boolean) {
	const t = await open(x);
	const recipe = { format: 1, system: "debian", features: [], settings: PLAIN, commands: [
		"echo run >> ~/runs; echo begin-write; sleep 8; dd if=/dev/urandom of=~/payload bs=1M count=160 conv=fsync status=none && sha256sum ~/payload > ~/check",
	] };
	const cdp = await x.b.ctx.newCDPSession(t.p);
	const origin = new URL(x.s.url).origin;
	await t.p.evaluate("void bunix.setup.install(bunix.newest, " + JSON.stringify(recipe) + ")");
	await t.waitFor("document.getElementById('setup-say')?.textContent.includes('begin-write')", 240_000);
	const used = Number(await t.p.evaluate("navigator.storage.estimate().then(x => x.usage)"));
	const box = "document.querySelector('#setup .trouble:not([hidden])')";
	let hidden = false;
	await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: used + 8 * 1024 ** 2 });
	try {
		await t.waitFor(box + "?.innerText.includes('any more room')", 240_000);
		const asked = await t.p.evaluate(box + ".innerText");
		x.note(String(asked));
		if (early) {
			await t.p.click("#setup .trouble button:text-is('Try again')");
			// The user tried before freeing enough space. They still need a question.
			await sleep(5000);
			hidden = !await t.p.evaluate(box + "?.innerText.includes('Try again')");
			x.note("retry visible while the origin was still full: " + !hidden);
		}
	} finally {
		await cdp.send("Storage.overrideQuotaForOrigin", { origin });
	}
	await t.p.evaluate(box + "?.querySelector('button')?.click()");
	await t.waitFor("document.getElementById('setup').dataset.page === 'ready'", 360_000);
	x.eq(await page(t), "ready", "setup after freeing space");
	await t.p.click("#setup button.main");
	await t.waitRunning();
	x.eq(await t.must("cd /home/user && sha256sum -c check && wc -l < runs"), "/home/user/payload: OK\n1", "file contents and count of runs");
	x.eq(hidden, false, "Try again stays available while the disk is stalled");
}

await main({ quota: { run: (x) => quota(x, true) }, freed: { run: (x) => quota(x, false) } });
