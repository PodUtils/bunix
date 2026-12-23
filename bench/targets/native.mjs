// SPDX-License-Identifier: 0BSD
// The same distribution on the host, as a container: a root file system in its
// own namespaces, and in the control group of the profile. Two systems:
//
//   native  programs of the host CPU: the best that is possible
//   qemu    arm64 programs with qemu-user: the same machine code as in the
//           guest, on the kernel of the host. It is the fair comparison for an
//           emulated CPU, and the yardstick of podvm.
//
// Both use the kernel of the host. They are not virtual machines. Both need a
// Linux host.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256File } from "../lib/host.mjs";
import { Group, copyCold, remove } from "../lib/system.mjs";
import { type } from "../page/typing.mjs";
import { Shell, agent } from "./shell.mjs";

const ENTER = fileURLToPath(new URL("../tools/enter.sh", import.meta.url));

export class Native extends Shell {
	constructor(spec, env, { arch = "x86_64", qemu = "-" } = {}) {
		super(spec, env);
		Object.assign(this, { arch, qemu });
		if (process.platform !== "linux") throw new Error(`${spec.name} needs a Linux host`);
	}

	get root() {
		return join(this.env.work, "rootfs", `${this.distro}-${this.arch}`);
	}

	async identify() {
		this.ids = { root: readFileSync(`${this.root}.done`, "utf8").trim() };
		if (this.qemu !== "-") this.ids.qemu = await sha256File(this.qemu);
		return this.ids;
	}

	async openPrepared() {
		mkdirSync(this.env.runDir, { recursive: true });
		this.dir = join(this.env.runDir, "root");
		await copyCold(this.root, this.dir, { root: true });
		await this.startShell(["sh", ENTER, this.dir, this.qemu, "-", "/bin/sh", "-c", agent("/run")], { root: true });
	}

	/** script(1) makes the terminal. There is no screen, so show() does nothing. */
	async type(file, args, keys) {
		const start = performance.now();
		const g = new Group(this.env.profile, { root: true });
		const line = `stty cols 120 rows 40; TERM=xterm-256color LC_ALL=C.UTF-8 exec ${[file, ...args].join(" ")}`;
		await g.start(["sh", ENTER, this.dir, this.qemu, "-", "script", "-qec", line, "/dev/null"], { stdio: ["pipe", "pipe", "inherit"] });
		const terminal = { send: async (t) => g.child.stdin.write(t), listen: (f) => g.child.stdout.on("data", f), show: async () => {}, screen: "none" };
		return type(terminal, { ...keys, start }, g.exited).finally(() => g.stop(0));
	}

	async shutdown() {
		this.group.child.stdin.end();
		this.left = await this.group.stop(5000);
		await remove(this.dir, { root: true });
		return "end";
	}

	async close() {
		if (!this.group) return;
		await this.group.stop(0);
		await remove(this.dir, { root: true });
	}
}

export class Qemu extends Native {
	constructor(spec, env) {
		super(spec, env, { arch: "aarch64", qemu: join(env.work, "qemu-aarch64") });
	}
}
