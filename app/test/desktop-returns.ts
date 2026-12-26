// SPDX-License-Identifier: 0BSD
// Run on a finished site. Each case starts with a new Linux and browser profile.
//   node app/test/desktop-returns.ts kill close text-only

import { main, type Bench } from "./case.ts";
import { linux, readNote, ready, RUN, title, until } from "./desktop-steps.ts";
import { leave, open, ready as installed } from "./setup-steps.ts";
import { sleep } from "./site.ts";

async function returns(x: Bench, kill: boolean): Promise<void> {
	let t = await linux(x);
	await t.waitRunning();
	await t.p.click("#m-desktop");
	await ready(t);
	await readNote(t, x);
	await t.must("touch /home/user/returns.txt", "user");
	await t.must(`${RUN} l3afpad /home/user/returns.txt`);
	await until("the editor", async () => (await title(t)).includes("returns.txt"));
	const pid = await t.must("pgrep -x l3afpad");
	await t.p.keyboard.type("work before leaving");
	await t.p.keyboard.press("Control+s");
	const file = () => t.must("cat /home/user/returns.txt", "user");
	await until("the saved work", async () => (await file()).trimEnd() === "work before leaving");

	let passed = 0;
	for (let round = 1; round <= 20; round++) {
		await t.p.click("#m-desktop");
		await t.waitFor("document.getElementById('term').checkVisibility()");
		// Let Chromium store the terminal choice. An old desktop choice would hide a lost write.
		await sleep(7000);
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.click("#m-desktop");
		await t.waitFor("document.getElementById('desktop').checkVisibility()");
		const delay = [0, 250, 1000, 2500][(round - 1) % 4]!;
		if (delay) await sleep(delay);
		if (kill) {
			x.b.kill("browser");
			await x.b.gone();
		} else {
			await t.p.close({ runBeforeUnload: true });
			await until("the window closes", () => Promise.resolve(!x.b.ctx.pages().includes(t.p)));
		}
		await x.b.close();
		await x.browser();
		t = await open(x, kill ? "kill" : "");
		const state = await t.waitRunning();
		x.eq(state.how, "resumed", "the saved machine resumed");
		const desktop = await t.p.evaluate<boolean, void>("document.getElementById('desktop').checkVisibility()");
		if (!desktop) await t.p.click("#m-desktop");
		await ready(t);
		x.eq(await t.must("pgrep -x l3afpad"), pid, "the editor process");
		x.eq((await file()).trimEnd(), "work before leaving", "the editor file");
		if (desktop) passed++;
		console.log(`${x.name} ${round}/20 after ${delay} ms: ${desktop ? "desktop" : "terminal"}`);
	}
	x.eq(passed, 20, "automatic desktop returns");
}

/** A site that offers a desktop must leave it out of a text-only machine on every visit. */
async function textOnly(x: Bench): Promise<void> {
	const { desktop, selections = [] } = x.s.main;
	if (!desktop) throw new Error("This test needs a site that offers the desktop.");
	const textLayers = new Set(selections.filter(s => !s.features.includes("desktop")).flatMap(s => s.layers));
	const desktopLayers = new Set(selections.flatMap(s => s.layers).filter(layer => !textLayers.has(layer)));
	x.ok(desktopLayers.size > 0, "the site has a layer used only by the desktop");

	let t = await open(x);
	await t.p.click("#setup-text");
	await installed(x, t);
	await t.p.click("#setup button.main");
	for (const visit of ["first", "return"]) {
		const state = await t.waitRunning();
		if (visit === "return") x.eq(state.how, "resumed", "the text-only Linux resumed");
		x.eq(await t.p.evaluate("[bunix.record.features, document.getElementById('m-desktop').hidden, document.getElementById('term').checkVisibility()]"),
			[[], true, true], "the text-only choice, hidden desktop button and visible terminal");
		await t.must("test ! -e /usr/lib/podos/web-desktop && test ! -e /usr/bin/icewm");
		const processes = (await t.must("ps -eo comm=")).split("\n").map(name => name.trim());
		x.ok(processes.includes("systemd"), "the guest process list includes systemd");
		x.eq(processes.filter(name => /^(?:Xorg|Xvfb|icewm|web-desktop.*)$/.test(name)), [], "desktop processes");
		x.ok(x.s.sentOf(x.s.main.runtime) > 0, "the server counted the Linux runtime download");
		const moduleBytes = x.s.sentOf(desktop.part);
		const layerBytes = [...desktopLayers].reduce((n, layer) => n + x.s.sentOf(layer), 0);
		console.log(`${visit}: desktop module ${moduleBytes} bytes, desktop layers ${layerBytes} bytes`);
		x.eq([moduleBytes, layerBytes], [0, 0], "desktop bytes from the site");
		if (visit === "first") {
			await leave(x, t);
			await x.browser();
			t = await open(x);
		}
	}
}

await main({
	"text-only": { run: textOnly },
	kill: { run: (x) => returns(x, true) },
	close: { run: (x) => returns(x, false) },
});
