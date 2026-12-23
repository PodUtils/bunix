// SPDX-License-Identifier: 0BSD
// Reads the guest's memory counters. A shell loop in the guest answers each
// line with /proc/meminfo; it uses only builtins, so a sample starts no
// program and allocates nothing.

/** The SDK's pipe process, as far as this file uses it. */
export interface PipeProcess {
	readonly stdin: WritableStream<Uint8Array | string>;
	readonly stdout: ReadableStream<Uint8Array>;
	kill(signal?: number | string): unknown;
}

/** Bytes, from /proc/meminfo. */
export interface GuestMem {
	total: number;
	free: number;
	available: number;
	/** Page cache and buffers, without shared memory (tmpfs). */
	cached: number;
	shmem: number;
	swapTotal: number;
	swapFree: number;
}

/** For a Linux guest. Another system gives its own (VmConfig.agent), which answers the same lines. */
export const LINUX_AGENT = `while read c a; do
case $c in
m) while read -r l; do echo "$l"; done </proc/meminfo; echo .;;
d) echo 1 >/proc/sys/vm/drop_caches; echo .;;
s) for f in /proc/[0-9]*/stat; do read -r l <$f && case \${l##*) } in [Tt]*) echo "$l";; esac; done; echo .;;
esac; done 2>/dev/null`;

export class GuestAgent {
	#p: PipeProcess;
	#w: WritableStreamDefaultWriter<Uint8Array | string>;
	#r: ReadableStreamDefaultReader<Uint8Array>;
	#buf = "";
	#tail: Promise<unknown> = Promise.resolve();
	#dec = new TextDecoder();

	constructor(p: PipeProcess) {
		this.#p = p;
		this.#w = p.stdin.getWriter();
		this.#r = p.stdout.getReader();
	}

	static async start(spawn: (file: string, args: string[], opts: { pty: false; user: string }) => Promise<PipeProcess>, script = LINUX_AGENT): Promise<GuestAgent> {
		return new GuestAgent(await spawn("/bin/sh", ["-c", script], { pty: false, user: "root" }));
	}

	#ask(cmd: string): Promise<string> {
		const run = async () => {
			await this.#w.write(`${cmd}\n`);
			for (;;) {
				const end = this.#buf.indexOf(".\n");
				if (end >= 0) {
					const out = this.#buf.slice(0, end);
					this.#buf = this.#buf.slice(end + 2);
					return out;
				}
				const { done, value } = await this.#r.read();
				if (done) throw new Error("the guest agent ended");
				this.#buf += this.#dec.decode(value, { stream: true });
			}
		};
		const p = this.#tail.then(run);
		this.#tail = p.catch(() => {});
		return p;
	}

	async mem(): Promise<GuestMem> {
		return parseMeminfo(await this.#ask("m"));
	}

	/** Drop the clean page cache. */
	async dropCaches(): Promise<void> {
		await this.#ask("d");
	}

	/** The programs that are stopped (Ctrl-Z, SIGSTOP) or that a debugger holds, as "name[pid]". */
	async stopped(): Promise<string[]> {
		return parseStopped(await this.#ask("s"));
	}

	stop(): void {
		void this.#w.close().catch(() => {});
		void this.#r.cancel().catch(() => {});
	}
}

export function parseStopped(text: string): string[] {
	return [...text.matchAll(/^(\d+) \((.*)\) [Tt] /gm)].map((m) => `${m[2]}[${m[1]}]`);
}

export function parseMeminfo(text: string): GuestMem {
	const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0) * 1024;
	const shmem = kb("Shmem");
	return {
		total: kb("MemTotal"), free: kb("MemFree"), available: kb("MemAvailable"),
		cached: Math.max(0, kb("Buffers") + kb("Cached") - shmem), shmem,
		swapTotal: kb("SwapTotal"), swapFree: kb("SwapFree"),
	};
}
