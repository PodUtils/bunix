// SPDX-License-Identifier: 0BSD
// Run on a finished site. Each case starts with a new Linux and browser profile.
//   node app/test/desktop-returns.ts kill close running-kill running-close text-only

import { main, type Bench } from "./case.ts";
import { linux, readNote, ready, RUN, title, until } from "./desktop-steps.ts";
import { leave, open, ready as installed } from "./setup-steps.ts";
import { sleep } from "./site.ts";

async function returns(x: Bench, exit: "kill" | "close", guest: "running" | "asleep"): Promise<void> {
	let t = await linux(x);
	await t.waitRunning();
	await t.p.click("#m-desktop");
	await ready(t);
	await readNote(t, x);
	const openEditor = async () => {
		await t.must("touch /home/user/returns.txt", "user");
		await t.must(`${RUN} l3afpad /home/user/returns.txt`);
		await until("the editor", async () => (await title(t)).includes("returns.txt"));
		return t.must("pgrep -x l3afpad");
	};
	let pid = await openEditor();
	const file = () => t.must("cat /home/user/returns.txt", "user");
	const counts = { desktop: 0, resumed: 0, editor: 0, file: 0 };

	for (let round = 1; round <= 20; round++) {
		const work = `saved edit ${round}`;
		await t.p.keyboard.press("Control+a");
		await t.p.keyboard.type(work);
		await t.p.keyboard.press("Control+s");
		await until("the edit for this return", async () => (await file()).trimEnd() === work);
		await t.p.click("#m-desktop");
		await t.waitFor("document.getElementById('term').checkVisibility()");
		// Let Chromium store the terminal choice. An old desktop choice would hide a lost write.
		await sleep(7000);
		if (guest === "running") {
			// Reading the file wakes a guest that parked while the terminal was visible.
			await file();
			await t.p.evaluate("bunix.session.keep('keep')");
			x.eq(await t.p.evaluate("bunix.session.machine.state"), "running", "Linux runs after the save");
		} else {
			await t.p.evaluate("bunix.session.sleep()");
		}
		if (exit === "kill") x.ok(x.b.processes().some(p => !p.type), "the browser process is present");
		await t.p.click("#m-desktop");
		await t.waitFor("document.getElementById('desktop').checkVisibility()");
		const delay = [0, 250, 1000, 2500][(round - 1) % 4]!;
		if (delay) await sleep(delay);
		if (exit === "kill") {
			x.b.kill("browser");
			await x.b.gone();
			x.eq(x.b.processes().length, 0, "the browser ended before cleanup");
		} else {
			await t.p.close({ runBeforeUnload: true });
			await until("the window closes", () => Promise.resolve(!x.b.ctx.pages().includes(t.p)));
		}
		await x.b.close();
		await x.browser();
		t = await open(x, exit === "kill" ? "kill" : "");
		const state = await t.mayStartAnew("Count cold boots as failures and check the saved edit on disk.");
		const desktop = await t.p.evaluate<boolean, void>("document.getElementById('desktop').checkVisibility()");
		if (!desktop) await t.p.click("#m-desktop");
		await ready(t);
		const process = await t.sh("pgrep -x l3afpad");
		const current = process.stdout.trim();
		const content = await t.sh("cat /home/user/returns.txt", "user");
		const resumed = state.how === "resumed";
		const sameEditor = resumed && process.exitCode === 0 && current === pid;
		const saved = content.exitCode === 0 && content.stdout.trimEnd() === work;
		counts.desktop += Number(desktop);
		counts.resumed += Number(resumed);
		counts.editor += Number(sameEditor);
		counts.file += Number(saved);
		console.log(`${x.name} ${round}/20 after ${delay} ms: ${desktop ? "desktop" : "terminal"}, ${state.how} ${state.why?.code ?? ""}, same editor ${sameEditor}, saved edit ${saved}`);
		// Record a lost process before opening an editor for the next round.
		if (round < 20 && !sameEditor) pid = current || await openEditor();
	}
	console.log("Return counts:", JSON.stringify(counts));
	x.eq(counts, { desktop: 20, resumed: 20, editor: 20, file: 20 }, "twenty complete desktop returns");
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
	"running-kill": { run: (x) => returns(x, "kill", "running") },
	"running-close": { run: (x) => returns(x, "close", "running") },
	kill: { run: (x) => returns(x, "kill", "asleep") },
	close: { run: (x) => returns(x, "close", "asleep") },
});
