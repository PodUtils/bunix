// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { sleep } from "../../../scripts/site-user.mjs";
import { ready, readNote, startButton, title, until as desktopUntil } from "../../../app/test/desktop-steps.ts";
import { showsTestPage, testPage } from "./firefox-screen.mjs";

// Use the desktop menu and verify a document in the guest browser.
export async function openFirefox(tab, button) {
	const p = tab.p;
	const file = "/tmp/bunix-firefox-check.html";
	await tab.must(`cat > ${file} <<'HTML'\n${testPage}\nHTML`, "user");
	await button.click();
	await ready(tab);
	await readNote(tab, { note: message => console.log(message) });
	const wallpaper = await p.screenshot();
	assert.equal(await p.evaluate(showsTestPage, wallpaper.toString("base64")), false, "the marker is visible before Firefox starts");
	const menu = await startButton(tab);
	assert.ok(menu.look, "the desktop needs its centered dock");
	// Watch the program list in the middle of the desktop, away from the clock and text cursor.
	const screen = await p.locator("#desktop canvas").boundingBox();
	assert.ok(screen, "the Linux desktop is visible");
	const clip = {
		x: Math.floor(screen.x + screen.width * 0.35), y: Math.floor(screen.y + screen.height * 0.45),
		width: Math.floor(screen.width * 0.3), height: Math.floor(screen.height * 0.12),
	};
	const listPicture = () => p.screenshot({ clip });
	const closed = await listPicture();
	await p.mouse.click(menu.x, menu.y);
	await desktopUntil("the program menu is visible", async () => !(await listPicture()).equals(closed), 15000);
	const programs = await listPicture();
	await p.keyboard.type("firefox", { delay: 100 });
	await desktopUntil("the program list shows the search results", async () => !(await listPicture()).equals(programs), 15000);
	await p.keyboard.press("Enter");
	let windowTitle;
	await desktopUntil("Firefox has focus", async () => /Mozilla Firefox/.test(windowTitle = await title(tab)), 180000);
	await p.keyboard.press("Control+l");
	await sleep(700);
	await p.keyboard.type("file", { delay: 80 });
	// Linux receives physical keys. Typing ":" alone sends an unshifted semicolon.
	await p.keyboard.press("Shift+Semicolon");
	await p.keyboard.type("//" + file, { delay: 80 });
	await p.keyboard.press("Enter");
	await desktopUntil("Firefox opens the local page", async () => (windowTitle = await title(tab)).includes("Linux browser check"), 120000);
	let shot;
	await desktopUntil("the local page is visible in the screenshot", async () => {
		shot = await p.screenshot();
		return p.evaluate(showsTestPage, shot.toString("base64"));
	}, 120000);
	return { shot, windowTitle };
}
