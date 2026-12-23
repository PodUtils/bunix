// SPDX-License-Identifier: 0BSD
// One run: one new boot of one target, and one sample of each check.
import { readFileSync } from "node:fs";
import { CHECKS } from "../checks/index.mjs";
import { SETTLE_MS, blank } from "../checks/resources.mjs";
import { now, sha256, sleep } from "./host.mjs";
import { watch } from "./system.mjs";

/** The flushes that reached the loop device of the slow disk, or null. */
function diskFlushes() {
	const dev = process.env.BENCH_SLOW_LOOP;
	return dev ? Number(readFileSync(`/sys/block/${dev}/stat`, "utf8").trim().split(/\s+/)[15]) : null;
}

class Context {
	constructor(target, options) {
		Object.assign(this, { target, options, work: target.spec.work, samples: [], log: options.log });
	}
	diskFlushes = diskFlushes;
	/** --jobs can name a part of the jobs of a long check. */
	wants = (job) => !this.options.jobs || this.options.jobs.includes(job);

	/** Copy a file of the harness into the target. The SDK takes a command of 64 KiB at most. */
	async put(file, path) {
		const text = readFileSync(file).toString("base64");
		await this.exec(`: >${path}`);
		for (let i = 0; i < text.length; i += 48_000) await this.exec(`printf %s '${text.slice(i, i + 48_000)}' | base64 -d >>${path}`);
	}

	async exec(cmd) {
		const r = await this.target.exec(cmd);
		if (r.exit !== 0) throw new Error(`exit ${r.exit}: ${cmd}\n${r.stderr.slice(-500)}`);
		return r;
	}

	/** Start to measure the noise; the result is a function that ends it. */
	async watch() {
		const stop = await watch(this.options.profile.cpus, () => this.target.cpuUs?.() ?? 0);
		return async () => ({ ...(await stop()), ...this.target.fakeNoise?.() });
	}

	/** Time one command. A sample with a false output never enters the statistics. */
	async timed(id, cmd, { unit = "ms", value = (ms) => ms, verify, out = (s) => s, check, extra, timeoutMs, self = false } = {}) {
		// A target can leave out checks that have no meaning for it.
		if (this.target.only && !this.target.only.includes(id)) return;
		const stop = await this.watch();
		const r = await this.target.exec(cmd, timeoutMs);
		const noise = await stop();
		const sample = { id, group: this.group, unit, value: value(r.ms), ms: r.ms, hostMs: r.hostMs, exit: r.exit, noise };
		if (extra) Object.assign(sample, extra(r.ms));
		let text = out(r.stdout);
		let unread;
		if (r.exit === 0 && verify) {
			// A result that cannot be read is a false output, not a fault of the
			// harness. On the native system it must not become the reference.
			const v = await this.target.exec(verify, timeoutMs);
			text += v.stdout;
			if (v.exit !== 0) unread = `the result is false: exit ${v.exit}: ${v.stdout.slice(-200)}${v.stderr.slice(-300)}`;
		}
		sample.output = sha256(text);
		const key = `${this.target.distro}/${id}/${this.work}`;
		const { reference, references } = this.options;
		if (r.exit !== 0) sample.failed = `exit ${r.exit}: ${r.stderr.slice(-300)}`;
		else if (unread) sample.failed = unread;
		else if (check && !check(text)) sample.failed = `false output: ${text.slice(0, 300)}`;
		// self: the check itself knows the answer.
		else if (self) sample.self = text.slice(0, 300);
		else if (reference) references[key] = sample.output;
		else if (!references[key]) sample.failed = "no output of the native system to compare with";
		else if (references[key] !== sample.output) sample.failed = `the output differs from native: ${text.slice(0, 300)}`;
		this.#keep(sample);
	}

	async record(id, fields) {
		this.#keep({ id, group: this.group, ...fields });
	}

	#keep(sample) {
		const { stealMax } = this.options;
		if (sample.noise?.steal > stealMax) sample.discarded = `steal ${(sample.noise.steal * 100).toFixed(1)}%`;
		this.samples.push(sample);
		this.log(`  ${sample.id.padEnd(18)} ${sample.value?.toFixed(1).padStart(10)} ${sample.unit}${sample.discarded ? `  (discarded: ${sample.discarded})` : ""}${sample.failed ? `  FAILED: ${sample.failed}` : ""}`);
	}
}

/** The first and the second visit: an empty profile, then the same profile again. */
async function visits(target, c, name) {
	c.group = name;
	for (const id of ["boot-first-visit", "boot-second-visit"]) {
		await (id === "boot-first-visit" ? target.openEmpty() : target.reopen());
		await sleep(1000);
		const stop = await watch(c.options.profile.cpus, () => target.cpuUs?.() ?? 0);
		const b = await target.boot();
		const noise = await stop();
		// A build can load more after the prompt, for example packs.
		await sleep(5000);
		await c.record(id, { unit: "ms", value: b.ms, hostMs: b.hostMs, marks: b.marks, downloadBytes: b.downloadBytes, downloadAll: target.sentBytes?.(), noise, limits: await target.limits?.() });
		await target.shutdown();
	}
}

/**
 * Run the named checks one time. The result has the samples and the state of
 * the target; an error of the target is a result too, and never disappears.
 */
export async function runOnce(target, names, options) {
	const c = new Context(target, options);
	const result = { started: new Date().toISOString(), checks: names, samples: c.samples };
	const t0 = now();
	const useful = names.filter((n) => !(CHECKS[n].browserOnly && !target.openEmpty) && (target.checks?.includes(n) ?? true));
	try {
		const boot = useful.find((n) => CHECKS[n].visits);
		if (boot) await visits(target, c, boot);
		const inside = useful.filter((n) => CHECKS[n].run && !CHECKS[n].ownBoot);
		if (inside.length) {
			await target.openPrepared?.();
			result.browser = target.browser && { version: target.browser.version, v8: target.browser.v8, flags: target.browser.flags };
			if (target.browser && inside.some((n) => CHECKS[n].needsBlank)) c.blank = await blank(target, inside.includes("idle"));
			result.boot = await target.boot();
			if (result.boot.ms) await c.record("boot-prepared", { unit: "ms", value: result.boot.ms, hostMs: result.boot.hostMs });
			for (const n of inside) {
				c.group = n;
				await CHECKS[n].run(c);
			}
			result.guest = await target.guestStats?.().catch(() => null);
			try {
				target.checkGuest?.(result.guest);
			} catch (e) {
				// The target was not what its name says: no sample of this run counts.
				for (const s of c.samples) s.failed ??= e.message;
				throw e;
			}
			result.end = await target.stats();
			await target.shutdown?.();
			if (target.left) result.leftProcesses = target.left;
		}
		for (const n of useful.filter((x) => CHECKS[x].ownBoot)) {
			c.group = n;
			await target.openPrepared?.();
			const start = now();
			await target.boot();
			await CHECKS[n].run(c, start);
			await target.shutdown?.();
		}
	} catch (e) {
		result.error = e.message;
		result.console = await Promise.race([target.browser?.page.evaluate("bench.console()", 3000).catch(() => null), sleep(3500)]).catch(() => null);
		c.log(`  ERROR ${e.message}`);
		result.groupAtError = await Promise.resolve().then(() => target.limits?.()).catch(() => null);
		await target.close?.({ kill: true }).catch((x) => (result.closeError = x.message));
	}
	result.seconds = (now() - t0) / 1000;
	return result;
}
export { SETTLE_MS };
