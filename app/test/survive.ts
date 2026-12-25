// SPDX-License-Identifier: 0BSD
// Files and packages survive the end of the tab. Each round starts the
// machine as a user does, checks all that earlier rounds were told is safe,
// writes more, and then the tab ends in the middle of the work:
//
//   node test/survive.ts close|tab|browser [ROUNDS] [SEED]
//
//   close     the user closes the tab, and then the browser
//   tab       the process of the page dies
//   browser   all processes of the browser die
//
// After each end e2fsck looks at the disk. `PLANT=lie` makes the test tell
// itself that data is safe which is not: it must then fail.

import assert from "node:assert/strict";
import { createReadStream, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { rng } from "../../mem/test/util.ts";
import { fsck, readFile, Tools } from "./fsck.ts";
import { Chrome, profile, sleep, Tab, TestSite } from "./site.ts";
import { need } from "./chrome.ts";

const how = process.argv[2] as "close" | "tab" | "browser", rounds = Number(process.argv[3] ?? 20), seed = Number(process.argv[4] ?? 1), r = rng(seed);
if (!["close", "tab", "browser"].includes(how)) process.exit(64);
const plant = process.env.PLANT ?? "", debs = need("DEBS"), names = JSON.parse(readFileSync(join(debs, "names.json"), "utf8")) as string[];
const tools = new Tools(), dir = profile(`survive-${how}${plant}`), image = `${dir}.img`;
const s: TestSite = await new TestSite({
	first(req, res, path): boolean {
		if (path === "/config.json") return !!res.writeHead(200, { "content-type": "application/json", "cross-origin-resource-policy": "same-origin" }).end(JSON.stringify({ hosts: { "packages.test": `${s.url}debs` } }));
		if (path.startsWith("/debs/")) {
			const f = join(debs, path.slice(6));
			if (!existsSync(f) || path.includes("..")) return !!res.writeHead(404, { "cross-origin-resource-policy": "same-origin" }).end();
			res.writeHead(200, { "cross-origin-resource-policy": "same-origin", "content-type": "application/octet-stream" });
			return !!createReadStream(f).pipe(res);
		}
		return tools.first(req, res, path);
	},
}).start();

const count: Record<string, number> = {}, tally = (k: string) => (count[k] = (count[k] ?? 0) + 1);
/** What the guest said is on the disk: files by their hash, packages, and the last line of the log. */
const files = new Map<string, string>(), packages = new Set<string>();
let line = 0, machineId = "", slept = false;
const ready: Record<string, number[]> = {};

/** Runs all the time and writes with fsync. The log has no gap, and RAM and disk have the same number. */
const WRITER = `cd /home/user; n=$(tail -n1 log 2>/dev/null); n=\${n:-0}; mkdir -p /run/w
while :; do n=$((n+1)); echo $n | dd of=log oflag=append conv=notrunc,fsync status=none; echo $n >/run/w/n; sleep 0.05; done`;
const CHECK = `cd /home/user; touch log; awk 'NR!=$1{print "gap at " NR; exit 1}' log && echo "log $(tail -n1 log)"; cat /run/w/n 2>/dev/null | sed 's/^/ram /'; cat /etc/machine-id; dpkg --audit; dpkg -l | awk '$1=="ii"{print "pkg " $2}'; for f in f/*; do [ -e "$f" ] && sha256sum "$f"; done; true`;

let b = await Chrome.launch(dir);
try {
	for (let i = 0; i <= rounds; i++) {
		const t = await Tab.open(b, s);
		if (i === 0) {
			await t.waitView("setup");
			await t.p.evaluate("void bunix.first()");
		}
		const rep = await t.waitRunning();
		tally(`${rep.how}`);
		(ready[rep.how!] ??= []).push(Math.round(rep.readyMs));
		if (slept) assert.equal(rep.how, "resumed", `round ${i}: a machine that slept starts again: ${rep.why?.code}`);
		const c = await t.sh(CHECK);
		assert.equal(c.exitCode, 0, `${c.stdout}\n${c.stderr}`);
		const has = c.stdout.split("\n"), log = Number(/^log (\d+)$/m.exec(c.stdout)?.[1] ?? 0);
		assert.ok(!/gap at/.test(c.stdout), c.stdout.slice(0, 300));
		assert.ok(log >= line, `round ${i}: line ${line} was on the disk, now there is ${log}`);
		for (const [name, sum] of files) assert.ok(has.includes(`${sum}  f/${name}`), `round ${i}: the file ${name} is lost or wrong`);
		for (const p of packages) assert.ok(has.some((l) => l === `pkg ${p}` || l.startsWith(`pkg ${p}:`)), `round ${i}: the package ${p} is not installed`);
		const id = /^[0-9a-f]{32}$/m.exec(c.stdout)?.[0];
		machineId ||= id ?? "";
		assert.equal(id, machineId, "the machine has another identity");
		const ram = /^ram (\d+)$/m.exec(c.stdout)?.[1];
		if (rep.how === "resumed" && ram) assert.ok(Math.abs(Number(ram) - log) <= 3, `round ${i}: RAM has line ${ram}, the disk has ${log}`);
		assert.equal((await t.sh("systemctl is-system-running --wait")).stdout.trim(), "running", (await t.sh("systemctl --failed --no-legend; journalctl -b -p err --no-pager | tail -5")).stdout);
		if (i === rounds) break;

		// New work: a file, and each second round a package.
		if (!/^ram/m.test(c.stdout)) await t.must(`cat >/run/w.sh <<'E'\n${WRITER}\nE\nsystemd-run -q --unit=writer --uid=user --runtime-directory=w sh /run/w.sh 2>/dev/null || systemd-run -q --unit=writer sh /run/w.sh`);
		const name = `n${i}`, sum = await t.must(`mkdir -p /home/user/f && cd /home/user/f && head -c $((RANDOM * 60 + 1000)) /dev/urandom >${name} && sync ${name} && sync . && sha256sum <${name} | cut -d' ' -f1`);
		files.set(name, sum);
		if (i % 2 === 0 && names[i / 2]) {
			const p = names[i / 2]!;
			await t.must(`[ -e /etc/apt/sources.list.d/t.list ] || echo 'deb [trusted=yes] http://packages.test/ ./' >/etc/apt/sources.list.d/t.list
				apt-get -q -o Dir::Etc::sourcelist=/etc/apt/sources.list.d/t.list -o Dir::Etc::sourceparts=- update && DEBIAN_FRONTEND=noninteractive apt-get -y -q install ${p} && sync`);
			packages.add(p);
		}
		line = Number(await t.must("tail -n1 /home/user/log 2>/dev/null || echo 0"));
		if (plant === "lie") line += 100_000;
		// Then the end comes at a random moment of some work of the page.
		const x = r();
		slept = false;
		if (x < 0.2) {
			// The machine sleeps: it must go on with the same programs.
			await t.p.evaluate("bunix.session.sleep()");
			slept = true;
		} else if (x < 0.35) void t.p.evaluate("void bunix.session.keep().catch(() => {})").catch(() => {});
		else if (x < 0.45) void t.p.evaluate("void bunix.session.machine.compact().catch(() => {})").catch(() => {});
		else if (x < 0.6) await t.p.evaluate("bunix.session.keep().catch(() => {})").catch(() => {});
		else void t.sh("cp -r /usr/share/doc /home/user/doc.tmp; rm -rf /home/user/doc.tmp").catch(() => {});
		await sleep(r() * 1500);
		if (how === "close") {
			await t.p.close();
			await b.close();
			b = await Chrome.launch(dir);
		} else {
			b.kill(how);
			if (how === "browser") {
				await b.gone();
				await b.close();
				b = await Chrome.launch(dir);
			} else {
				await sleep(200);
				await t.p.close().catch(() => {});
			}
		}
		const f = await fsck(b, s, tools, image);
		assert.ok(f, "there is no disk");
		tally(f.replay ? "journal replayed, then clean" : "clean");
		// The raw image has the file, also without the machine.
		if (process.platform === "linux") assert.ok(readFile(image, `/home/user/f/${name}`).length > 0, `${name} is not in the raw image`);
		if (i % 5 === 4) console.log(`# ${how}: ${i + 1} rounds, line ${line}, ${JSON.stringify(count)}`);
	}
	const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];
	console.log(`PASS survive ${how}: ${rounds} ends, seed ${seed}, ${files.size} files, ${packages.size} packages, line ${line}, ${JSON.stringify(count)}, ms to the machine ${JSON.stringify(Object.fromEntries(Object.entries(ready).map(([k, v]) => [k, median(v)])))}`);
	rmSync(dir, { recursive: true, force: true });
	rmSync(image, { force: true });
} catch (e) {
	console.log(`FAIL survive ${how} (seed ${seed}): ${(e as Error).stack}`);
	console.log(JSON.stringify(count), b.console.slice(-15).join("\n"));
	const p = b.ctx.pages().at(-1);
	if (p) console.log(JSON.stringify(await new Tab(p, s).report().catch(String), null, 1));
	process.exitCode = 1;
} finally {
	await b.close();
	await s.stop();
}
