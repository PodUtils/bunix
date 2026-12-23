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
import { now, sha256File } from "../lib/host.mjs";
import { Group, copyCold, remove } from "../lib/system.mjs";

const ENTER = fileURLToPath(new URL("../tools/enter.sh", import.meta.url));
/**
 * The agent is one shell that starts one shell for each command, as the
 * terminal server of the guest does. It sends the exit code first, so that the
 * time does not contain the copy of the output.
 */
const AGENT = `while IFS= read -r c; do
sh -c "$c" </dev/null >/run/.o 2>/run/.e
echo "@X $?"; cat /run/.o; echo "@E"; cat /run/.e; echo "@Z"
done`;

export class Native {
	constructor(spec, env, { arch = "x86_64", qemu = "-" } = {}) {
		Object.assign(this, { spec, env, arch, qemu });
		this.distro = spec.distro;
	}

	get root() {
		return join(this.env.work, "rootfs", `${this.distro}-${this.arch}`);
	}

	async identify() {
		this.ids = { root: readFileSync(`${this.root}.done`, "utf8").trim() };
		if (this.qemu !== "-") this.ids.qemu = await sha256File(this.qemu);
		return this.ids;
	}

	async prepare() {} // tools/setup.sh made the root

	async openPrepared() {
		mkdirSync(this.env.runDir, { recursive: true });
		this.dir = join(this.env.runDir, "root");
		await copyCold(this.root, this.dir, { root: true });
		this.group = new Group(this.env.profile, { root: true });
		this.text = "";
		this.waiters = [];
		this.ended = false;
		await this.group.start(["sh", ENTER, this.dir, this.qemu, "-", "/bin/sh", "-c", AGENT], { stdio: ["pipe", "pipe", "inherit"] });
		this.group.child.stdout.on("data", (b) => {
			this.text += b;
			this.waiters.forEach((f) => f());
		});
		this.group.exited.then(() => {
			this.ended = true;
			this.waiters.forEach((f) => f());
		});
	}

	async boot() {
		const r = await this.exec("echo ok-$((6*7))");
		if (r.stdout !== "ok-42\n") throw new Error(`the first command gave ${JSON.stringify(r)}`);
		return { ms: null, cpus: this.env.profile.cpus?.length ?? null };
	}

	#until(pattern, timeoutMs) {
		return new Promise((ok, bad) => {
			let timer;
			const end = (f, v) => {
				clearTimeout(timer);
				this.waiters = this.waiters.filter((w) => w !== look);
				f(v);
			};
			const look = () => {
				const at = now();
				const m = pattern.exec(this.text);
				if (m) end(ok, { m, at });
				else if (this.ended) end(bad, new Error(`the shell of ${this.spec.name} ended`));
			};
			timer = setTimeout(() => end(bad, new Error(`no answer in ${timeoutMs} ms`)), timeoutMs);
			this.waiters.push(look);
			look();
		});
	}

	async exec(cmd, timeoutMs = 240_000) {
		if (cmd.includes("\n")) throw new Error("a command has one line");
		this.text = "";
		const t0 = now();
		this.group.child.stdin.write(`cd /; ${cmd}\n`);
		const { m, at } = await this.#until(/^@X (\d+)\n/, timeoutMs);
		await this.#until(/@Z\n$/, 30_000);
		const body = this.text.slice(m[0].length, -"@Z\n".length);
		const cut = body.lastIndexOf("@E\n");
		return { ms: at - t0, hostMs: at - t0, exit: Number(m[1]), stdout: body.slice(0, cut), stderr: body.slice(cut + 3) };
	}

	stats = () => this.group.usage();
	cpuUs = () => this.group?.cpuUs() ?? 0;
	limits = () => this.group?.limits();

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
