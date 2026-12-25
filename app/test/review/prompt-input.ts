// SPDX-License-Identifier: 0BSD
// Send the first input through the browser while the guest is still starting.
import { main } from "../case.ts";
import { PROMPT, type Tab } from "../site.ts";

async function start(tab: Tab): Promise<void> {
	await tab.waitView("setup");
	await tab.p.evaluate("bunix.hooks.session = { cold: true }; void bunix.first()");
	const r = await tab.waitRunning();
	if (r.how !== "booted") throw new Error("The machine must start from disk.");
	if (PROMPT.test(await tab.text())) throw new Error("Login finished before the input trial.");
}

await main({
	keys: { async run(x) {
		const tab = await x.tab();
		await start(tab);
		await tab.p.keyboard.type("echo FIRST-QUEUED-$TERM");
		await tab.p.keyboard.press("Enter");
		await tab.waitText(/user@[\w-]+:~\$/, 240_000);
		// A second command distinguishes a lost first command from an unresponsive shell.
		await tab.type("echo SECOND-LIVE-$TERM");
		const screen = await tab.waitText(/^SECOND-LIVE-xterm-256color$/m);
		x.match(screen, /^FIRST-QUEUED-xterm-256color$/m, "The first command was received at login.");
	} },
	paste: { async run(x) {
		const tab = await x.tab();
		await x.b.ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
		await tab.waitView("setup");
		await tab.p.evaluate("navigator.clipboard.writeText('echo LINE-ONE-$TERM\\necho LINE-TWO-$TERM')");
		await start(tab);
		if (process.env.PASTE_AFTER_LOGIN === "1") {
			await tab.waitText(PROMPT, 240_000);
			await tab.waitFor("bunix.screen.term.modes.bracketedPasteMode");
		}
		x.eq(await tab.p.evaluate("document.activeElement === bunix.screen.term.textarea"), true, "The terminal has focus");
		await tab.p.keyboard.press("Control+v");
		await tab.waitText(/user@[\w-]+:~\$/, 240_000);
		const screen = await tab.waitText(/echo LINE-TWO-\$TERM/);
		x.ok(!/^LINE-ONE-xterm-256color$/m.test(screen), "The first pasted command must wait for Enter.");
		await tab.p.keyboard.press("Enter");
		await tab.waitText(/^LINE-TWO-xterm-256color$/m);
		x.match(await tab.text(), /^LINE-ONE-xterm-256color$/m);
	} },
});
