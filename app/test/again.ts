// SPDX-License-Identifier: 0BSD
// Later visits. The user types a command, and then the page or the browser
// goes away in one of several ways. The next visit must go on where the user
// was: the same programs, the same text, the file of the last command.
//
//   node test/again.ts [WAY...] [--rounds 20] [--quiet SECONDS] [--limit MS] [--thinks MS] [--timings] [--require-park] [--first-prompt] [--cold-files] [--save-delay MS] [--job] [--site URL]
// `--first-prompt` types the first command without waiting for the release check or the first park.
// `--require-park` checks that the guest stood still before each kill at the specified quiet deadline.
// `--save-delay` holds the frozen guest before its RAM write during a local kill test. The kill deadline stays fixed.
//
//   reload   the page loads again
//   tab      the user closes the tab
//   window   the user closes the window of the browser (needs a display: DISPLAY on Linux)
//   term     the session of the user ends: SIGTERM (Linux)
//   sleep    put the guest to sleep, then kill the browser
//   kill     the browser dies without a word, some seconds after the last command
//
// `kill` is the only way in which the page can do nothing. Then the last save
// counts, and the guest must not have written to its disk after it. So a quiet
// machine stands still after its save. `--job`: a program of the user runs all
// the time. Then the machine cannot stand still, and `kill` gives a start from
// the disk if the program, or the system, has written. `--site`: the page at
// this address, and not the one that was built here.

import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { rmSync } from "node:fs";
import { killAfter } from "../../mem/test/kill-deadline.ts";
import { checkpointSite, checkpointWorker, workerSite } from "../../mem/test/review/checkpoint-site.ts";
import { Chrome, profile, sleep, Tab, TestSite, visit, type Address } from "./site.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { "first-prompt": { type: "boolean" }, "trace-wake": { type: "boolean" }, "require-park": { type: "boolean" }, "cold-files": { type: "boolean" }, "save-delay": { type: "string" }, thinks: { type: "string", default: "0" }, timings: { type: "boolean" }, rounds: { type: "string", default: "20" }, quiet: { type: "string" }, limit: { type: "string" }, site: { type: "string" }, job: { type: "boolean", default: false } } });
const ways = positionals.length ? positionals : ["reload", "tab", "kill"], rounds = Number(values.rounds), COUNTER = "systemd-run -q --unit=counter sh -c 'i=0; while :; do i=$((i+1)); echo $i >/run/count; sleep 1; done'";
const saveDelay = Number(values["save-delay"] ?? 0);
if (!Number.isSafeInteger(saveDelay) || saveDelay < 0) throw new Error("--save-delay requires nonnegative milliseconds");
if (saveDelay && (values.site || ways.some(way => way !== "kill"))) throw new Error("--save-delay requires a local kill test");
const firstPrompt = values["first-prompt"];
const requirePark = values["require-park"];
if (firstPrompt && !requirePark) throw new Error("--first-prompt needs --require-park");
if (requirePark && (ways.some(way => way !== "kill") || values.job || !(Number(values.quiet ?? 8) > 0)
	|| !Number.isFinite(Number(values.quiet ?? 8)) || !Number.isSafeInteger(rounds) || rounds < 1)) {
	throw new Error("--require-park needs kill, a positive quiet interval and rounds, and no running job");
}
const traceWake = values["trace-wake"], wakeWorker = "/tools/wake-source.js";
if (traceWake && (values.site || saveDelay || !values.timings || ways.some(w => w !== "kill"))) {
	throw new Error("--trace-wake needs a local kill test with --timings and ordinary storage");
}
const siteOptions = traceWake ? workerSite("wake-source.ts", wakeWorker) : saveDelay ? checkpointSite(saveDelay) : {};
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
	const ids = execFileSync("xdotool", ["search", "--all", "--onlyvisible", "--pid", String(pid), "--class", "chrom"], { encoding: "utf8" }).trim().split("\n");
	execFileSync("python3", ["-I", "-c", CLOSE, ...ids]);
}

// The callback marks when the machine lock is granted. Its promise covers the whole visit.
async function observe(b: Chrome): Promise<void> {
	if (saveDelay || traceWake) await b.ctx.addInitScript(`globalThis.bunixTest ??= {}; globalThis.bunixTest.machine = { ...globalThis.bunixTest.machine, vmWorker: ${JSON.stringify(traceWake ? wakeWorker : checkpointWorker)} };`);
	if (!values.timings) return;
	await b.ctx.addInitScript(`(() => {
		const locks = navigator.locks, request = locks.request;
		locks.request = function(name, ...args) {
			const callback = args.pop();
			return request.call(this, name, ...args, lock => {
				if (lock && name.startsWith("bunix-machine-")) performance.mark("machine-lock");
				return callback(lock);
			});
		};
		const compile = WebAssembly.compileStreaming;
		WebAssembly.compileStreaming = async function(...args) {
			const start = performance.now();
			try { return await compile.apply(this, args); }
			finally { performance.measure("stream-compile", {start}); }
		};
		if (!globalThis.PerformanceObserver?.supportedEntryTypes.includes("element")) return;
		new PerformanceObserver(list => {
			for (const e of list.getEntries()) {
				const id = e.identifier;
				if (!id?.startsWith("bunix-line-") || !e.renderTime || !e.intersectionRect?.width || !e.intersectionRect.height) continue;
				if (e.element?.textContent.trim() !== id.slice("bunix-line-".length)) continue;
				if (!performance.getEntriesByName(id, "mark").length) performance.mark(id, { startTime: e.renderTime });
			}
		}).observe({ type: "element", buffered: true });
		const watched = new WeakSet();
		const watchRows = rows => {
			if (watched.has(rows)) return;
			watched.add(rows);
			const tag = () => {
				for (const row of rows.children) {
					const text = row.textContent.trim();
					if (!/^ok\\d+$/.test(text)) {
						row.removeAttribute("elementtiming");
						continue;
					}
					const id = "bunix-line-" + text;
					row.setAttribute("elementtiming", id);
					for (const span of row.children) if (span.textContent.trim() === text) span.setAttribute("elementtiming", id);
				}
			};
			new MutationObserver(tag).observe(rows, { childList: true, subtree: true, characterData: true });
			tag();
		};
		new MutationObserver(changes => {
			for (const change of changes) {
				if (change.target instanceof Element && change.target.closest(".xterm-rows")) continue;
				for (const node of change.addedNodes) if (node instanceof Element) {
					if (node.matches(".xterm-rows")) watchRows(node);
					node.querySelectorAll(".xterm-rows").forEach(watchRows);
				}
			}
		}).observe(document, { childList: true, subtree: true });
	})()`);
}

// Evict the closed profile's storage and the static site from the Linux file cache.
function discardFiles(dir: string, site: TestSite): void {
	if (!values["cold-files"]) return;
	const drop = `import os, sys
count = size = 0
for root in sys.argv[1:]:
    for base, dirs, files in os.walk(root):
        for name in files:
            fd = os.open(os.path.join(base, name), os.O_RDONLY)
            try:
                os.fsync(fd)
                os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_DONTNEED)
                count += 1
                size += os.fstat(fd).st_size
            finally:
                os.close(fd)
print(f"File cache discard requested for {count} files, {size} bytes.")`;
	execFileSync("python3", ["-I", "-c", drop, site.dir, ...["File System", "WebStorage", "Cache", "Code Cache", "Service Worker"].map(d => dir + "/Default/" + d)], { stdio: "inherit" });
}
if (values["cold-files"] && values.site) throw new Error("--cold-files needs a local static site");
if (values["cold-files"] && (process.platform !== "linux" || ways.some(w => w !== "kill" && w !== "term" && w !== "sleep"))) {
	throw new Error("--cold-files needs Linux and a closed browser (kill, term or sleep)");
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

/** Use the last available sample. Asking the worker at the deadline could delay the kill. */
async function killVisit(t: Tab, b: Chrome, ms: number): Promise<number | null> {
	const start = performance.now(), quietAt = traceWake ? Date.now() : undefined;
	let parked: number | null = null, sampledAt: number | null = null, killAt = 0;
	let last: { beforeKill: string } | undefined;
	const sample = values.timings ? `(() => {
		const m = bunix.session.machine, s = m.stats;
		return { beforeKill: m.state, saved: s?.saved, fresh: s?.fresh,
			quietSince: s?.quietSince, networkSince: s?.networkSince, busy: s?.busy,
			jobs: s?.jobs?.length ?? s?.jobs, sessions: s?.sessions,
			${traceWake ? 'wake: bunix.log.filter(line => line.includes("wake-source") || line.includes("woke")).slice(-16),' : ''}
			saves: bunix.log.filter(line => line.includes("saved (") || line.includes("save-cancelled")).slice(-4) };
	})()` : "({ beforeKill: bunix.session.machine.state })";
	await killAfter(ms, () => t.p.evaluate<{ beforeKill: string }, void>(sample), value => {
		sampledAt = Math.round(performance.now() - start);
		parked = value.beforeKill === "parked" ? parked ?? sampledAt : null;
		last = value;
	}, () => {
		killAt = Math.round(performance.now() - start);
		b.kill("browser");
	});
	if (values.timings) console.log(JSON.stringify({ ...last, quietAt, sampledAtMs: sampledAt, killAtMs: killAt }));
	return parked;
}

for (const way of ways) {
	const dir = profile(`again-${way}`), own = values.site ? null : await new TestSite(siteOptions).start(), s: Address = own ?? { url: new URL(values.site!).href }, headless = way !== "window", quiet = Number(values.quiet ?? (way === "kill" ? 8 : 0));
	let b = await Chrome.launch(dir, { headless });
	await observe(b);
	let t = await Tab.open(b, s);
	const times: number[] = [], prompts: number[] = [], stood: number[] = [], why: Record<string, number> = {};
	let recovered = 0, good = 0, asked = 0, acknowledged = 0, silent = 0;
	try {
		await t.make();
		await t.waitRunning();
		// A kernel message can follow the login prompt before the first command.
		await t.waitText(/user@[\w-]+:~\$/);
		if (traceWake && !own!.asked.includes(wakeWorker)) throw new Error("the page did not request the wake trace worker");
		if (saveDelay && !own!.asked.includes(checkpointWorker)) throw new Error("the page did not request the delayed checkpoint worker");
		if (firstPrompt) {
			console.log("First prompt", await t.p.evaluate("({ state: bunix.session.machine.state, saved: bunix.session.machine.stats?.saved, release: bunix.record.state })"));
		} else {
			await t.waitFor("bunix.record.state === 'ready' && bunix.record.visits.started > 0");
			if (quiet && !values.job) await t.waitFor("bunix.session.machine?.state === 'parked'");
		}
		// A program that only RAM knows.
		if (values.job) await t.must(COUNTER);
		for (let i = 1; i <= rounds; i++) {
			const id = values.job ? await t.must("systemctl show counter -p InvocationID --value") : "";
			if (values.job && !/^[0-9a-f]{32}$/.test(id)) throw new Error("the counter has no invocation ID");
			const n = values.job ? Number(await t.must("cat /run/count")) : 0;
			if (values.job && !(n > 0)) throw new Error("the counter did not run before close");
			await t.type(`X=${i * 7}; echo $X >f${i}; echo ok${i}`);
			await t.waitText(new RegExp(`\\nok${i}\\n`));
			acknowledged++;
			// Close after the acknowledgement without another command in the guest.
			const ended = b, before = b.asked;
			b.console.length = 0;
			b.thinks = Number(values.thinks);
			// An abrupt kill has no page-end acknowledgement. Start its timer at the reply.
			if (way !== "kill") await t.p.evaluate(ENDS);
			const delay = quiet && i === 1 && !values.timings && !saveDelay && !requirePark ? Math.max(quiet, 15) : quiet;
			const parked = way === "kill" ? await killVisit(t, b, delay * 1000) : await wait(t, delay * 1000);
			if (way === "sleep") await t.p.evaluate("bunix.session.sleep()");
			const closing = performance.now();
			if (way === "reload") await t.p.reload();
			else if (way === "tab") {
				// The browser itself stays.
				await b.ctx.newPage();
				await t.p.close({ runBeforeUnload: true });
				for (const end = Date.now() + 10_000; Date.now() < end && b.ctx.pages().includes(t.p);) await sleep(10);
				if (b.ctx.pages().includes(t.p)) throw new Error("the tab did not close");
			} else {
				if (way === "window") closeWindow(b);
				else if (way === "term") process.kill(b.processes().find((p) => p.type === "")!.pid, "SIGTERM");
				else if (way !== "kill") b.kill("browser");
				await b.gone();
				await b.close().catch(() => {});
				asked += b.asked;
				if (own) discardFiles(dir, own);
				b = await Chrome.launch(dir, { headless });
				await observe(b);
			}
			const tabCloseMs = way === "tab" ? Math.round(performance.now() - closing) : undefined;
			if (way === "tab") t = await Tab.open(b, s);
			else if (way !== "reload") t = await visit(b, s);
			const r = await t.waitRunning();
			// A kernel message can follow the prompt. The new answer below checks the live shell.
			const savedScreen = await t.waitText(/user@[\w-]+:~\$/);
			const promptAtMs = Math.round(await t.p.evaluate<number, void>("performance.now()"));
			await t.p.evaluate(`bunix.session.machine.write("echo visit-$X\\r")`);
			const shell = await t.waitText(new RegExp(`\\nvisit-${i * 7}\\n`), 5000).then(() => true, () => false);
			const ms = Math.round(await t.p.evaluate<number, void>("performance.now()"));
			prompts.push(promptAtMs);
			if (values.timings) {
				const phases = await t.p.evaluate<object, void>(`(() => {
					const r = bunix.session.machine.report;
					return { restoredTextPaintMs: r.how === "resumed" ? performance.getEntriesByName("bunix-line-ok${i}", "mark")[0]?.startTime ?? null : null,
						documentMs: performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd,
						lockAtMs: performance.getEntriesByName('machine-lock').at(-1)?.startTime,
						compileMs: performance.getEntriesByName('stream-compile').map(m => m.duration),
						workerMs: r.ms, openMs: r.openMs, load: r.load };
				})()`);
				console.log(JSON.stringify({ way, round: i, tabCloseMs, promptAtMs, shellAtMs: ms, ...phases }));
			}
			const file = (await t.sh(`cat /home/user/f${i}`)).stdout.trim() === String(i * 7);
			const text = savedScreen.split("\n").some(line => line.trimEnd() === `ok${i}`);
			const went = !values.job || (await t.sh(`test "$(systemctl show counter -p InvocationID --value)" = ${id} && for i in $(seq 30); do read -r count </run/count && test "$count" -gt ${n} && exit 0; sleep .1; done; exit 1`)).exitCode === 0;
			const intact = r.how === "resumed" && file && went && text && shell;
			if (intact) recovered++;
			else if (ended.asked === before) silent++;
			const ok = intact && ms <= Number(values.limit ?? Infinity);
			if (ok) good++;
			else {
				console.log(`${way} ${i}: ${r.how} (${r.why?.code} ${r.why?.detail}) in ${ms} ms, file ${file}, program ${went}, text ${text}, shell ${shell}, dialogs ${ended.asked - before}\n   ${[...ended.console.filter(line => line.startsWith("log: end ")), ...r.log.slice(-8)].join("\n   ")}`);
				if (!went && (await t.sh("systemctl is-active --quiet counter")).exitCode !== 0) await t.must(COUNTER);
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
	prompts.sort((x, y) => x - y);
	stood.sort((x, y) => x - y);
	if (requirePark && stood.length !== rounds) {
		console.log(`FAIL park: ${stood.length}/${rounds} visits parked before the kill`);
		bad++;
	}
	if (good < rounds) bad++;
	const middle = Math.floor(times.length / 2);
	const median = times.length ? (times[middle]! + times[Math.floor((times.length - 1) / 2)]!) / 2 : null;
	console.log(`${good === rounds ? "PASS" : "FAIL"} ${way}: ${recovered}/${rounds} recovered file, program and text, ${good}/${rounds} within ${values.limit ?? "unlimited"} ms, median ${median ?? "unmeasured"} ms (${times[0] ?? "-"} to ${times.at(-1) ?? "-"}), ${JSON.stringify(why)}`);
	if (acknowledged < rounds || times.length < acknowledged) console.log(`${acknowledged} commands acknowledged; ${times.length} return visits reached the live shell check.`);
	if (prompts.length) console.log(`Prompt times in ms: ${prompts.join(", ")}.`);
	console.log(`The browser asked ${asked + b.asked} times. ${silent} measured losses had no question.`);
	if (quiet) console.log(`Parked at close on ${stood.length} visits. Times in ms: ${stood.join(", ")}.`);
	rmSync(dir, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
