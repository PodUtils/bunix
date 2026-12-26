// SPDX-License-Identifier: 0BSD
import { main, type Bench } from "./case.ts";
import { PROMPT, sleep } from "./site.ts";

async function clipboard(x: Bench) {
	await (x.b.ctx as unknown as { grantPermissions(names: string[], options: { origin: string }): Promise<void> })
		.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(x.s.url).origin });
}

async function login(x: Bench, status: boolean) {
	const t = await x.first();
	await clipboard(x);
	await t.waitRunning();
	await t.waitText(PROMPT);
	const message = status ? "Loading profile> " : "Loading profile...";
	await t.must(`printf '%s\\n' "printf '%s' '${message}'" 'sleep 40' 'echo' '. ~/.profile' > /home/user/.bash_profile; sync`);
	await t.p.evaluate("bunix.session.powerOff()");
	await t.waitView("off");
	await t.p.click("#on");
	x.eq((await t.mayStartAnew("power on from disk")).how, "booted", "boot from disk");
	await t.waitText(status ? /Loading profile>/ : /Loading profile\.\.\./);
	if (!status) await sleep(18_000);
	x.eq(await t.p.evaluate("document.activeElement === bunix.screen.term.textarea"), true, "terminal has focus");
	x.eq(await t.p.evaluate("bunix.screen.term.modes.bracketedPasteMode"), false, "login is still running");
	await t.p.evaluate("navigator.clipboard.writeText('echo FIRST-$TERM\\necho SECOND-$TERM')");
	await t.p.keyboard.press("Control+v");
	await t.waitFor("bunix.screen.term.modes.bracketedPasteMode", 150_000);
	const edited = await t.waitText(/user@[\w-]+:~\$ echo (?:FIRST-\$TERM\n(?:> )?)?[^\n]*SECOND-\$TERM/);
	const before = /^FIRST-xterm-256color$/m.test(edited);
	await t.p.keyboard.press("Enter");
	await t.waitText(/^SECOND-xterm-256color$/m);
	x.eq(before, false, "both lines must wait for Enter");
	x.match(await t.text(), /^FIRST-xterm-256color$/m);
}

await main({
	status: { run: x => login(x, true) },
	delay: { run: x => login(x, false) },
	reader: { async run(x) {
		const t = await x.first();
		await clipboard(x);
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.type("echo reader-$TERM; cat > ~/received");
		await t.waitText(/^reader-xterm-256color$/m);
		await t.waitFor("!bunix.screen.term.modes.bracketedPasteMode");
		await t.p.evaluate("navigator.clipboard.writeText('first line\\nsecond line\\n')");
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.addInitScript(`addEventListener("focusin", function firstFocus(event) {
			if (!event.target.matches("#term textarea") || document.body.dataset.view !== "machine") return;
			removeEventListener("focusin", firstFocus);
			const data = new DataTransfer();
			data.setData("text/plain", "early line\\n");
			event.target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
		})`);
		await t.p.reload();
		x.eq((await t.waitRunning()).how, "resumed", "resume the reader");
		await t.waitText(/^early line$/m);
		await t.p.keyboard.press("Control+v");
		await t.waitText(/^second line$/m);
		await t.p.keyboard.press("Control+d");
		await t.waitText(PROMPT);
		x.eq(await t.must("cat /home/user/received; echo END"), "early line\nfirst line\nsecond line\nEND", "reader received plain lines");
	} },
});
