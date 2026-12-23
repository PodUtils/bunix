// SPDX-License-Identifier: 0BSD
// The record keeps the work that is left when a program change is cut.

import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import type { MachineRecord } from "../machines.ts";
import type { Feature, System } from "../release.ts";
import { closure } from "./catalog.ts";
import { SetupOps } from "./guest.ts";
import { patiently, type Asks } from "./patient.ts";

export interface Change {
	add: string[];
	remove: string[];
	testing?: string;
	left?: string[];
	failed?: string[];
	kept?: string[];
}

export function planChange(all: Record<string, Feature>, has: string[], wants: string[]): Change {
	const want = closure(all, wants);
	const remove = closure(all, has).reverse().filter((id) => has.includes(id) && !want.includes(id));
	return { add: want.filter((id) => !has.includes(id)), remove };
}

/** The same package can be named with or without its architecture. Keep it
 * if the recipe or a remaining program explicitly requested it. */
export const packagesOnlyOf = (all: Record<string, Feature>, id: string, stay: string[], extra: string[] = []): string[] => {
	const base = (p: string) => p.split(":")[0]!;
	const used = new Set([...extra, ...stay.filter((x) => x !== id).flatMap((x) => all[x]?.packages ?? [])].map(base));
	return all[id]!.packages.filter((p) => !used.has(base(p)));
};

export interface ChangeOptions {
	system: System;
	record: () => MachineRecord;
	machine: () => Machine | null;
	set: (x: Partial<MachineRecord>) => Promise<void>;
	view: Asks & {
		step(id: string, what: "add" | "remove" | "test", n: number, of: number): void;
		part(done: number): void;
		line(s: string): void;
	};
	stop: AbortSignal;
	pause: (ms: number, stop: AbortSignal) => Promise<void>;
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

export const canChange = (p: System): boolean => ["install", "remove"].every((op) => Object.hasOwn(p.agent.limits, op)) && Object.keys(p.features ?? {}).length > 0;

export async function runChange(o: ChangeOptions, change: Change): Promise<{ left: string[]; failed: string[]; kept?: string[] }> {
	const { system, view, stop, pause } = o, all = system.features ?? {}, ops = o.ops ?? operations(o);
	const left = [...change.left ?? []], failed = [...change.failed ?? []], kept = [...change.kept ?? []];
	const has = () => o.record().features ?? [];
	const patient = <T>(what: string, fn: () => Promise<T>, id: string | null, tested = false) => patiently({ view, stop, pause, what, tested }, fn, id);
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
		if (installed.includes(id) && all[id] && !installed.some((other) => other !== id && closure(all, [other]).includes(id))) {
			show(id, "remove");
			const packages = packagesOnlyOf(all, id, installed, o.record().recipe?.packages);
			if (!packages.length || await patient("remove", () => ops.run("remove", packages, part), id)) features = installed.filter((x) => x !== id);
		}
		if (features.includes(id)) kept.push(id);
		pending = { ...pending, remove: pending.remove.slice(1), kept: [...kept] };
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
		pending = { ...pending, add: pending.add.slice(1), testing: undefined, left: [...left], failed: [...failed] };
		await keep({ change: pending });
	}
	await keep({ change: undefined });
	view.part(1);
	return { left, failed, ...(kept.length ? { kept } : {}) };
}
