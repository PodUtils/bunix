// SPDX-License-Identifier: 0BSD
import { removeFromHome } from "./own-remove.mjs";

export async function active(x, publish, details) {
	const a = await x.tab(), b = await x.tab();
	await Promise.all([a.waitView("setup"), b.waitView("setup")]);
	const first = await publish(a), disposable = await publish(b);
	const pending = publish(b, "hold-staged").then(value => ({ value }), e => ({ error: String(e) }));
	await Promise.race([
		b.waitFor("typeof globalThis.reviewContinue === 'function'"),
		pending.then(r => { throw new Error(`import ended before staging: ${JSON.stringify(r)}`); }),
	]);
	try {
		await removeFromHome(a, disposable.id);
		await a.p.evaluate("bunix.clean()");
		x.eq(await a.p.evaluate(id => bunix.machines.get(id), disposable.id), null, "the selected machine was removed");
		await a.p.evaluate(async id => {
			void bunix.open(await bunix.machines.get(id)).catch(e => { globalThis.reviewError = String(e); });
		}, first.id);
		await a.waitFor("globalThis.reviewError || document.body.dataset.view === 'problem' || document.getElementById('setup').dataset.page === 'ready'", 180_000);
		x.eq(await a.p.evaluate("globalThis.reviewError ?? document.getElementById('setup').dataset.page"), "ready", "existing machine starts while another tab imports");
		await a.p.click("#setup button.main");
		await a.waitRunning();
		x.eq(await a.must("id -u", "user"), "1000", "ordinary guest user");
	} finally {
		await b.p.evaluate("globalThis.reviewContinue()");
	}
	const [result, sum] = await Promise.all([
		pending,
		a.must("head -c 16384 /dev/urandom > ~/review-active && sync && sha256sum ~/review-active", "user"),
	]);
	x.match(sum, /^[0-9a-f]{64}\s/, "the ordinary user wrote the file");
	const ids = first.info.layers.map(v => v.sha256);
	x.eq((await details(a)).volumes, ids, "running machine retains its original volumes");
	if (result.value) {
		x.ok(result.value.id !== first.id, "separate imported record");
		await removeFromHome(b, result.value.id);
	}
	await b.p.evaluate("bunix.clean()");
	await a.p.evaluate("bunix.session.powerOff()");
	await a.waitFor("['off', 'gone'].includes(bunix.session?.state)");
	await a.p.goto(`${x.s.url}?m=${first.id}`);
	const seen = await a.waitRunning(180_000, "the user turned off the machine");
	x.eq(seen.how, "booted", "the remaining machine started from disk");
	x.eq(await a.must("sha256sum ~/review-active", "user"), sum, "user bytes after collection and cold boot");
	x.eq((await details(a)).volumes, ids, "all ordered volumes after collection and cold boot");
	x.note(`The guest kept 16384 bytes across the import, collection and cold boot. Concurrent import: ${result.error ?? "committed"}.`);
	x.ok(result.value, "the other tab can import shared volumes while the guest runs");
}
