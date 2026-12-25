// SPDX-License-Identifier: 0BSD
import { Tab } from "../site.ts";

async function stop(tab) {
	await tab.p.evaluate("bunix.session.powerOff()");
	await tab.waitFor("['off', 'gone'].includes(bunix.session?.state)");
	await tab.p.close();
}

export async function bootSpace(x, start, publish, details, clickRetry = false) {
	const a = await x.tab();
	await a.waitView("setup");
	const first = await start(x, a);
	const other = await a.p.evaluate("bunix.record.id");
	const sum = await a.must("head -c 8192 /dev/urandom > ~/review-neighbor && sync && sha256sum ~/review-neighbor", "user");
	await stop(a);

	const b = await Tab.open(x.b, { url: `${x.s.url}?new` });
	await b.waitView("setup");
	const second = await publish(b);
	x.ok(second.id !== other, "separate imported machine");
	const cdp = await x.b.ctx.newCDPSession(b.p), origin = new URL(x.s.url).origin;
	let usage = null;
	await b.p.exposeFunction("reviewBootQuota", async () => {
		if (usage !== null) return;
		({ usage } = await cdp.send("Storage.getUsageAndQuota", { origin }));
		await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: usage + 256 * 1024 });
	});
	await b.p.evaluate(async id => {
		const begin = bunix.begin;
		bunix.begin = function(...args) {
			const session = begin.apply(this, args), start = session.start;
			session.start = async function() {
				await globalThis.reviewBootQuota();
				return start.call(this);
			};
			return session;
		};
		void bunix.open(await bunix.machines.get(id)).catch(e => { globalThis.reviewError = String(e); });
	}, second.id);
	const finished = "globalThis.reviewError || document.body.dataset.view === 'problem' || document.querySelector('.trouble:not([hidden]) button') || document.getElementById('setup').dataset.page === 'ready'";
	await b.waitFor(finished, 90_000).catch(() => {});
	const during = await b.p.evaluate(() => ({
		view: document.body.dataset.view,
		page: document.getElementById("setup").dataset.page,
		session: bunix.session?.state,
		words: document.body.innerText.slice(0, 1600),
		error: globalThis.reviewError,
		log: bunix.log.slice(-12),
	}));
	x.note(`256 KiB above ${usage} bytes at first session start. Page under quota: ${JSON.stringify(during)}`);

	let retryError = null, sumAfterRetry = null;
	if (clickRetry) {
		await cdp.send("Storage.overrideQuotaForOrigin", { origin });
		try {
			await b.p.getByRole("button", { name: "Try again", exact: true }).click({ timeout: 5000 });
			await b.waitFor("document.getElementById('setup').dataset.page === 'ready'", 120_000);
			await b.p.click("#setup button.main");
			await b.waitRunning();
			x.eq(await b.p.evaluate("bunix.record.id"), second.id, "retry kept the imported machine");
			x.eq(await b.must("id -u", "user"), "1000", "ordinary user after retry");
			sumAfterRetry = await b.must("head -c 4096 /dev/urandom > ~/review-retry && sync && sha256sum ~/review-retry", "user");
			await stop(b);
		} catch (e) {
			retryError = String(e);
			x.note(`Retry in the original tab failed: ${retryError}`);
		}
	}

	// A new browser process lifts any remaining quota override.
	x.b.kill("browser");
	await x.b.gone();
	await x.browser();
	const survivor = await Tab.open(x.b, { url: `${x.s.url}?m=${other}` });
	await survivor.waitRunning(180_000);
	x.eq(await survivor.must("sha256sum ~/review-neighbor", "user"), sum, "other guest's flushed file after the quota failure");
	x.eq((await details(survivor)).volumes, first.layers.map(v => v.sha256), "other guest's shared volumes");
	const kept = await survivor.p.evaluate(id => bunix.machines.get(id), second.id);
	await stop(survivor);

	const retry = await Tab.open(x.b, { url: kept ? `${x.s.url}?m=${second.id}` : `${x.s.url}?new` });
	if (!kept) {
		await retry.waitView("setup");
		await start(x, retry);
	} else {
		const end = "document.body.dataset.view === 'problem' || document.querySelector('.trouble:not([hidden]) button') || document.getElementById('setup').dataset.page === 'ready' || globalThis.bunix?.session?.state === 'running' && document.body.dataset.view === 'machine'";
		await retry.waitFor(end, 180_000);
		if (await retry.p.evaluate("document.getElementById('setup').dataset.page === 'ready'")) await retry.p.click("#setup button.main");
		await retry.waitRunning(120_000);
		x.eq(await retry.p.evaluate("bunix.record.id"), second.id, "reopened the partially created machine");
	}
	x.match(await retry.must("cat /etc/os-release", "user"), /^ID="?alpine"?$/m);
	x.eq((await details(retry)).volumes, second.info.layers.map(v => v.sha256), "retried guest uses every original volume");
	x.note(`Existing user file matched. ${kept ? "The interrupted record recovered." : "A fresh import succeeded."}`);
	if (clickRetry) {
		x.eq(retryError, null, "the retry button finished setup in the original tab");
		x.match(sumAfterRetry, /^[0-9a-f]{64}\s/, "the retried guest wrote a user file");
		x.eq(await retry.must("sha256sum ~/review-retry", "user"), sumAfterRetry, "the retried guest kept its 4096-byte file after power-off");
		x.note("Try again finished setup in the original tab. Both machines retained their flushed files.");
	}
	x.ok(usage !== null, "the first session reached the quota boundary");
	x.match(during.log.join("\n"), /disk-full|QuotaExceededError/i, "a storage write actually failed at first start");
	x.ok(during.page !== "ready", "the quota actually interrupted first setup");
	x.match(JSON.stringify(during), /quota|space|full|room/i, "the failed start identifies the space problem");
}
