// SPDX-License-Identifier: 0BSD
// Later visits. The user types a command, and then the page or the browser
// goes away in one of several ways. The next visit must go on where the user
// was: the same programs, the same text, the file of the last command.
//
//   node test/again.ts [WAY...] [--rounds 20] [--quiet SECONDS] [--thinks MS] [--limit MS] [--job] [--site https://bunix.ajam.dev/]
//
//   reload   the page loads again
//   tab      the user closes the tab
//   window   the user closes the window of the browser (needs a display: DISPLAY on Linux)
//   term     the session of the user ends: SIGTERM (Linux)
//   kill     the browser dies without a word, some seconds after the last command
//
// `kill` is the only way in which the page can do nothing. Then the last save
// counts, and the guest must not have written to its disk after it. So a quiet
// machine stands still after its save. `--job`: a program of the user runs all
// the time. Then the machine cannot stand still, and `kill` gives a start from
// the disk if the program, or the system, has written. `--site`: the page at
// this address, and not the one that was built here. `--thinks`: the user
// needs this time for the question of the browser, and then leaves.

import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { rmSync } from "node:fs";
import { Chrome, profile, PROMPT, sleep, Tab, TestSite, visit, type Address } from "./site.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { rounds: { type: "string", default: "20" }, quiet: { type: "string" }, thinks: { type: "string", default: "0" }, limit: { type: "string" }, site: { type: "string" }, job: { type: "boolean", default: false } } });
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

/** The same on Windows, also for a window on a desktop that nobody sees (a session of ssh). */
const CLOSE_WINDOWS = `using System; using System.Text; using System.Runtime.InteropServices;
public static class W {
	delegate bool F(IntPtr h, IntPtr l);
	[DllImport("user32.dll")] static extern bool EnumWindows(F f, IntPtr l);
	[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
	[DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
	public static void Close(uint pid) {
		EnumWindows((h, l) => {
			uint p; GetWindowThreadProcessId(h, out p);
			var s = new StringBuilder(200); GetClassName(h, s, 200);
			if (p == pid && s.ToString() == "Chrome_WidgetWin_1") PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero);
			return true;
		}, IntPtr.Zero);
	}
}`;

function closeWindow(b: Chrome): void {
	const pid = b.processes().find((p) => p.type === "")!.pid;
	if (process.platform === "win32") return void execFileSync("powershell", ["-NoProfile", "-Command", `Add-Type -TypeDefinition @"\n${CLOSE_WINDOWS}\n"@\n[W]::Close(${pid})`]);
	// The message that a window manager sends for the button in the title bar.
	const ids = execFileSync("xdotool", ["search", "--onlyvisible", "--class", "chrom"], { encoding: "utf8" }).trim().split("\n");
	execFileSync("python3", ["-I", "-c", CLOSE, ...ids]);
}

/** Each end says in the console what the page got for its last save, and when. */
const ENDS = `(() => {
	const m = bunix.session?.machine;
	if (!m || m.told) return;
	m.told = true;
	const now = m.saveNow.bind(m), t0 = performance.now(), say = (...a) => console.log("end " + Math.round(performance.now() - t0) + " " + a.join(" "));
	m.addEventListener("state", () => say("state", m.state));
	for (const t of ["beforeunload", "pagehide"]) addEventListener(t, () => say(t), true);
	m.saveNow = (ms) => { const a = performance.now(), state = m.state, ok = now(ms); say("saveNow", ms, ok ? "saved" : m.written ? "written" : "no", "in", Math.round(performance.now() - a), state); return ok; };
})()`;

/** Wait `ms`. The result: after how many ms the machine stood still, if it does at the end. */
async function wait(t: Tab, ms: number): Promise<number | null> {
	let at: number | null = null;
	for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(50)) {
		const still = await t.p.evaluate("bunix.session.machine?.state === 'parked'");
		at = still ? at ?? Date.now() - t0 : null;
	}
	return at;
}

for (const way of ways) {
	const dir = profile(`again-${way}`), own = values.site ? null : await new TestSite().start(), s: Address = own ?? { url: new URL(values.site!).href }, headless = way !== "window", quiet = Number(values.quiet ?? (way === "kill" ? 8 : 0));
	let b = await Chrome.launch(dir, { headless }), t = await Tab.open(b, s);
	const times: number[] = [], answers: number[] = [], stood: number[] = [], why: Record<string, number> = {};
	let good = 0, asked = 0, silent = 0;
	try {
		await t.make();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.waitFor("bunix.record.state === 'ready' && bunix.record.visits.started > 0");
		// A new Linux has some work of its own at first, and a sudden end in that time costs the running programs. The rounds are about the time after it.
		if (quiet && !values.job) await t.waitFor("bunix.session.machine?.state === 'parked'");
		// A program that only RAM knows.
		if (values.job) await t.must(COUNTER);
		for (let i = 1; i <= rounds; i++) {
			// Only the shell knows X. In the first round the machine was saved already, so the page waits for 4 s of quiet (mem/src/plan.ts), and Linux
			// writes for itself 5 s after a command.
			await t.type(`X=${i * 7}; echo $X >f${i}; echo ok${i}`);
			await t.waitText(new RegExp(`\\nok${i}\\n`));
			const n = values.job ? Number(await t.must("cat /run/count")) : 0, parked = await wait(t, (quiet && i === 1 ? Math.max(quiet, 15) : quiet) * 1000);
			// The end comes in the middle of something, so this visit can lose its memory. The reason is of interest.
			if (quiet && parked === null) console.log(`${way} ${i}: not still after ${quiet} s: ${await t.p.evaluate("JSON.stringify([bunix.session.machine.state, bunix.session.machine.stats, bunix.log.slice(-7)])")}`);
			const before = b.asked, ended = b;
			b.console.length = 0;
			b.thinks = Number(values.thinks);
			await t.p.evaluate(ENDS);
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
				asked += b.asked;
				b = await Chrome.launch(dir, { headless });
			}
			if (way === "tab") t = await Tab.open(b, s);
			else if (way !== "reload") t = await visit(b, s);
			// A visit that starts anew is counted, and the next rounds go on: one loss in ten and nine are not the same.
			const r = await t.mayStartAnew("each visit is counted, and the line at the end is red");
			await t.waitText(PROMPT);
			// From the first moment of the page, so the time in which the test looks for the tab is not in it.
			const from = await t.p.evaluate("performance.timeOrigin") as number, ms = Math.round(Date.now() - from), text = (await t.text()).includes(`ok${i}`);
			await t.type(`echo x$X`);
			const shell = await t.waitText(new RegExp(`\\nx${i * 7}\\n`), 5000).then(() => true, () => false);
			answers.push(Math.round(Date.now() - from));
			const file = (await t.sh(`cat /home/user/f${i}`)).stdout.trim() === String(i * 7), went = shell && (!values.job || Number((await t.sh("cat /run/count || echo -1")).stdout) >= n);
			const ok = r.how === "resumed" && file && went && text && ms <= Number(values.limit ?? 1e9);
			if (ok) good++;
			else {
				console.log(`${way} ${i}: ${r.how} (${r.why?.code} ${r.why?.detail}) in ${ms} ms, file ${file}, program ${went}, text ${text}, the browser asked ${ended.asked - before} times\n   ${[...ended.console.filter((l) => l.startsWith("log: end ")).map((l) => l.slice(9)), ...r.log.slice(-8)].join("\n   ")}`);
				if (ended.asked === before) silent++;
				if (!went && values.job) await t.must(COUNTER);
			}
			if (parked !== null) stood.push(parked);
			times.push(ms);
			why[r.how === "resumed" ? "resumed" : r.why?.code ?? "?"] = (why[r.how === "resumed" ? "resumed" : r.why?.code ?? "?"] ?? 0) + 1;
		}
	} catch (e) {
		console.log(e, JSON.stringify(await t.report().catch(String), null, 1));
	} finally {
		await b.close().catch(() => {});
		await own?.stop();
	}
	times.sort((x, y) => x - y);
	answers.sort((x, y) => x - y);
	stood.sort((x, y) => x - y);
	if (good < rounds) bad++;
	console.log(`${good === rounds ? "PASS" : "FAIL"} ${way}: ${good} of ${rounds} later visits went on, ${times[times.length >> 1]} ms to the prompt (${times[0]} to ${times.at(-1)}), ${answers[answers.length >> 1]} ms to the first answer of the shell (${answers[0]} to ${answers.at(-1)}), ${JSON.stringify(why)}; the browser asked ${asked + b.asked} times${good < rounds ? `, and ${silent} of the ends that lost something came without a question` : ""}${quiet ? `; stood still before the end ${stood.length} times, ${stood[stood.length >> 1]} ms after the last command (${stood[0]} to ${stood.at(-1)})` : ""}`);
	rmSync(dir, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
