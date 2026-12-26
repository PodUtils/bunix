// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { ready, readNote, startButton, title, until as desktopUntil } from "../../../app/test/desktop-steps.ts";
import { showsTestPage, testPage } from "./firefox-screen.mjs";

async function chooseFromMenu(tab) {
	const p = tab.p;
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
}

// Open Firefox on the desktop and verify a document in its window.
export async function openFirefox(tab, button, { checkSupport = false, desktopIcon = false } = {}) {
	const p = tab.p;
	const file = "/tmp/bunix-firefox-check.html";
	await tab.must(`cat > ${file} <<'HTML'\n${testPage}\nHTML`, "user");
	await button.click();
	await ready(tab);
	await readNote(tab, { note: message => console.log(message) });
	const wallpaper = await p.screenshot();
	assert.equal(await p.evaluate(showsTestPage, wallpaper.toString("base64")), false, "the marker is visible before Firefox starts");
	if (desktopIcon) {
		// A fresh desktop at the default text size shows Firefox below Files.
		const canvas = p.locator("#desktop canvas");
		const position = await canvas.evaluate(c => {
			const box = c.getBoundingClientRect();
			return { x: 60 * box.width / c.width, y: 142 * box.height / c.height };
		});
		// Leave time for Linux to receive each button press and release.
		await canvas.dblclick({ position, delay: 70 });
	} else await chooseFromMenu(tab);
	let windowTitle;
	await desktopUntil("Firefox has focus", async () => /Mozilla Firefox/.test(windowTitle = await title(tab)), 180000);
	// The guest window and the page can have different sizes.
	const geometry = await tab.must("DISPLAY=:0 timeout 3 icesh -f getGeometry", "user", 5000);
	const rect = /(\d+)x(\d+)([+-]\d+)([+-]\d+)/.exec(geometry);
	assert.ok(rect, "Firefox has a window on the Linux desktop");
	const [, width, , left, top] = rect.map(Number);
	const canvas = p.locator("#desktop canvas");
	const address = await canvas.evaluate((c, at) => {
		const box = c.getBoundingClientRect();
		return { x: box.left + at.x * box.width / c.width, y: box.top + at.y * box.height / c.height };
	}, { x: left + width / 2, y: top + 65 });
	async function enterAddress(scheme, path) {
		await p.mouse.click(address.x, address.y);
		await p.keyboard.press("Control+a");
		await p.keyboard.type(scheme, { delay: 80 });
		// Linux receives physical keys. A colon needs Shift on the test keyboard.
		await p.keyboard.press("Shift+Semicolon");
		await p.keyboard.type(path, { delay: 80 });
		await p.keyboard.press("Enter");
	}
	if (checkSupport) {
		await enterAddress("about", "support");
		await desktopUntil("Firefox shows its troubleshooting information", async () => (await title(tab)).includes("Troubleshooting Information"), 120000);
		console.log("Opened about:support in Firefox through its address bar.");
	}
	await enterAddress("file", "//" + file);
	await desktopUntil("Firefox opens the local page", async () => (windowTitle = await title(tab)).includes("Linux browser check"), 120000);
	let shot;
	await desktopUntil("the local page is visible in the screenshot", async () => {
		shot = await p.screenshot();
		return p.evaluate(showsTestPage, shot.toString("base64"));
	}, 120000);
	return { shot, windowTitle };
}
