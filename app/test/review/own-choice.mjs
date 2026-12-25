// SPDX-License-Identifier: 0BSD
import { join } from "node:path";
import { main } from "../case.ts";
import { picture } from "../setup-steps.ts";

const options = { first(_req, res, path) {
	if (path !== "/config.json") return false;
	res.writeHead(200, { "Content-Type": "application/json" }).end('{"relay":"ws://127.0.0.1:1/"}');
	return true;
} };

async function offer(tab, enabled) {
	await tab.p.evaluate(async enabled => {
		const release = structuredClone(bunix.newest);
		// The same capable helper is present with the catalogue on and off.
		release.systems[release.system].agent.limits.import = 600;
		bunix.setup.ways["own-linux"] = enabled;
		await bunix.setup.open(release, [], null);
	}, enabled);
}

async function physical(tab) {
	return tab.p.evaluate(async () => {
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		const keys = async path => {
			try {
				const dir = await root.getDirectoryHandle(path), names = [];
				for await (const k of dir.keys()) names.push(k);
				return names;
			} catch (e) {
				if (e.name === "NotFoundError") return [];
				throw e;
			}
		};
		return { machines: await keys("machines-2"), imports: await keys("imports"), running: !!bunix.session?.machine };
	});
}

await main({
	offer: { options, async run(x) {
		const t = await x.tab();
		await t.waitView("setup");
		x.s.forget();
		await offer(t, false);
		x.eq(await t.p.locator("#setup-bring:visible").count(), 0, "no maker offered");
		const empty = { machines: [], imports: [], running: false };
		x.eq(await physical(t), empty, "no helper without an offer");
		await offer(t, true);
		await t.p.click("#setup-bring");
		await t.p.waitForSelector("#own-choose");
		x.eq(await physical(t), empty, "looking at the choices starts no helper");
		await t.p.click("#setup-back");
		await t.waitView("setup");
		x.eq(await physical(t), empty, "leaving the choice writes no machine");
		x.eq(x.s.sentOf(x.s.main.kernel), 0, "no kernel download for the helper");
	} },
	line: { options, async run(x) {
		const t = await x.tab();
		await t.waitView("setup");
		await offer(t, true);
		await t.p.click("#setup-bring");
		await t.p.setInputFiles("#own-file", join(process.env.OWN, "alpine.tar.gz"));
		await t.waitFor("document.querySelector('[data-step=tools]')?.dataset.s === 'now'", 120_000);
		await t.waitFor("document.querySelector('#setup-no')?.hidden === false", 240_000);
		const words = await t.p.textContent("#setup-no");
		x.match((await t.report()).log.join("\n"), /install.*network|install.*offline/i, "the helper needed packages");
		x.eq(await physical(t), { machines: [], imports: [], running: false }, "refusal cleaned the helper");
		x.note(`Selected local alpine.tar.gz. Failure during helper package installation. Page said "${words}"`);
		await picture(t, "own-tool-download");
		x.ok(/helper/i.test(words) && /download/i.test(words) && !/image's server/i.test(words), "the explanation identifies the failed helper download");
	} },
});
