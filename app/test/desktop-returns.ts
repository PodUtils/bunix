// SPDX-License-Identifier: 0BSD
// Run on a finished site. Each case starts with a new Linux and browser profile.
//   node app/test/desktop-returns.ts kill close

import { main, type Bench } from "./case.ts";
import { linux, readNote, ready, RUN, title, until } from "./desktop-steps.ts";
import { open } from "./setup-steps.ts";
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

await main({
	kill: { run: (x) => returns(x, true) },
	close: { run: (x) => returns(x, false) },
});
