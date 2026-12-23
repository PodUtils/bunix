// SPDX-License-Identifier: 0BSD
// The operations of the guest that setup needs: settings, packages, checks.
// It is the same one program as for a save (guest-ops.ts), but these write
// lines while they work: progress as JSON, and what the package manager says.

import { CodedError, type Code } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import type { Note } from "../disks.ts";
import type { GuestAgent } from "../release.ts";
import type { RunEnd, RunOrder } from "../run-lines.ts";

export type SetupOp = "settings" | "install" | "remove" | "check" | "try";
export interface SetupAnswer {
	op: SetupOp;
	ok: boolean;
	ms: number;
	faults: { step: string; code: string; exit?: number }[];
	/** install: NAME=VERSION of each package that was asked for. */
	packages?: string[];
}

/** What a fault of the guest is for the page: "network" passes by itself, "full" needs the user. Any other one is "guest-refused". */
const CODES: Record<string, Code> = { network: "content-offline", full: "disk-full" };

/** A refusal of the guest that names the steps which did not work. */
export class Refusal extends CodedError {
	readonly steps: string[];
	constructor(a: SetupAnswer) {
		super(CODES[a.faults[0]?.code ?? ""] ?? "guest-refused", `${a.op}: ${a.faults.map((x) => `${x.step} ${x.code} ${x.exit ?? ""}`.trim()).join(", ")}`);
		this.steps = a.faults.map((f) => f.step);
	}
}

let count = 0;

export class SetupOps {
	readonly #agent: GuestAgent;
	readonly #machine: () => Machine;
	/** Each line that is no progress and no result. */
	onLine: (line: string) => void = () => {};

	constructor(agent: GuestAgent, machine: () => Machine) {
		this.#agent = agent;
		this.#machine = machine;
	}

	can(op: SetupOp): boolean {
		return op in this.#agent.limits;
	}

	/** Run an operation. `limit` of the system is the longest silence, not the longest time: a large package takes minutes. */
	async run(op: SetupOp, args: string[], on: (part: number) => void = () => {}): Promise<SetupAnswer> {
		const limit = this.#agent.limits[op], m = this.#machine(), id = ++count;
		if (limit === undefined) throw new CodedError("guest-refused", `the system has no operation ${op}`);
		let answer: SetupAnswer | null = null;
		const listen = (e: Event) => {
			const n = (e as CustomEvent<Note>).detail;
			if (n.t !== "line" || n.id !== id) return;
			const x = n.fd === 1 ? json(n.line) : null;
			if (x && typeof x.at === "number" && typeof x.of === "number") on(x.of ? x.at / x.of : 0);
			else if (x && x.op === op && typeof x.ok === "boolean") answer = x as unknown as SetupAnswer;
			else this.onLine(n.line);
		};
		m.addEventListener("note", listen);
		let end: RunEnd;
		try {
			end = await m.ask<RunEnd>("run", { id, file: this.#agent.path, args: ["--limit", String(limit), op, ...args], silence: limit * 1000 } satisfies RunOrder);
		} finally {
			m.removeEventListener("note", listen);
		}
		const a = answer as SetupAnswer | null;
		if (!a) throw new CodedError("guest-silent", end.silent ? `${op}: no word for ${limit} s` : `${op}: exit ${end.code} without a result`);
		// A program that broke or hung after its result has not done its work.
		if (a.ok && (end.silent || end.code !== 0)) throw new CodedError("guest-silent", `${op}: ${end.silent ? `no end for ${limit} s` : `exit ${end.code}`} after a good result`);
		if (a.ok) return a;
		throw new Refusal(a);
	}
}

function json(line: string): Record<string, unknown> | null {
	if (!line.startsWith("{")) return null;
	try {
		return JSON.parse(line) as Record<string, unknown>;
	} catch {
		return null;
	}
}
