// SPDX-License-Identifier: 0BSD
// A target whose commands run in one shell of the host.
import { now } from "../lib/host.mjs";
import { Group } from "../lib/system.mjs";

/**
 * The agent is one shell that starts one shell for each command, as the
 * terminal server of the guest does. It sends the exit code first, so that the
 * time does not contain the copy of the output. dir is a directory for the
 * output of the command.
 */
export const agent = (dir) => `while IFS= read -r c; do
sh -c "$c" </dev/null >${dir}/.o 2>${dir}/.e
echo "@X $?"; cat ${dir}/.o; echo "@E"; cat ${dir}/.e; echo "@Z"
done`;

export class Shell {
	constructor(spec, env) {
		Object.assign(this, { spec, env, distro: spec.distro });
	}

	/** Start the agent: argv is a program that reads commands from its input. */
	async startShell(argv, { root = false, env } = {}) {
		this.group = new Group(this.env.profile, { root });
		this.text = "";
		this.waiters = [];
		this.ended = false;
		await this.group.start(argv, { stdio: ["pipe", "pipe", "inherit"], env });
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
}
