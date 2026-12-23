// SPDX-License-Identifier: 0BSD
// Windows programs on a Windows host, for the few checks where the same program
// exists. tools/setup.sh builds coremark and speedtest1 from the same source,
// with the same compiler and flags. sha256sum and gzip are the GNU programs of
// Git for Windows: the same source family as Debian, and not BusyBox, which
// Alpine has. The shell and its process start belong to MSYS, not to Linux, so
// nothing else is comparable, and the harness records nothing else.
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sha256File } from "../lib/host.mjs";
import { dropCache, remove } from "../lib/system.mjs";
import { Shell, agent } from "./shell.mjs";

const GIT = process.env.BENCH_GIT ?? "C:/Program Files/Git";

export class Windows extends Shell {
	checks = ["memory", "coremark", "shell", "sqlite"];
	only = ["coremark", "sha256sum", "gzip", "sqlite"];

	constructor(spec, env) {
		super(spec, env);
		this.bin = join(env.work, "bin/windows");
		this.inputs = join(env.work, "inputs");
	}

	async identify() {
		this.ids = {};
		for (const f of ["coremark.exe", "speedtest1.exe"]) this.ids[f] = await sha256File(join(this.bin, f));
		for (const f of ["sha256sum.exe", "gzip.exe"]) this.ids[f] = await sha256File(join(GIT, "usr/bin", f));
		return this.ids;
	}

	async openPrepared() {
		this.dir = join(this.env.runDir, "native");
		await remove(this.dir);
		mkdirSync(join(this.dir, "tmp"), { recursive: true });
		mkdirSync(join(this.dir, "tree"));
		for (const f of readdirSync(this.bin)) copyFileSync(join(this.bin, f), join(this.dir, f));
		for (const f of ["lines.txt", "data.txt", "zip.txt"]) copyFileSync(join(this.inputs, f), join(this.dir, f));
		await dropCache(this.dir);
		this.unix = this.dir.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
		const env = { PATH: `${join(GIT, "usr/bin")};${process.env.PATH}`, LC_ALL: "C", MSYSTEM: "MSYS" };
		await this.startShell([join(GIT, "usr/bin/sh.exe"), "-c", agent(`${this.unix}/tmp`)], { env });
	}

	/** Text of Windows programs has CR at the end of a line, and sha256sum writes "*-". */
	async exec(cmd, timeoutMs) {
		const r = await super.exec(cmd.replaceAll("/root/bench", this.unix).replaceAll("/tmp/", `${this.unix}/tmp/`), timeoutMs);
		return { ...r, stdout: r.stdout.replaceAll("\r\n", "\n").replace(/^([0-9a-f]{64}) \*-$/gm, "$1  -") };
	}

	async shutdown() {
		this.group.child.stdin.end();
		this.left = await this.group.stop(5000);
		await remove(this.dir);
		return "end";
	}

	async close() {
		if (!this.group) return;
		await this.group.stop(0);
		await remove(this.dir);
	}
}
