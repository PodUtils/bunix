// SPDX-License-Identifier: 0BSD
// "Add or remove programs" in a Linux that is ready and runs. The user ticks
// programs as in setup, and the package manager of the running Linux does the
// rest. What is to do is in the record of the machine before the work
// begins, so a cut work goes on at the next visit.

import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import type { MachineRecord } from "../machines.ts";
import type { Feature, System } from "../release.ts";
import { closure } from "./catalog.ts";
import { SetupOps } from "./guest.ts";
import { patiently, type Asks } from "./patient.ts";

/** The change of a machine that is on its way. */
export interface Change {
	add: string[];
	remove: string[];
}

/** From the features that are in to those that the user wants: what goes first, and what comes, each after what it needs. */
export function planChange(all: Record<string, Feature>, has: string[], wants: string[]): Change {
	const want = closure(all, wants);
	// What needs another one goes before it.
	return { add: want.filter((id) => !has.includes(id)), remove: has.filter((id) => Object.hasOwn(all, id) && !want.includes(id)).reverse() };
}

/** The packages to remove with a feature: another feature that stays can need one of them. */
export const packagesOnlyOf = (all: Record<string, Feature>, id: string, stay: string[]): string[] => {
	const used = new Set(stay.filter((x) => x !== id).flatMap((x) => all[x]?.packages ?? []));
	return all[id]!.packages.filter((p) => !used.has(p));
};

export interface ChangeOptions {
	system: System;
	record: () => MachineRecord;
	machine: () => Machine | null;
	/** Change the record. It is on the drive when this resolves. */
	set: (x: Partial<MachineRecord>) => Promise<void>;
	view: Asks & {
		/** Work number `n` of `of`, on this feature. */
		step(id: string, what: "add" | "remove" | "test", n: number, of: number): void;
		part(done: number): void;
		line(s: string): void;
	};
	stop: AbortSignal;
	pause: (ms: number, stop: AbortSignal) => Promise<void>;
	/** For the tests. */
	ops?: Pick<SetupOps, "can" | "run">;
}

function operations({ system, machine, view }: ChangeOptions): SetupOps {
	const ops = new SetupOps(system.agent, () => {
		const m = machine();
		if (!m) throw new CodedError("guest-ended", "Linux does not run");
		return m;
	});
	ops.onLine = view.line;
	return ops;
}

/** Whether this Linux has the operations and programs for a change. */
export const canChange = (p: System): boolean => ["install", "remove"].every((op) => op in p.agent.limits) && Object.keys(p.features ?? {}).length > 0;

/** The result is the features that could not be added, and those that are in and failed their test. */
export async function runChange(o: ChangeOptions, change: Change): Promise<{ left: string[]; failed: string[] }> {
	const { system, view, stop, pause } = o, all = system.features ?? {}, left: string[] = [], failed: string[] = [], of = change.add.length + change.remove.length;
	const ops = o.ops ?? operations(o), has = () => o.record().features ?? [];
	const patient = <T>(what: string, fn: () => Promise<T>, id: string, tested = false) => patiently({ view, stop, pause, what, tested }, () => {
		stop.throwIfAborted();
		return fn();
	}, id);
	const keep = (x: Partial<MachineRecord>) => {
		stop.throwIfAborted();
		return o.set(x);
	};
	await keep({ change });
	let n = 0;
	const show = (id: string, what: "add" | "remove" | "test") => view.step(id, what, n, of), part = (p: number) => view.part((n - 1 + p) / of);
	for (const id of change.remove) {
		n++;
		const installed = has();
		if (!installed.includes(id)) continue;
		// A program whose removal failed can still need this one.
		if (installed.some((other) => other !== id && closure(all, [other]).includes(id))) continue;
		show(id, "remove");
		const packages = packagesOnlyOf(all, id, installed);
		if (packages.length && !(await patient("remove", async () => (await ops.run("remove", packages, part), true), id))) continue;
		await keep({ features: has().filter((x) => x !== id) });
	}
	for (const id of change.add) {
		n++;
		if (has().includes(id)) continue;
		const f = all[id];
		// What it needs could not be added, or the release does not have it any more.
		if (!f || f.needs.some((x) => left.includes(x))) {
			left.push(id);
			continue;
		}
		show(id, "add");
		if (f.packages.length && !(await patient("install", () => ops.run("install", f.packages, part), id))) {
			left.push(id);
			continue;
		}
		await keep({ features: [...has(), id] });
		show(id, "test");
		if (f.check?.length && ops.can("try") && !(await patient("try", () => ops.run("try", f.check!), id, true))) failed.push(id);
	}
	await keep({ change: undefined });
	view.part(1);
	return { left, failed };
}
