// SPDX-License-Identifier: 0BSD

export async function title(x, publish) {
	const a = await x.tab();
	await a.waitView("setup");
	const { info, id } = await publish(a);
	x.ok(info.title.includes("<em>Studio</em> & tools"), "printable punctuation from the archive");
	x.ok(!/[\x00-\x1f\x7f-\x9f]/.test(info.title), "the maker removed terminal controls");
	const record = await a.p.evaluate(id => bunix.machines.get(id), id);
	x.eq(record.title, info.title, "published machine title");
	await a.p.goto(new URL("?home", x.s.url).href);
	await a.p.locator("#home-first-name:visible").waitFor();
	const label = a.p.locator("#home-first-name");
	x.ok((await label.innerText()).includes(info.title), "the home page shows the literal imported title");
	x.eq(await label.locator("em").count(), 0, "the title created no emphasis element");
	x.note(`The home page displayed ${JSON.stringify(info.title)} as text.`);
}
