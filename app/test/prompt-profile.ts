// SPDX-License-Identifier: 0BSD
// Paste while a login file prints a status line and waits for startup work.
import { main, type Case } from "./case.ts";
import { PROMPT } from "./site.ts";

function profile(status: string): Case {
	return { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		// Use the user's login file on this disposable disk. Keep the usual setup.
		await t.must(`cd /home/user
cat > .bash_profile <<'PROFILE'
[ ! -f ~/.profile ] || . ~/.profile
printf '%s' '${status}'
sleep 40
printf '\\nPROFILE FINISHED\\n'
PROFILE
chown user:user .bash_profile
sync`);
		await x.b.ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
		await t.p.evaluate("navigator.clipboard.writeText('echo FIRST-$TERM\\necho SECOND-$TERM')");
		await t.p.evaluate("bunix.session.powerOff()");
		await t.waitView("off");
		await t.p.click("#on");
		x.eq((await t.mayStartAnew("power off")).how, "booted", "disk boot");
		await t.waitText(/Loading profile/);
		x.eq(await t.p.evaluate("document.activeElement === bunix.screen.term.textarea"), true, "focused terminal");
		x.eq(await t.p.evaluate("bunix.screen.term.modes.bracketedPasteMode"), false, "paste before readline");
		await t.p.keyboard.press("Control+v");
		await t.waitText(/PROFILE FINISHED/, 120_000);
		const text = await t.waitText(/PROFILE FINISHED[\s\S]*echo SECOND-\$TERM/, 30_000);
		await t.waitFor("bunix.screen.term.modes.bracketedPasteMode");
		const first = /^FIRST-xterm-256color$/m.test(text.slice(text.indexOf("PROFILE FINISHED")));
		console.log("First command answered before Enter:", first);
		await t.p.keyboard.press("Enter");
		const end = await t.waitText(/\nSECOND-xterm-256color\n/);
		x.match(end, /^FIRST-xterm-256color$/m);
		x.eq(first, false, "both lines must wait for Enter");
	} };
}

await main({
	status: profile("Loading profile> "),
	delay: profile("Loading profile..."),
});
