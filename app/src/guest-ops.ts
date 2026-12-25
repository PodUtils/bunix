// SPDX-License-Identifier: 0BSD
// What the page asks of the guest around a save and a restore. The guest has
// one program for it (release.ts, GuestAgent; images/web in podos), which is
// the same for each system. This file says when the operations run and what
// must be true after each.
//
//   ready()        after a start: the boot has ended
//   checkpoint()   before a save after which the machine goes on
//   suspend()      before a save after which the machine stops. If it fails,
//                  the guest has undone it, and the machine goes on
//   resume()       after a start from a saved machine. The network of the guest
//                  is always the one from before: each page gives it the same
//                  addresses. A new lease would only write to the disk. The
//                  far ends of its connections went with the page before, and
//                  a program would wait minutes for them: they end at once
//   identity()     once, in a copy of the golden machine. If it fails, nobody
//                  may use the copy
//   stop()         a power off, with a clean disk
//
// The program also stays and tells how the guest uses its memory (`serve`,
// mem/src/agent.ts).

import { CodedError } from "../../mem/src/codes.ts";
import type { GuestAgent } from "./release.ts";

export interface Ran {
	stdout: string;
	stderr: string;
	exitCode: number | null;
}
/** Run a program as the administrator of the guest. */
/** `look`: the page itself asks how Linux is. That is no use of the machine, and its result is worth no save. */
export type Run = (file: string, args: string[], timeout: number, look: boolean) => Promise<Ran>;

export type Op = "ready" | "checkpoint" | "suspend" | "resume" | "identity" | "stop" | "template";

/** The last line of the output. A newer program can say more. */
export interface Answer {
	op: Op;
	ok: boolean;
	ms: number;
	faults: { step: string; code: string; exit?: number }[];
	/** ready: the state of the system, and what really started. */
	state?: string;
	kernel?: string;
	cpus?: number;
	memoryMiB?: number;
	/** resume: so many connections to the outside ended. */
	ended?: number;
}

/** The program has its own limit, and 30 s more to undo a step. A guest that hangs needs this one. */
const MORE_S = 35;

export class GuestOps {
	readonly #agent: GuestAgent;
	readonly #run: Run;

	constructor(agent: GuestAgent, run: Run) {
		this.#agent = agent;
		this.#run = run;
	}

	/** Whether the system has this operation. */
	can(op: Op): boolean {
		return op in this.#agent.limits;
	}

	/** The answer to an operation, also when it reports faults. An operation that the system does not have is done. */
	async #ask(op: Op, options: string[] = []): Promise<Answer> {
		const limit = this.#agent.limits[op];
		if (limit === undefined) return { op, ok: true, ms: 0, faults: [] };
		const r = await this.#run(this.#agent.path, ["--limit", String(limit), ...options, op], (limit + MORE_S) * 1000, op === "resume" || op === "ready");
		try {
			const a = JSON.parse(r.stdout.trimEnd().split("\n").at(-1)!) as Answer;
			if (a.op === op && typeof a.ok === "boolean" && (!a.ok || r.exitCode === 0)) return a;
		} catch {
			// Said below.
		}
		throw new CodedError("guest-silent", `${op}: exit ${r.exitCode}: ${(r.stderr || r.stdout).trim().slice(-300)}`);
	}

	async #must(op: Op, options?: string[]): Promise<Answer> {
		const a = await this.#ask(op, options);
		if (!a.ok) throw new CodedError("guest-refused", `${op}: ${faults(a)}`);
		return a;
	}

	ready(): Promise<Answer> {
		return this.#ask("ready");
	}
	async checkpoint(): Promise<void> {
		await this.#must("checkpoint");
	}
	async suspend(): Promise<void> {
		await this.#must("suspend");
	}
	resume(): Promise<Answer> {
		return this.#must("resume", ["--same-network", ...(this.#agent.abilities?.includes("new-link") ? ["--new-link"] : [])]);
	}
	async identity(mac: string): Promise<void> {
		if (!this.can("identity")) throw new CodedError("guest-refused", "the system cannot give a copy a new identity");
		await this.#must("identity", ["--mac", mac]);
	}
	async stop(): Promise<void> {
		await this.#must("stop");
	}
	/** For the build of the golden machine. */
	async template(): Promise<void> {
		if (!this.can("template")) throw new CodedError("guest-refused", "the system cannot remove its identity");
		await this.#must("template");
	}
}

/** For a report. */
export const faults = (a: Answer): string => a.faults.map((f) => `${f.step} ${f.code}${f.exit === undefined ? "" : ` ${f.exit}`}`).join(", ") || a.state || "no reason";
