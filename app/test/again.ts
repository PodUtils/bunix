// SPDX-License-Identifier: 0BSD
// Later visits. The user types a command, and then the page or the browser
// goes away in one of several ways. The next visit must go on where the user
// was: the same programs, the same text, the file of the last command.
//
//   node test/again.ts [WAY...] [--rounds 20] [--quiet SECONDS] [--limit MS]
//
//   reload   the page loads again
//   tab      the user closes the tab
//   window   the user closes the window of the browser (needs a display: DISPLAY on Linux)
//   term     the session of the user ends: SIGTERM (Linux)
//   kill     the browser dies without a word, some seconds after the last command
//
// `kill` is the only way in which the page can do nothing. Then the last save
// counts, and the guest must not have written to its disk after it.

import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { rmSync } from "node:fs";
import { Chrome, profile, PROMPT, sleep, Tab, TestSite } from "./site.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { rounds: { type: "string", default: "20" }, quiet: { type: "string" }, limit: { type: "string" } } });
const ways = positionals.length ? positionals : ["reload", "tab", "kill"], rounds = Number(values.rounds), COUNTER = "systemd-run -q --unit=counter sh -c 'i=0; while :; do i=$((i+1)); echo $i >/run/count; sleep 1; done'";
let bad = 0;

const CLOSE = `import ctypes, sys
x = ctypes.CDLL("libX11.so.6")
x.XOpenDisplay.restype = ctypes.c_void_p
x.XInternAtom.restype = ctypes.c_ulong
x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
class E(ctypes.Structure):
    _fields_ = [("type", ctypes.c_int), ("serial", ctypes.c_ulong), ("send", ctypes.c_int), ("display", ctypes.c_void_p), ("window", ctypes.c_ulong), ("kind", ctypes.c_ulong), ("format", ctypes.c_int), ("data", ctypes.c_long * 5), ("pad", ctypes.c_long * 24)]
d = x.XOpenDisplay(None)
for w in map(int, sys.argv[1:]):
    e = E(33, 0, 1, d, w, x.XInternAtom(d, b"WM_PROTOCOLS", 0), 32, (ctypes.c_long * 5)(x.XInternAtom(d, b"WM_DELETE_WINDOW", 0), 0, 0, 0, 0))
    x.XSendEvent(ctypes.c_void_p(d), ctypes.c_ulong(w), 0, ctypes.c_long(0), ctypes.byref(e))
x.XFlush(ctypes.c_void_p(d))
x.XCloseDisplay(ctypes.c_void_p(d))`;

function closeWindow(b: Chrome): void {
	const pid = b.processes().find((p) => p.type === "")!.pid;
	if (process.platform === "win32") return void execFileSync("taskkill", ["/PID", String(pid)]);
	// The message that a window manager sends for the button in the title bar.
	const ids = execFileSync("xdotool", ["search", "--onlyvisible", "--class", "chrom"], { encoding: "utf8" }).trim().split("\n");
	execFileSync("python3", ["-I", "-c", CLOSE, ...ids]);
}

for (const way of ways) {
	const dir = profile(`again-${way}`), s = await new TestSite().start(), headless = way !== "window", quiet = Number(values.quiet ?? (way === "kill" ? 8 : 0));
	let b = await Chrome.launch(dir, { headless }), t = await Tab.open(b, s);
	const times: number[] = [], why: Record<string, number> = {};
	let good = 0;
	try {
		await t.waitView("front");
		await t.p.click("#start");
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.p.waitForFunction("bunix.record.state === 'ready' && bunix.record.visits.started > 0", null, { timeout: 60_000 });
		// A program that only RAM knows.
		await t.must(COUNTER);
		for (let i = 1; i <= rounds; i++) {
			await t.type(`echo $((${i}*7)) >f${i}; echo ok${i}`);
			await t.waitText(new RegExp(`\\nok${i}\\n`));
			// Before the wait: this wakes a machine that stands still after its save, as a user does.
			const n = Number(await t.must("cat /run/count"));
			await sleep(quiet * 1000);
			if (way === "reload") await t.p.reload();
			else if (way === "tab") {
				// The browser itself stays.
				await b.ctx.newPage();
				await t.p.close({ runBeforeUnload: true });
				for (const end = Date.now() + 10_000; Date.now() < end && b.ctx.pages().includes(t.p);) await sleep(10);
			} else {
				if (way === "window") closeWindow(b);
				else if (way === "term") process.kill(b.processes().find((p) => p.type === "")!.pid, "SIGTERM");
				else b.kill("browser");
				await b.gone();
				await b.close().catch(() => {});
				b = await Chrome.launch(dir, { headless });
			}
			const t0 = Date.now();
			if (way !== "reload") t = await Tab.open(b, s);
			const r = await t.waitRunning();
			await t.waitText(PROMPT);
			const ms = Date.now() - t0, file = (await t.sh(`cat /home/user/f${i}`)).stdout.trim() === String(i * 7), went = Number((await t.sh("cat /run/count || echo -1")).stdout) >= n, text = (await t.text()).includes(`ok${i}`);
			const ok = r.how === "resumed" && file && went && text && ms <= Number(values.limit ?? 1e9);
			if (ok) good++;
			else {
				console.log(`${way} ${i}: ${r.how} (${r.why?.code} ${r.why?.detail}) in ${ms} ms, file ${file}, program ${went}, text ${text}\n   ${r.log.slice(-8).join("\n   ")}`);
				if (!went) await t.must(COUNTER);
			}
			times.push(ms);
			why[r.how === "resumed" ? "resumed" : r.why?.code ?? "?"] = (why[r.how === "resumed" ? "resumed" : r.why?.code ?? "?"] ?? 0) + 1;
		}
	} catch (e) {
		console.log(e, JSON.stringify(await t.report().catch(String), null, 1));
	} finally {
		await b.close().catch(() => {});
		await s.stop();
	}
	times.sort((x, y) => x - y);
	if (good < rounds) bad++;
	console.log(`${good === rounds ? "PASS" : "FAIL"} ${way}: ${good} of ${rounds} later visits went on, ${times[times.length >> 1]} ms to the prompt (${times[0]} to ${times.at(-1)}), ${JSON.stringify(why)}`);
	rmSync(dir, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
