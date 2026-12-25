// SPDX-License-Identifier: 0BSD
import { sleep } from "../site.ts";

// Keep the home page alive until its confirmed deletion reaches the drive.
export async function removeFromHome(tab, id) {
	const page = await tab.p.context().newPage();
	try {
		await page.goto(new URL("?home", tab.s.url).href);
		await page.locator("#home-title:visible").waitFor();
		const heading = await page.evaluate(async id => {
			const { ready, cut } = await bunix.machines.both();
			const records = [...ready, ...cut];
			if (!records.some(r => r.id === id)) throw new Error("the selected machine is missing");
			const named = records.filter(r => document.getElementById(`home-${r.id}-name`));
			if (records.length !== named.length + 1) throw new Error("the home page changed during the test");
			return named.some(r => r.id === id) ? `#home-${id}-name` : "#home-first-name";
		}, id);
		const card = page.locator(".machine-first, #home li").filter({ has: page.locator(heading) });
		await card.getByRole("button", { name: /^(Remove|Delete|Erase)/i }).click();
		await page.locator("#ask-yes").click();
		for (const end = Date.now() + 30_000; ; await sleep(50)) {
			const exists = await tab.p.evaluate(async id => {
				const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
				const top = await root.getDirectoryHandle("machines-2");
				try {
					await top.getDirectoryHandle(id);
					return true;
				} catch (e) {
					if (e.name === "NotFoundError") return false;
					throw e;
				}
			}, id);
			if (!exists) return;
			if (Date.now() > end) throw new Error(`removal still pending for ${id}: ${await page.locator("body").innerText()}`);
		}
	} finally {
		await page.close();
	}
}
