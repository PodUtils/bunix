// SPDX-License-Identifier: 0BSD
// Memory of the whole browser at fixed points of one session, minus the same
// browser on about:blank. Each step checks what the guest printed.
//   node bench/memory.ts <name> <page?query> [steps]
// Steps: boot, search, usr, tmpfs, jit, idle, compact, suspend, second (a second visit).
// USR_SUM and TMP_SUM are the expected cksums, from the files that the image was
// made of: all files of /usr, and the first 300 MB of three copies of them.

import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { Browser, PeakSampler, WORK, type Page } from "../test/browser.ts";
import { serve } from "../test/serve.ts";

const [name = "ours", target = "index.html?mem=512", list = "boot,usr,tmpfs,idle,compact,usr,second"] = process.argv.slice(2);
const steps = list.split(",");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const round = (x: number) => Math.round(x * 10) / 10;
const s = await serve(Number(process.env.PORT ?? 0), { "/": process.env.OUT!, "/img/": process.env.IMG! });
const profile = `bench-${name}`;
if (!process.env.KEEP) rmSync(`${WORK}/${profile}`, { recursive: true, force: true });
const limitMiB = Number(process.env.LIMIT_MIB ?? 0);

let b = await Browser.launch(profile, { limitMiB });
let page: Page = b.ctx.pages()[0]!;
let floor = 0, floorAnon = 0, floorRssAnon = 0;
const searchCounts: string[] = [];

const exec = async (script: string) => {
	const r = await page.evaluate((c) => (window as never as { machine: { exec(s: string): Promise<{ stdout: string; stderr: string; exitCode: number | null; error?: string }> } }).machine.exec(c), script);
	if (r.error) throw new Error(r.error);
	assert.equal(r.exitCode, 0, r.stderr);
	return r;
};

async function settled(): Promise<{ pss: number; anon: number; rssAnon: number }> {
	await sleep(3000);
	const a: { pss: number; anon: number; rssAnon: number }[] = [];
	for (let i = 0; i < 5; i++) {
		a.push(b.mem());
		await sleep(300);
	}
	const mid = (k: "pss" | "anon" | "rssAnon") => a.map((x) => x[k]).sort((x, y) => x - y)[2]!;
	return { pss: mid("pss"), anon: mid("anon"), rssAnon: mid("rssAnon") };
}

async function record(step: string, ms: number, peakAnon: number, extra: object = {}): Promise<void> {
	const m = await settled();
	const guest = (await exec("free -m | tail -2")).stdout.trim().split("\n").map((l) => l.split(/\s+/).slice(1, 4).join("/")).join(" swap ");
	// Report scope charges and summed process values. Each has a separate blank baseline.
	const row = { name, step, rssAnon: round(m.rssAnon - floorRssAnon), anon: round(m.anon - floorAnon), pss: round(m.pss - floor), peak: round(peakAnon - floorAnon), ms: Math.round(ms), guest, ...extra };
	console.log(JSON.stringify(row));
	if (process.env.RESULTS) appendFileSync(process.env.RESULTS, `${JSON.stringify(row)}\n`);
}

async function load(): Promise<number> {
	const t0 = performance.now();
	await page.goto(`http://127.0.0.1:${s.port}/${target}`);
	await page.waitForFunction("window.failed || (window.machine && window.machine.state === 'running')", null, { timeout: 90_000, polling: 20 });
	assert.equal(await page.evaluate("window.failed"), undefined);
	assert.equal((await exec("echo ok-$((6*7))")).stdout.trim(), "ok-42");
	return performance.now() - t0;
}

/** The files of /usr that are in the image. The SDK's init adds some of its own, which are left out. */
const FILES = "cd / && find /usr -xdev -type f | grep -v -e kw -e /usr/local/ -e licenses/unkernel | LC_ALL=C sort | tr '\\n' '\\0' | xargs -0 cat";

const work: Record<string, () => Promise<object | void>> = {
	async search() {
		const search = 'grep -rlF "Copyright" /usr/share /usr/lib | wc -l; find /usr -type f -size +100k | wc -l; find /usr -name "*.py" | wc -l';
		const times = [], counts = [];
		for (let run = 0; run < 2; run++) {
			const start = performance.now();
			counts.push((await exec(search)).stdout.trim());
			times.push(Math.round(performance.now() - start));
		}
		assert.match(counts[0]!, /^\d+\s+\d+\s+\d+$/);
		assert.equal(counts[0], counts[1]);
		searchCounts.push(counts[0]!);
		return { firstMs: times[0], secondMs: times[1], counts: counts[0] };
	},
	async usr() {
		const r = await exec(`${FILES} | cksum`);
		if (process.env.USR_SUM) assert.equal(r.stdout.trim(), process.env.USR_SUM);
		return { sum: r.stdout.trim() };
	},
	async tmpfs() {
		// 300 MB of real file contents, not zeros, so that zram has work to do.
		const r = await exec(`mkdir -p /mnt/t && mount -t tmpfs -o size=320M none /mnt/t && (for i in 1 2 3; do ${FILES}; done) 2>/dev/null | head -c 300000000 >/mnt/t/f; cksum </mnt/t/f; stat -c %s /mnt/t/f; rm /mnt/t/f; umount /mnt/t`);
		assert.match(r.stdout, /^\d+ 300000000\n300000000\n$/, r.stdout + r.stderr);
		if (process.env.TMP_SUM) assert.equal(r.stdout.split("\n")[0], process.env.TMP_SUM);
		return { sum: r.stdout.split("\n")[0] };
	},
	/** Many programs with much code, for the size of the translator's code cache. */
	async jit() {
		const r = await exec("cd /usr/bin && for i in 1 2 3; do cat perl bash dpkg | gzip -c | gunzip | sha256sum; perl -e 'my %h; $h{$_ % 1000} .= chr(65 + $_ % 26) for 1..200000; my $s = join q(), map { $h{$_} } sort keys %h; print length($s), qq(\\n)'; find /usr/share -type f | sort -r | sed 's/a/b/g' | awk '{n += length($0)} END {print n}'; dpkg-query -W | md5sum; done | sort | uniq -c");
		assert.equal(r.stdout.trim().split("\n").filter((l) => /^\s*3 /.test(l)).length, 4, r.stdout + r.stderr);
	},
	async idle() {
		await sleep(60_000);
	},
	async compact() {
		const c = JSON.parse(await page.evaluate("machine.compact().then((c) => JSON.stringify(c))")) as { ms: number; freeze: { bytes: number; ms: number; parkMs: number }; boot: { ms: number; load: { ms: number } } };
		return { pause: Math.round(c.ms), fileMiB: round(c.freeze.bytes / 1048576), saveMs: Math.round(c.freeze.ms), parkMs: Math.round(c.freeze.parkMs), bootMs: Math.round(c.boot.ms), loadMs: Math.round(c.boot.load.ms) };
	},
};

try {
	await page.goto("about:blank");
	await sleep(3000);
	({ pss: floor, anon: floorAnon, rssAnon: floorRssAnon } = await settled());
	console.log(`# floor ${round(floor)} MiB PSS, ${round(floorAnon)} MiB cgroup anonymous, ${round(floorRssAnon)} MiB summed RssAnon`);
	for (const step of steps) {
		if (step === "second") {
			await b.close();
			b = await Browser.launch(profile, { limitMiB });
			page = b.ctx.pages()[0]!;
			s.hits.clear();
		}
		const pk = new PeakSampler(b), t0 = performance.now();
		if (step === "boot" || step === "second") {
			const ms = await load(), img = [...s.hits].find(([k]) => k.endsWith(".erofs"))?.[1];
			await record(step, ms, pk.stop(), { imageRequests: img?.n ?? 0, imageMiB: round((img?.bytes ?? 0) / 1048576), how: await page.evaluate("window.machine.report && window.machine.report.how") });
			continue;
		}
		if (step === "suspend") {
			await page.evaluate("machine.suspend().then(() => 0)");
			const ms = performance.now() - t0, m = await settled();
			const row = { name, step, rssAnon: round(m.rssAnon - floorRssAnon), anon: round(m.anon - floorAnon), pss: round(m.pss - floor), peak: round(pk.stop() - floorAnon), ms: Math.round(ms) };
			console.log(JSON.stringify(row));
			if (process.env.RESULTS) appendFileSync(process.env.RESULTS, `${JSON.stringify(row)}\n`);
			const resumePeak = new PeakSampler(b), t1 = performance.now();
			await page.evaluate("machine.resume().then(() => 0)");
			assert.equal((await exec("echo ok-$((6*7))")).stdout.trim(), "ok-42");
			await record("resume", performance.now() - t1, resumePeak.stop());
			continue;
		}
		const extra = (await work[step]!()) ?? {};
		await record(step, performance.now() - t0, pk.stop(), extra);
	}
	// The independent scan reads the same files. Run it after the last memory sample.
	if (searchCounts.length) {
		const verify = readFileSync(new URL("../../bench/tools/work/count.py", import.meta.url), "utf8");
		const expected = (await exec(`python3 - <<'PYTHON'\n${verify}\nPYTHON`)).stdout.trim();
		for (const counts of searchCounts) assert.equal(counts, expected);
	}
} catch (e) {
	console.log(e);
	console.log(String(await page.evaluate("JSON.stringify(window.events || []).slice(-1500) + String(window.text).slice(-300)").catch(String)));
	process.exitCode = 1;
} finally {
	await b.close();
	await s.close();
}
