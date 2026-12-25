// SPDX-License-Identifier: 0BSD
// The desktop of an image with the desktop feature, used as a person uses it:
// start, menu, keyboard layouts, clipboard, files, sound, size, settings, a
// crash of X, a lost GL context, stop. Each check can fail alone; the others
// go on.
//
//   node desktop/test/product.ts [NAME...]      only these checks
//
// The order of clicks and keys, touch, pen and wheel are in input.ts.
// Environment: see desk.ts. SHOT: a directory for a picture after each check.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { agentUp, check, clickStart, copyAll, d, freshEditor, main, SCRIPT, startButton, startDesktop, user } from "./checks.ts";
import { sleep } from "./desk.ts";

const AGENT = "/usr/lib/podos/web-desktop-agent";
const sha = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

await main(async () => {
	await check("clipboard-choice", async () => {
		await d.eval(`navigator.clipboard.writeText("original PC text")`);
		await d.page.mouse.click(350, 220);
		const result = await d.eval<number>(`(() => {
			const v = lab.view, data = new TextEncoder().encode("guest selection");
			let offered = 0;
			v.addEventListener("copied", e => { offered = e.detail; }, { once: true });
			const f = new Uint8Array(9 + data.length);
			new DataView(f.buffer).setUint32(0, 5 + data.length, true);
			f[4] = "c".charCodeAt(0);
			f.set(data, 9);
			v.agent.receive(f);
			return offered;
		})()`);
		assert.equal(result, "guest selection".length);
		assert.equal(await d.eval("navigator.clipboard.readText()"), "original PC text");
		await d.eval("(lab.view.agent.acceptCopy(), 0)");
		await d.until("the accepted copy", () => d.eval(`navigator.clipboard.readText().then(s => s === "guest selection")`));
	});
	await check("release-port", async () => {
		await d.eval(`(() => {
			const box = document.createElement("div");
			document.body.append(box);
			const v = new lab.view.constructor(box, { painter: "2d" });
			const attach = () => {
				const c = new MessageChannel(), got = [];
				c.port2.onmessage = ({data:m}) => {
					got.push(m);
					if (m.t === "hello") c.port2.postMessage({t:"hello",version:m.version,can:["input"]});
					if (m.t === "bye") c.port2.close();
				};
				v.connect(c.port1);
				return got;
			};
			window.ports = {box,v,attach,one:attach()};
			box.focus();
			return true;
		})()`);
		await d.until("first port joined", () => d.eval(`ports.one.some(m => m.t === "agent")`));
		await d.page.keyboard.down("Shift");
		await d.until("the held key reaches the first port", () => d.eval(`ports.one.some(m => m.t === "key" && m.code === 42 && m.down)`));
		await d.eval("(ports.two = ports.attach(), 0)");
		await d.until("first port closed", () => d.eval(`ports.one.at(-1)?.t === "bye"`));
		await d.page.keyboard.up("Shift");
		await d.until("second port joined", () => d.eval(`ports.two.some(m => m.t === "agent")`));
		await d.page.keyboard.down("Control");
		await d.eval("(ports.v.close(), 0)");
		await d.until("second port closed", () => d.eval(`ports.two.at(-1)?.t === "bye"`));
		await d.page.keyboard.up("Control");
		for (const port of ["one", "two"]) assert.deepEqual(await d.eval(`ports.${port}.slice(-2).map(m => m.t)`), ["release", "bye"]);
		await d.eval("(ports.box.remove(), delete window.ports, lab.view.box.focus(), 0)");
	});
	await check("ctrl-in-a-change-of-the-worker", async () => {
		// On Windows a Ctrl waits some ms for an AltGr. A new worker can connect in this time: without its Ctrl, Ctrl+S would type an s.
		const got = await d.eval<string[]>(`(async () => {
			const old = Object.getOwnPropertyDescriptor(Navigator.prototype, "platform"), box = document.createElement("div"), got = [];
			Object.defineProperty(navigator, "platform", { value: "Win32", configurable: true });
			document.body.append(box);
			const v = new lab.view.constructor(box, { painter: "2d" });
			delete navigator.platform;
			const attach = (ready) => {
				const c = new MessageChannel();
				c.port2.onmessage = ({ data: m }) => {
					if (m.t === "key") got.push(m.code + (m.down ? "+" : "-"));
					if (m.t === "hello") { c.port2.postMessage({ t: "hello", version: m.version, can: ["input"] }); if (ready) c.port2.postMessage({ t: "input", keyboard: true, pointer: true }); }
				};
				v.connect(c.port1);
			};
			const key = (type, code, key) => v.box.dispatchEvent(new KeyboardEvent(type, { code, key, ctrlKey: true, bubbles: true, cancelable: true }));
			attach(true);
			await new Promise((r) => setTimeout(r, 200));
			for (const [first, name] of [["KeyS", "s"], ["AltRight", "AltGraph"]]) {
				v.pause();
				key("keydown", "ControlLeft", "Control");
				attach(true);
				key("keydown", first, name);
				key("keyup", "ControlLeft", "Control");
				key("keyup", first, name);
				await new Promise((r) => setTimeout(r, 500));
			}
			v.close();
			box.remove();
			return got;
		})()`);
		assert.deepEqual(got, ["29+", "31+", "29-", "31-", "100+", "100-"], "Ctrl+S, and an AltGr without its Ctrl");
	});
	await check("units", async () => {
		assert.equal((await d.sh(`${SCRIPT} status`)).trim(), "active");
		assert.equal((await user("systemctl --user --failed --no-legend")).trim(), "");
		assert.equal((await user("systemctl --user is-active web-desktop.target graphical-session.target web-desktop-x web-desktop-wm web-desktop-agent")).trim(), "active\n".repeat(5).trim());
	});
	await check("environment", async () => {
		// Programs of the desktop get the settings of the unit of X.
		await d.sh(`${SCRIPT} run -- sh -c 'env >/tmp/env'`);
		const env = await d.until("the environment", async () => { const e = await d.sh("cat /tmp/env"); return e.includes("DISPLAY=") ? e : ""; }, 10_000);
		assert.ok(!env.includes("GDK_CORE_DEVICE_EVENTS"), "GTK programs use XInput 2");
		for (const v of ["DISPLAY=:0", "XDG_SESSION_TYPE=x11"]) assert.ok(env.includes(`${v}\n`), `${v} is not in ${env}`);
	});
	await check("menu", async () => `after ${await clickStart()} ms`);
	await check("menu-after-restart", async () => {
		// The pointer of the user does not move between the two starts.
		const b = await startButton();
		await d.page.mouse.move(b.x, b.y);
		assert.match(await d.sh(`${SCRIPT} stop; echo rc=$?`), /rc=0/);
		// A file with the number of another device, as after a change of the kernel: the start finds the pointer by its name.
		const conf = "/etc/X11/web-desktop.conf.d/10-page.conf", number = async () => (await d.sh(`grep -o '/dev/input/event[0-9]*' ${conf}`)).trim().split(/\s+/);
		const right = await number();
		await d.sh(`sed -i 's#/dev/input/event[0-9]*#/dev/input/event0#' ${conf}`);
		assert.notDeepEqual(await number(), right);
		await startDesktop();
		await d.eval("lab.calm(1000, 0.3)");
		assert.deepEqual(await number(), right);
		await clickStart();
	});
	await check("typing", async () => {
		await freshEditor();
		// The driver types an H without Shift; a person cannot.
		for (const c of "Hello, Linux 123") await d.page.keyboard.press(/[A-Z]/.test(c) ? `Shift+Key${c}` : c === " " ? "Space" : c);
		assert.equal(await copyAll((s) => s === "Hello, Linux 123"), "Hello, Linux 123");
	});
	await check("german-layout", async () => {
		await freshEditor();
		await d.eval(`lab.view.agent.layout("de")`);
		await d.until("the layout", async () => /layout:\s+de/.test(await user("setxkbmap -query")), 20_000);
		for (const k of ["KeyY", "KeyZ", "Semicolon", "Quote", "BracketLeft", "Minus"]) await d.page.keyboard.press(k);
		await d.page.keyboard.down("AltRight");
		await d.page.keyboard.press("KeyQ");
		await d.page.keyboard.press("KeyE");
		await d.page.keyboard.up("AltRight");
		const got = await copyAll((s) => s === "zyöäüß@€");
		await d.eval(`lab.view.agent.layout("us")`);
		assert.equal(got, "zyöäüß@€");
	});
	await check("paste", async () => {
		await freshEditor();
		const text = "Grüße aus Windows: ä € 漢字 😀\nsecond line\n";
		await d.eval(`navigator.clipboard.writeText(${JSON.stringify(text)})`);
		await d.page.keyboard.press("Control+v");
		await sleep(800);
		assert.equal(await copyAll((s) => s === text), text);
	});
	await check("paste-long", async () => {
		// More than one X property holds: it goes in parts, both ways. A slow PC has the editor busy with it for half a minute.
		await freshEditor();
		const text = Array.from({ length: 14_000 }, (_, i) => `line ${i} of a long text äöü`).join("\n");
		await d.eval(`navigator.clipboard.writeText(${JSON.stringify(text)})`);
		const t0 = Date.now();
		await d.page.keyboard.press("Control+v");
		// Until the editor has done nothing for two seconds. What the user copies while it is busy is a question of the page.
		await d.until("the editor has the text", async () => /^idle/.test(await d.sh("t() { cut -d' ' -f14,15 /proc/$(pgrep -x l3afpad)/stat; }; sleep 1; a=$(t); sleep 2; [ \"$a\" = \"$(t)\" ] && echo idle || echo busy")), 180_000);
		const pasted = Date.now() - t0;
		const got = await copyAll((s) => s.length >= text.length, 6000);
		assert.equal(got.length, text.length);
		assert.equal(sha(got), sha(text));
		return `${Buffer.byteLength(text)} bytes, the editor was busy for ${pasted - 3000} ms with the paste, copy after ${Date.now() - t0 - pasted} ms`;
	});
	await check("upload", async () => {
		await user("rm -rf ~/Downloads; ln -sf /etc/hostname /tmp/other");
		const send = (name: string, seed: number, n: number) => d.eval<{ path: string; sum: string }>(`(async () => {
			const b = new Uint8Array(${n}); for (let i = 0, x = ${seed}; i < b.length; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 16; }
			const path = await lab.view.agent.upload(new File([b], ${JSON.stringify(name)}));
			return { path, sum: [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((v) => v.toString(16).padStart(2, "0")).join("") }; })()`);
		const a = await send("photo ä.bin", 1, 3_000_000), b = await send("photo ä.bin", 2, 70_000), c = await send("../../etc/x", 3, 10);
		assert.deepEqual([a.path, b.path], ["/home/user/Downloads/photo ä.bin", "/home/user/Downloads/photo ä (2).bin"]);
		assert.ok(c.path.startsWith("/home/user/Downloads/"), c.path);
		for (const f of [a, b, c]) assert.equal((await user(`sha256sum < "${f.path}"`)).slice(0, 64), f.sum, f.path);
		assert.equal((await user("ls -A ~/Downloads | grep -c part")).trim().split("\n")[0], "0", "no part of a file stays");
	});
	await check("upload-refused", async () => {
		await user("chmod 555 ~/Downloads");
		const r = await d.eval<string>(`lab.view.agent.upload(new File(["x"], "no.txt")).then((p) => "made " + p, (e) => "refused: " + e.message)`);
		await user("chmod 755 ~/Downloads");
		assert.match(r, /^refused: .*denied/i);
		return r;
	});
	await check("download", async () => {
		await user("head -c 2000000 /dev/urandom > /tmp/out.bin");
		type Download = { suggestedFilename(): string; path(): Promise<string> };
		const page = d.page as unknown as { waitForEvent(e: "download", o: object): Promise<Download> }, came = page.waitForEvent("download", { timeout: 20_000 });
		came.catch(() => {});
		await d.eval(`(window.offered = [], lab.view.addEventListener("file", (e) => offered.push(e.detail)), 0)`);
		const said = await user(`${AGENT} send /tmp/out.bin; echo rc=$?`);
		assert.deepEqual(await d.eval("offered.map((f) => [f.name, f.size])"), [["out.bin", 2_000_000]], "the user is asked");
		await d.eval("(offered[0].save(), 0)");
		const file = await came;
		assert.match(said, /rc=0/);
		assert.equal(file.suggestedFilename(), "out.bin");
		assert.equal(sha(readFileSync(await file.path())), (await user("sha256sum < /tmp/out.bin")).slice(0, 64));
		assert.match(await user(`${AGENT} send /etc; echo rc=$?`), /rc=1/, "a directory is not a file");
	});
	await check("agent-does-not-block", async () => {
		// Programs that open the socket of the agent and say nothing, and one that sends rubbish. They stay for 25 seconds.
		const said = await user(`cat > /tmp/peer.py <<'P'
import socket, sys, time
s = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET); s.connect("/run/user/1000/web-desktop.sock")
if sys.argv[1] == "junk": s.send(b"x" * 900)
open("/tmp/peer." + sys.argv[1], "w").close()
time.sleep(25)
P
rm -f /tmp/peer.quiet /tmp/peer.junk; for w in quiet junk; do setsid python3 /tmp/peer.py $w </dev/null >/dev/null 2>/tmp/peer.err & done
i=0; while [ ! -e /tmp/peer.quiet ] || [ ! -e /tmp/peer.junk ]; do i=$((i+1)); [ $i -lt 100 ] || { cat /tmp/peer.err; exit 1; }; sleep 0.1; done`);
		assert.equal(said, "", "both programs are there");
		await d.eval(`navigator.clipboard.writeText("still here")`);
		const ok = await d.eval<boolean>(`Promise.race([lab.view.agent.setClipboard("still here"), new Promise((r) => setTimeout(() => r(false), 6000))])`);
		assert.equal(ok, true, "the clipboard answers while a program holds the socket");
		const t = Date.now();
		assert.match(await user(`${AGENT} volume 55`), /^55/);
		assert.ok(Date.now() - t < 4000, `a program that says nothing held all others for ${Date.now() - t} ms`);
		await user(`${AGENT} volume 100; pkill -f /tmp/peer.py; true`);
	});
	await check("sound", async () => {
		const frames = () => d.eval<number>("lab.view.speaker.frames"), before = await frames();
		assert.match(await user("aplay -q /usr/share/sounds/alsa/Front_Center.wav; echo rc=$?"), /rc=0/);
		await d.until("the sound on the page", async () => await frames() > before + 20_000, 10_000);
		// The card takes one program. ALSA mixes them, or the second one would get an error.
		assert.equal((await user("(aplay -q /usr/share/sounds/alsa/Front_Center.wav; echo $? >/tmp/one) & sleep 0.3; aplay -q /usr/share/sounds/alsa/Front_Center.wav; echo $? >/tmp/two; wait; cat /tmp/one /tmp/two")).trim(), "0\n0", "two programs with sound at the same time");
	});
	await check("size", async () => {
		for (const [w, h] of [[1000, 640], [1600, 900], [1280, 700]] as const) {
			await d.page.setViewportSize({ width: w, height: h });
			await d.until(`${w}x${h}`, async () => d.eval(`lab.view.screen?.width === ${w} && lab.view.screen?.height === ${h}`), 20_000);
			// The start button is at the bottom again.
			await d.until("the panel", async () => { const { x, y } = await startButton(); return y > h - 70 && y < h && x < w; }, 20_000);
		}
	});
	await check("settings", async () => {
		await d.eval(`(window.asked = new Promise((ok) => lab.view.addEventListener("settings", () => ok(true), { once: true })), 0)`);
		assert.match(await user(`${AGENT} settings; echo rc=$?`), /rc=0/);
		assert.equal(await d.eval("Promise.race([window.asked, new Promise((r) => setTimeout(() => r(false), 5000))])"), true);
	});
	await check("choices-of-the-user", async () => {
		const set = "/usr/lib/podos/web-desktop-set", conf = (text: string) => user(`mkdir -p ~/.config/bunix; printf 'welcome 0\\n${text}' >~/.config/bunix/look.conf; ${set} again`);
		assert.equal((await user(`${AGENT} volume 40; ${AGENT} volume`)).trim(), "40\n40");
		assert.equal(await d.eval("lab.view.speaker.volume"), 40);
		assert.match(await user(`${AGENT} volume 400; echo rc=$?`), /^40\nrc=1/);
		await user(`${AGENT} volume 100`);
		const now = async () => (await user("xrdb -query | grep -i xft.dpi; setxkbmap -query | grep -E 'layout|variant'")).replaceAll(/\s+/g, " ").trim();
		assert.equal(await conf("size 125\\nkeyboard ch fr\\n"), "");
		assert.equal(await now(), "Xft.dpi: 120 layout: ch variant: fr");
		await d.eval(`lab.view.agent.layout("de")`);
		await sleep(1500);
		assert.equal(await now(), "Xft.dpi: 120 layout: ch variant: fr", "the page does not change the choice of the user");
		assert.equal(await conf("size x; rm\\nkeyboard auto\\n"), "");
		assert.equal(await now(), "Xft.dpi: 96 layout: de");
		await d.eval(`lab.view.agent.layout("us")`);
		await user("echo welcome 0 >~/.config/bunix/look.conf");
	});
	await check("lost-gl", async () => {
		const grab = () => d.eval<string>(`(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const c = lab.view.painter.canvas, o = new OffscreenCanvas(c.width, c.height), x = o.getContext("2d"); x.drawImage(c, 0, 0); const p = x.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < p.length; i += 4) if (p[i] || p[i + 1] || p[i + 2]) n++; return lab.view.painter.kind + " " + (n / (p.length / 4)).toFixed(2); })()`);
		assert.equal(await d.eval("lab.view.painter.kind"), "webgl2");
		await d.eval(`(lab.view.painter.canvas.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext(), 0)`);
		await sleep(500);
		// Nothing moves in the guest: the picture must come from the page alone.
		const png = Buffer.from(await d.page.screenshot({}));
		assert.ok(png.length > 6000, `the page is empty after the loss: ${png.length} bytes`);
		return `${await grab()}, ${png.length} bytes of picture`;
	});
	await check("crash-of-x", async () => {
		await d.sh("pkill -KILL Xorg");
		await d.until("the end of the session", async () => /inactive|failed/.test(await d.sh(`${SCRIPT} status`)), 20_000);
		await sleep(1500);
		assert.equal((await user("pgrep -c icewm")).trim().split("\n")[0], "0", "a window manager without a screen");
		await startDesktop();
		await d.eval("lab.calm(1000, 0.3)");
		assert.equal((await user("pgrep -xc icewm")).trim(), "1");
		await clickStart();
	});
	await check("stop", async () => {
		assert.match(await d.sh(`${SCRIPT} stop; echo rc=$?`), /rc=0/);
		await sleep(2000);
		assert.equal((await d.sh("pgrep -a 'Xorg|icewm|l3afpad|web-desktop-'")).replace(/\s*\[exit 1\]\s*/, ""), "", "programs stay after the stop");
		assert.equal((await d.sh(`${SCRIPT} status`)).trim().split("\n")[0], "inactive");
	});
});
