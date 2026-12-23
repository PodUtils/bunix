// SPDX-License-Identifier: 0BSD
// "Add or remove programs" in a Linux that is ready and runs. The record
// keeps the work that is left when the user closes the tab.

import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import type { MachineRecord } from "../machines.ts";
import type { Feature, System } from "../release.ts";
import { closure } from "./catalog.ts";
import { SetupOps } from "./guest.ts";
import { patiently, type Asks } from "./patient.ts";

/** The change that is still on its way, and the results to show at the end. */
export interface Change {
	add: string[];
	remove: string[];
	testing?: string;
	left?: string[];
	failed?: string[];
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
	const { system, view, stop, pause } = o, all = system.features ?? {}, left = [...change.left ?? []], failed = [...change.failed ?? []];
	const ops = o.ops ?? operations(o), has = () => o.record().features ?? [];
	const patient = <T>(what: string, fn: () => Promise<T>, id: string | null, tested = false) => patiently({ view, stop, pause, what, tested }, () => {
		stop.throwIfAborted();
		return fn();
	}, id);
	const keep = (x: Partial<MachineRecord>) => patient("save program choices", () => o.set(x), null);
	let pending = { ...change };
	await keep({ change: pending });
	const of = change.add.length + change.remove.length;
	let n = 0;
	const show = (id: string, what: "add" | "remove" | "test") => view.step(id, what, n, of), part = (p: number) => view.part((n - 1 + p) / of);
	for (const id of change.remove) {
		n++;
		const installed = has();
		let features = installed;
		// A program whose removal failed can still need this one.
		if (installed.includes(id) && all[id] && !installed.some((other) => other !== id && closure(all, [other]).includes(id))) {
			show(id, "remove");
			const packages = packagesOnlyOf(all, id, installed);
			if (!packages.length || await patient("remove", () => ops.run("remove", packages, part), id)) features = installed.filter((x) => x !== id);
		}
		pending = { ...pending, remove: pending.remove.slice(1) };
		await keep({ features, change: pending });
	}
	for (const id of change.add) {
		n++;
		const f = all[id];
		if (!has().includes(id)) {
			if (!f || f.needs.some((x) => !has().includes(x))) left.push(id);
			else {
				show(id, "add");
				if (!f.packages.length || await patient("install", () => ops.run("install", f.packages, part), id)) {
					// The installed feature and its pending test reach the drive together.
					pending = { ...pending, testing: id };
					await keep({ features: [...has(), id], change: pending });
				} else left.push(id);
			}
		}
		if (pending.testing === id && f?.check?.length && ops.can("try")) {
			show(id, "test");
			if (!(await patient("try", () => ops.run("try", f.check!), id, true))) failed.push(id);
		}
		pending = { ...pending, add: pending.add.slice(1), testing: undefined, left, failed };
		await keep({ change: pending });
	}
	await keep({ change: undefined });
	view.part(1);
	return { left, failed };
}
