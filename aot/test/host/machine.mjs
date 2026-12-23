// SPDX-License-Identifier: 0BSD
// A machine of the system tests: the functions that the checks use, on top
// of the port of a host (node.mjs, chromium.mjs).

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Machine {
	constructor(host, options, port) {
		this.host = host;
		this.options = options;
		this.port = port;
	}

	/** Start a machine; options as `start` of the host. */
	static async start(host, options = {}) {
		if (options.disk && !options.restore && !(await host.hasDisk(options.disk))) await host.makeDisk(options.disk);
		const t = performance.now();
		const m = new Machine(host, options, await host.start(options));
		m.started = t;
		return m;
	}

	/** Run a shell script as root (or as `user`); never throws for its exit code. */
	async sh(script, o = {}) {
		const r = await this.port.exec("bash", ["-c", script], { user: o.user ?? "root", timeout: o.timeout ?? 120000 });
		return { ...r, out: r.out.trim(), err: r.err.trim(), ok: r.code === 0 };
	}

	/** The output of a script that must work. */
	async must(script, o) {
		const r = await this.sh(script, o);
		if (!r.ok) throw new Error(`exit ${r.code ?? r.signal} of: ${script.trim().slice(0, 200)}\n${(r.err || r.out).slice(-800)}`);
		return r.out;
	}

	/** Wait for the end of the boot; the state of systemd. */
	async booted(timeout = 300000) {
		const end = performance.now() + timeout;
		for (;;) {
			// The session server starts with multi-user.target.
			const r = await this.sh("systemctl is-system-running --wait", { timeout }).catch(() => null);
			if (r && r.out && r.out !== "starting" && r.out !== "initializing") {
				this.ready_ms = Math.round(performance.now() - this.started);
				return r.out;
			}
			if (performance.now() > end) return `timeout; the end of the console:\n${(await this.port.console()).slice(-1500)}`;
			await sleep(200);
		}
	}

	/** Wait until the script succeeds; false after `timeout` ms. */
	async until(script, timeout = 30000, o = {}) {
		const end = performance.now() + timeout;
		while (performance.now() < end) {
			if ((await this.sh(script, o)).ok) return true;
			await sleep(250);
		}
		return false;
	}

	/** Power the guest off and wait for its end. */
	async powerOff() {
		await this.sh("systemctl poweroff --no-block").catch(() => {});
		const kind = await this.port.exited(90000);
		if (!kind) { await this.port.kill(); throw new Error("no power off in 90 s"); }
		return kind;
	}

	/** A new machine on the same disk, after a power off (or a kill). */
	async again(options = {}) { return Machine.start(this.host, { ...this.options, restore: undefined, ...options }); }

	kill() { return this.port.kill(); }
	snapshot(name, o) { return this.port.snapshot(name, o); }
	console() { return this.port.console(); }
}

/** The collected results of one check. */
export class Results {
	constructor() { this.rows = []; }

	add(state, name, detail = "") {
		this.rows.push({ state, name, detail: String(detail).slice(0, 1200) });
		return state === "pass";
	}

	/** `cond` must hold. */
	ok(name, cond, detail) { return this.add(cond ? "pass" : "fail", name, cond ? "" : detail); }

	/**
	 * A feature that this kernel does not have. `works` is the result of the
	 * same test as for each other feature: true gives a pass, false gives
	 * "limit" with the reason. The report lists each limit.
	 */
	limit(name, works, reason) { return this.add(works ? "pass" : "limit", name, works ? "" : reason); }

	info(name, detail) { this.add("info", name, detail); }

	get state() {
		if (this.rows.some((r) => r.state === "fail")) return "fail";
		return this.rows.some((r) => r.state === "limit") ? "limit" : "pass";
	}
}
