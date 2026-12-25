// SPDX-License-Identifier: 0BSD
// Talks to the program of the guest that stays (`serve`, images/web in
// podos). It answers each line with one line of JSON, and a question starts
// no program and takes no memory in the guest.

import type { KernelInstance } from "unkernel-sdk/core/instance.ts";
import { CodedError } from "./codes.ts";

/** The SDK's pipe process, as far as this file uses it. */
export interface PipeProcess {
	readonly stdin: WritableStream<Uint8Array | string>;
	readonly stdout: ReadableStream<Uint8Array>;
	kill(signal?: number | string): unknown;
}

/** Bytes. */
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

export class GuestAgent {
	#w: WritableStreamDefaultWriter<Uint8Array | string>;
	#r: ReadableStreamDefaultReader<Uint8Array>;
	#buf = "";
	#tail: Promise<unknown> = Promise.resolve();
	#dec = new TextDecoder();
	#noJobs = false;

	constructor(p: PipeProcess) {
		this.#w = p.stdin.getWriter();
		this.#r = p.stdout.getReader();
	}

	/** Ask one question. The answers come in the order of the questions. */
	ask(line: string): Promise<Record<string, unknown>> {
		const run = async () => {
			await this.#w.write(`${line}\n`);
			for (;;) {
				const end = this.#buf.indexOf("\n");
				if (end >= 0) {
					const out = this.#buf.slice(0, end);
					this.#buf = this.#buf.slice(end + 1);
					const a = JSON.parse(out) as Record<string, unknown>;
					if (a.ok === false) throw new CodedError("guest-refused", line);
					return a;
				}
				const { done, value } = await this.#r.read();
				if (done) throw new CodedError("guest-silent", "the program of the guest ended");
				this.#buf += this.#dec.decode(value, { stream: true });
			}
		};
		const p = this.#tail.then(run);
		this.#tail = p.catch(() => {});
		return p;
	}

	async mem(): Promise<GuestMem> {
		return await this.ask("m") as unknown as GuestMem;
	}

	/** Drop the clean page cache. */
	async dropCaches(): Promise<void> {
		await this.ask("d");
	}

	/** The programs that are stopped (Ctrl-Z, SIGSTOP) or that a debugger holds, as "name[pid]". */
	async stopped(): Promise<string[]> {
		const { stopped } = await this.ask("s") as { stopped: { pid: number; name: string }[] };
		return stopped.map((p) => `${p.name}[${p.pid}]`);
	}

	/**
	 * What the user runs and must not stop: a build, a download, a program with
	 * a timer. Not in the list: what waits for the user, and the services of the
	 * image. Null: this guest cannot say it.
	 */
	async jobs(): Promise<string[] | null> {
		if (this.#noJobs) return null;
		try {
			const { jobs } = await this.ask("j") as { jobs: { pid: number; name: string; why: string }[] };
			return jobs.map((p) => `${p.name}[${p.pid}] ${p.why}`);
		} catch (e) {
			if ((e as CodedError).code !== "guest-refused") throw e;
			this.#noJobs = true;
			return null;
		}
	}

	/** Set the wall clock of the guest. False: this guest cannot do it so. */
	async clock(ms: number): Promise<boolean> {
		return await this.ask(`c ${Math.round(ms)}`).then(() => true, (e: CodedError) => {
			if (e.code === "guest-refused") return false;
			throw e;
		});
	}

	/** Resolves when no question is on its way. */
	idle(): Promise<unknown> {
		return this.#tail;
	}

	stop(): void {
		void this.#w.close().catch(() => {});
		void this.#r.cancel().catch(() => {});
	}
}

/** Stop waiting when the caller cancels. A late guest reply can still drain in order. */
export async function waitGuest<T>(read: () => Promise<T>, signal?: AbortSignal, ms?: number): Promise<T | undefined> {
	signal?.throwIfAborted();
	let timer: ReturnType<typeof setTimeout> | number | undefined;
	let cancel: (() => void) | undefined;
	const limit = new Promise<undefined>((resolve, reject) => {
		if (ms !== undefined) timer = setTimeout(resolve, ms);
		if (signal) {
			cancel = () => reject(signal.reason);
			signal.addEventListener("abort", cancel, { once: true });
		}
	});
	try {
		const result = await Promise.race([limit, read()]);
		signal?.throwIfAborted();
		return result;
	} finally {
		clearTimeout(timer);
		if (cancel) signal!.removeEventListener("abort", cancel);
	}
}

/** Check the guest before asking a kernel without stopped-task support to save. */
export async function stoppedTasks(agent: GuestAgent | null, kernel: Pick<KernelInstance, "exec">, signal?: AbortSignal): Promise<string[]> {
	signal?.throwIfAborted();
	const helper = agent?.stopped();
	if (helper) {
		const reply = await waitGuest(() => helper.catch(() => undefined), signal, 100);
		if (reply !== undefined) return reply;
	}
	const cancel = new AbortController();
	const limit = AbortSignal.any([cancel.signal, AbortSignal.timeout(5000), ...(signal ? [signal] : [])]);
	try {
		return (await waitGuest(() => {
			const ps = readThreads(kernel, limit);
			// A helper can finish while ps starts. Either successful scan is enough.
			return helper ? Promise.any([ps, helper]) : ps;
		}, limit))!;
	} catch {
		signal?.throwIfAborted();
		throw new CodedError("guest-silent", "could not check for stopped guest threads");
	} finally {
		cancel.abort();
	}
}

async function readThreads(kernel: Pick<KernelInstance, "exec">, signal: AbortSignal): Promise<string[]> {
	const r = await kernel.exec("/usr/bin/ps", ["-eLo", "tid=,state=,comm="], { user: "root", signal });
	if (r.exitCode !== 0 || !/^\s*\d+\s+\S\s+/m.test(r.stdout)) throw new Error("no thread list");
	return [...r.stdout.matchAll(/^[ \t]*(\d+)[ \t]+[Tt][ \t]+(.+)$/gm)].map(m => `${m[2]}[${m[1]}]`);
}

/** The wall clock of the guest is behind by the time that it stood still. */
export async function setGuestClock(agent: GuestAgent | null, kernel: Pick<KernelInstance, "exec">): Promise<void> {
	const late = new Promise<false>((r) => setTimeout(r, 1000, false));
	if (await Promise.race([agent?.clock(Date.now()).catch(() => false), late])) return;
	await kernel.exec("/bin/date", ["-u", "-s", `@${(Date.now() / 1000).toFixed(3)}`], { user: "root", timeout: 5000 });
}
