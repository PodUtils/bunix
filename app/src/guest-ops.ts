// SPDX-License-Identifier: 0BSD
// What the page asks of the guest around a save and a restore. The system has
// a script for each operation (release.ts, Contract); this file says when they
// run and what must be true after each.
//
//   before()     before each save. If it fails, the machine is not saved, and
//                it goes on as if nothing was
//   after()      after a save that the machine went on from, or a save that
//                did not work. It writes nothing to the disk, so the save
//                stays good
//   restored()   after a start from a saved machine in a new page
//   identity()   once, in a copy of the golden machine. If it fails, nobody
//                may use the copy

import { CodedError } from "../../mem/src/codes.ts";
import type { Contract } from "./release.ts";

export interface Ran {
	stdout: string;
	stderr: string;
	exitCode: number | null;
}
/** Run a program as the administrator of the guest. */
export type Run = (file: string, args: string[]) => Promise<Ran>;

export class GuestOps {
	readonly #contract: Contract;
	readonly #run: Run;
	readonly #log: (line: string) => void;

	constructor(contract: Contract, run: Run, log: (line: string) => void = () => {}) {
		if (contract.version !== 1) throw new CodedError("protocol", `contract ${contract.version}`);
		this.#contract = contract;
		this.#run = run;
		this.#log = log;
	}

	/** Run an operation. One that the system does not have is done. `set`: variables of the script. */
	async #must(op: keyof Contract["ops"], set: Record<string, string> = {}): Promise<string> {
		const script = this.#contract.ops[op], [file, ...args] = this.#contract.shell;
		if (!script) return "";
		const vars = Object.entries(set).map(([k, v]) => {
			if (!/^[\w:.-]*$/.test(v)) throw new CodedError("guest-refused", `bad value of ${k}`);
			return `${k}=${v}\n`;
		}).join("");
		const r = await this.#run(file!, [...args, vars + script]);
		if (r.exitCode === 0) return r.stdout;
		throw new CodedError("guest-refused", `${op}: exit ${r.exitCode}: ${r.stderr.trim().slice(-300)}`);
	}

	async #may(op: keyof Contract["ops"]): Promise<void> {
		await this.#must(op).catch((e) => this.#log((e as Error).message));
	}

	async before(): Promise<void> {
		try {
			await this.#must("before");
		} catch (e) {
			await this.after();
			throw e;
		}
	}

	after(): Promise<void> {
		return this.#may("after");
	}

	restored(): Promise<void> {
		return this.#may("restored");
	}

	async identity(mac: string): Promise<void> {
		if (!this.#contract.ops.identity) throw new CodedError("guest-refused", "the system cannot give a copy a new identity");
		await this.#must("identity", { MAC: mac });
	}

	async off(): Promise<void> {
		await this.#must("off");
	}
	async restart(): Promise<void> {
		await this.#must("restart");
	}

	/** What really started, in the words of the guest. */
	async about(): Promise<{ kernel: string; cpus: number; memoryMiB: number }> {
		const [kernel = "", cpus, memoryMiB] = (await this.#must("about")).split("\n");
		return { kernel, cpus: Number(cpus), memoryMiB: Number(memoryMiB) };
	}
}
