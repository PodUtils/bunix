// SPDX-License-Identifier: 0BSD
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Tab } from "../../app/test/site.ts";

/** The prompt of any shell. */
export const ANY_PROMPT = /[$#%] ?$/;

/** Use the guest's own shell and the product terminal at each density. */
export async function recordTerminal(t: Tab, out: string, system = "debian"): Promise<void> {
	mkdirSync(out, { recursive: true });
	await t.p.setViewportSize({ width: 820, height: 580 });
	await t.p.evaluate(() => {
		const term = document.getElementById("term")!;
		term.style.width = "800px";
		term.style.height = "500px";
		term.style.padding = "0";
	});
	await t.p.click("#term");
	await t.p.keyboard.press("Control+l");
	for (const [cmd, reply] of [
		["head -3 /etc/os-release", /\n[A-Z_]+=.*\n[A-Z_]+=.*\n[A-Z_]+=/],
		["uname -m", /\naarch64\n/],
		["ls -CF /", /usr\//],
		["pwd", /\n\/home\/user\n/]
	] as const) {
		await t.type(cmd);
		await t.waitText(reply);
		await t.waitText(ANY_PROMPT);
	}
	writeFileSync(join(out, "session.txt"), await t.text() + "\n", "utf8");
	const cdp = await t.p.context().newCDPSession(t.p);
	for (const scale of [1, 2]) {
		await cdp.send("Emulation.setDeviceMetricsOverride", { width: 820, height: 580, deviceScaleFactor: scale, mobile: false });
		for (const theme of ["light", "dark"]) {
			await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
			const rect = await t.p.evaluate(async () => {
				await document.fonts.ready;
				await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
				const box = document.querySelector(".xterm-screen")!.getBoundingClientRect();
				return { x: Math.ceil(box.x), y: Math.ceil(box.y), width: Math.floor(box.width), height: Math.floor(box.height) };
			});
			const capture = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...rect, scale: 1 } }) as { data: string };
			const bytes = Buffer.from(capture.data, "base64");
			if (bytes.readUInt32BE(16) !== rect.width * scale || bytes.readUInt32BE(20) !== rect.height * scale)
				throw new Error(`Unexpected terminal dimensions at ${scale}x`);
			writeFileSync(join(out, `${system}-${theme}-${scale}x.png`), bytes);
		}
	}
}
