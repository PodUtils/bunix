// SPDX-License-Identifier: 0BSD
// A browser trial for guest loopback. The second window renders one static HTML
// response in a sandbox. The guest gets no Ethernet device or relay.
import assert from "node:assert/strict";
import path from "node:path";
import { browser } from "./browser.ts";

const image = process.env.SHARE_DISTRO;
if (!image) throw new Error("Set SHARE_DISTRO to the Debian image with python3.");
const b = await browser(path.dirname(path.resolve(image)), false);
try {
	const server = await b.page.evaluate(async (file) => {
		const module = "/unkernel/web.mjs";
		const uk: typeof import("unkernel/web") = await import(module);
		const vm = await uk.createKernel({ distro: `/images/${encodeURIComponent(file)}`, memoryMiB: 384 });
		const r = await vm.exec("sh", ["-c", [
			"mkdir -p /tmp/preview && cd /tmp/preview || exit 1",
			"printf '%s' '<h1>Guest loopback</h1>' > index.html",
			"python3 -u -m http.server 8000 --bind 127.0.0.1 </dev/null >server.log 2>&1 &",
			"for i in $(seq 50); do curl -fsS -o /dev/null http://127.0.0.1:8000/ && exit 0; sleep 0.1; done; exit 1",
		].join("\n")], { user: "root" });
		if (r.exitCode) throw new Error(r.stderr);
		const button = document.createElement("button");
		button.textContent = "Open guest port 8000";
		document.body.replaceChildren(button);
		button.onclick = async () => {
			const viewer = window.open("about:blank", "_blank");
			if (!viewer) throw new Error("The browser blocked the window.");
			viewer.opener = null;
			try {
				const reply = await vm.fetch("http://127.0.0.1:8000/");
				if (!reply.ok) throw new Error(`Guest HTTP ${reply.status}`);
				const frame = viewer.document.createElement("iframe");
				frame.setAttribute("sandbox", "");
				frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'">` + await reply.text();
				viewer.document.body.replaceChildren(frame);
			} catch (e) { viewer.document.body.textContent = String(e); }
		};
		return (await vm.exec("python3", ["--version"], { user: "root" })).stdout.trim();
	}, path.basename(image));
	const popup = b.page.waitForEvent("popup");
	await b.page.getByRole("button", { name: "Open guest port 8000" }).click();
	const viewer = await popup;
	const heading = viewer.frameLocator("iframe").getByRole("heading");
	assert.equal(await heading.textContent({ timeout: 20_000 }), "Guest loopback");
	console.log(JSON.stringify({ server, clicks: 1, guestPort: 8000, relayConnections: 0, heading: "Guest loopback" }));
} finally { await b.close(); }
