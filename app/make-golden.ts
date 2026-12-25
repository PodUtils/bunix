// SPDX-License-Identifier: 0BSD
// Make the golden machine: start the machine of the site once in a real
// browser, remove its identity (podos, web/image, `web-snapshot
// golden`), save it, and put its memory and its disk into one file. build.sh
// calls this.
//
// It does this two times. The first golden machine starts as a user starts
// it, and the guest then says which pages of which files that needed. The
// second one has these pages in its memory. So a first visit gets them in the
// one download, compressed, and not in many reads of the image, which bring
// four times as much.

import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { constants, gzipSync } from "node:zlib";
import type { GoldenHead } from "./src/golden.ts";
import { Chrome, need, sleep } from "./test/chrome.ts";
import { faults, GuestOps } from "./src/guest-ops.ts";
import { canBeGolden, packages, type Package } from "./systems.ts";
import { Tab, TestSite, type Report } from "./test/site.ts";

/** A golden machine is in TRIAL until a copy of it was good. Then it goes to the place where pack.ts finds it in each later build. */
const work = need("WORK"), TRIAL = join(work, "golden-trial");
process.env.TEST_WORK ??= work;

/** The files that a start reads, at most. More of them: something ran that a start does not need, and each new user would load its files too. */
const MOST_FILES: Record<string, number> = { debian: 175 };
/**
 * The daily work of Linux comes some seconds after its boot, and a golden machine brings the time since its boot with it. So on a slow PC that work
 * came just after the start of each new user, and its files got into the golden machine. This waits for its end, before the machine is saved.
 */
const DAILY = "guest-maintenance", DAILY_ENDS = `systemctl cat ${DAILY}.timer >/dev/null 2>&1 || exit 0
i=0; while [ "$(systemctl show ${DAILY}.service -p ExecMainExitTimestampMonotonic --value)" = 0 ]; do i=$((i+1)); [ $i -lt 240 ] || { echo "it did not end in two minutes"; exit 1; }; sleep 0.5; done`;

/** This run gave no golden machine that is good enough. */
class Refused extends Error {}

class Maker {
	readonly p: Package;
	readonly dir: string;
	/** Seconds since the boot of Linux, when it was saved. A copy goes on from there. */
	#savedAt = 0;
	constructor(p: Package) {
		this.p = p;
		this.dir = join(TRIAL, p.id);
	}

	readonly s = new TestSite({
		first: (req, res, path) => {
			if (path === "/tools/golden-worker.js") {
				res.writeHead(200, { "content-type": "text/javascript", "cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "same-origin" });
				return !!res.end(readFileSync(join(work, "tools/golden-worker.js")));
			}
			const m = /^\/put\/(disk|memory|head)$/.exec(path);
			if (!m || req.method !== "POST") return false;
			const parts: Buffer[] = [];
			req.on("data", (b: Buffer) => parts.push(b)).on("end", () => {
				appendFileSync(join(this.dir, m[1]!), Buffer.concat(parts));
				res.writeHead(200).end();
			});
			return true;
		},
	});

	/** The guest program of the system, as the page calls it. */
	#guest(t: Tab): GuestOps {
		return new GuestOps(this.p.system.agent, (file, args, timeout) => t.exec(file, args, "root", timeout));
	}

	async #check(t: Tab, what: string, script?: string): Promise<void> {
		const r = script ? await t.sh(script, "root", 300_000) : null;
		if (r && r.exitCode !== 0) throw new Refused(`${what}: ${(r.stdout + r.stderr).trim()}`);
	}

	/** Start the machine in a new browser, and do something with it. */
	async #with<T>(hooks: object, fn: (t: Tab, r: Report) => Promise<T>): Promise<T> {
		const profile = join(work, "golden-profile");
		rmSync(profile, { recursive: true, force: true });
		await this.s.start();
		const b = await Chrome.launch(profile);
		try {
			const t = await Tab.open(b, this.s, `globalThis.bunixTest = ${JSON.stringify(hooks)}`);
			await t.waitView("setup");
			await t.p.evaluate(`void bunix.first(${JSON.stringify(this.p.id)})`);
			const r = await t.waitRunning(300_000).catch((e: Error) => {
				// The guest could not make a copy its own.
				throw /guest-refused|guest-silent/.test(e.message) ? new Refused(e.message) : e;
			});
			await t.waitText(/[$#%] ?$/, 300_000);
			return await fn(t, r);
		} catch (e) {
			console.error(b.console.slice(-20).join("\n"));
			throw e;
		} finally {
			await b.close();
			await this.s.stop();
		}
	}

	/**
	 * Start a copy as a new user does. The result is the pages that it reads
	 * from the click to the prompt, and the bytes of the image that they cost.
	 */
	trial(): Promise<{ list: string[]; bytes: number }> {
		this.s.forget();
		return this.#with({ session: { background: false, auto: false } }, async (t, r) => {
			if (r.how !== "source") throw new Error(`the golden machine is not used: ${r.log.join("\n")}`);
			const state = await this.#guest(t).ready();
			if (!state.ok) throw new Refused(`a copy: ${faults(state)}`);
			await this.#check(t, "a copy", this.p.build.copy);
			// The network and the services that a login starts.
			await sleep(4000);
			const bytes = [...this.s.sent].filter(([p]) => p.startsWith(`/c/${this.s.release.systems[this.p.id]!.image}/`)).reduce((n, [, b]) => n + b, 0);
			const began = Number((await t.sh(`systemctl show ${DAILY}.service -p ExecMainStartTimestampMonotonic --value 2>/dev/null || echo 0`)).stdout) / 1e6;
			if (began > this.#savedAt) throw new Refused(`the daily work of Linux ran in the trial, ${(began - this.#savedAt).toFixed(1)} s after its start`);
			const list = this.p.build.cached ? (await t.must(this.p.build.cached, "root", 600_000)).split("\n").filter(Boolean) : [];
			return { list, bytes };
		});
	}

	/** Make golden.bin. `warm` are the pages to have in memory. */
	async make(warm: string[]): Promise<void> {
		rmSync(this.dir, { recursive: true, force: true });
		mkdirSync(this.dir, { recursive: true });
		await this.#with({ session: { cold: true, background: false, auto: false } }, async (t) => {
			const g = this.#guest(t), whole = async (when: string) => {
				const r = await g.ready();
				if (!r.ok) throw new Refused(`${when}: ${faults(r)}`);
			};
			await whole("after the start");
			await this.#check(t, "the daily work", DAILY_ENDS);
			await g.template();
			// Each new user gets the state of this moment: a unit that failed now is failed for all of them.
			await whole("after the operation template");
			await this.#check(t, "the template", this.p.build.after);
			if (this.p.build.warm) await t.must(`sh /dev/fd/3 3<<'SCRIPT_' <<'LIST_'\n${this.p.build.warm}\nSCRIPT_\n${warm.join("\n")}\nLIST_`, "root", 600_000);
			this.#savedAt = Number(await t.must("cut -d' ' -f1 /proc/uptime"));
			console.log(`make-golden: saved ${this.#savedAt} s after the boot of Linux`);
			await t.p.evaluate("bunix.session.machine.freeze({ keepCaches: true }).then(() => bunix.session.machine.release()).then(() => bunix.session.end())");
			const ok = await t.p.evaluate(async ([runtime, machine]) => {
				const codec = await (await fetch(`c/${runtime}/codec.wasm`)).arrayBuffer(), w = new Worker("/tools/golden-worker.js", { type: "module" });
				return new Promise<string>((resolve) => {
					w.onmessage = (e) => resolve(e.data as string);
					w.onerror = (e) => resolve(e.message);
					w.postMessage({ codec, to: `${location.origin}/put`, machine });
				});
			}, [this.s.release.systems[this.p.id]!.runtime, await t.p.evaluate("bunix.record.id") as string]);
			if (ok !== "ok") throw new Error(ok);
		});
		this.#join();
	}

	#join(): void {
		const head = JSON.parse(readFileSync(join(this.dir, "head"), "utf8")) as GoldenHead;
		if (statSync(join(this.dir, "disk")).size !== head.disk.bytes) throw new Error("the disk is not complete");
		const raw = readFileSync(join(this.dir, "memory")), packed = gzipSync(raw, { level: constants.Z_BEST_COMPRESSION });
		const json = Buffer.from(JSON.stringify(head)), first = Buffer.alloc(12);
		first.write("BXGOLD2\n", "latin1");
		first.writeUInt32LE(json.length, 8);
		writeFileSync(join(this.dir, "golden.bin"), Buffer.concat([first, json, readFileSync(join(this.dir, "disk")), packed]));
		writeFileSync(join(this.dir, "golden.json"), JSON.stringify({ kernel: head.meta.kernelId, abi: head.meta.abi, image: head.image, memoryMiB: head.meta.memoryBytes / 1048576, disk: head.disk.bytes }));
		for (const f of ["disk", "memory", "head"]) rmSync(join(this.dir, f));
		const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
		console.log(`make-golden: memory ${mb(raw.length)}, packed ${mb(packed.length)}, disk ${mb(head.disk.bytes)}`);
	}
}

const site = (env: NodeJS.ProcessEnv = { GOLDEN_TRIAL: TRIAL }) => execFileSync(process.execPath, [join(import.meta.dirname, "pack.ts")], { stdio: "inherit", env: { ...process.env, ...env } }), mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
rmSync(TRIAL, { recursive: true, force: true });
for (const p of packages()) {
	// A system that cannot give a copy a new identity boots cold.
	if (!canBeGolden(p)) continue;
	console.log(`make-golden: ${p.id}`);
	// A run whose system has a failed unit is thrown away. More than some of them is a fault of the image.
	for (let i = 1; ; i++) try {
		await golden(new Maker(p));
		break;
	} catch (e) {
		if (!(e instanceof Refused) || i === 5) {
			// No later build takes this one.
			rmSync(TRIAL, { recursive: true, force: true });
			site({});
			throw e;
		}
		console.log(`make-golden: run ${i} is refused: ${e.message.replace(/\s+/g, " ")}`);
	}
}

async function golden(m: Maker): Promise<void> {
	await m.make([]);
	site();
	if (m.p.build.cached && m.p.build.warm) {
		const { list, bytes } = await m.trial(), files = new Set(list.map((l) => l.split(" ")[0])).size, most = MOST_FILES[m.p.id] ?? Infinity;
		console.log(`make-golden: a start reads ${mb(bytes)} of the image, for ${mb(list.reduce((n, l) => n + Number(l.split(" ")[2]), 0) * 4096)} in ${files} files`);
		if (files > most) throw new Refused(`a start reads ${files} files, more than ${most}`);
		await m.make(list);
		site();
	}
	const after = await m.trial(), j = join(m.dir, "golden.json");
	writeFileSync(j, JSON.stringify({ ...JSON.parse(readFileSync(j, "utf8")), needs: after.bytes }));
	console.log(`make-golden: now a start reads ${mb(after.bytes)} of the image`);
	mkdirSync(join(work, "golden"), { recursive: true });
	rmSync(join(work, "golden", m.p.id), { recursive: true, force: true });
	renameSync(m.dir, join(work, "golden", m.p.id));
}
