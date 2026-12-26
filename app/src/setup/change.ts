// SPDX-License-Identifier: 0BSD
// The record keeps the work that is left when a program change is cut.

import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import type { MachineRecord } from "../machines.ts";
import type { Feature, System } from "../release.ts";
import { closure } from "./choices.ts";
import { Refusal, SetupOps } from "./guest.ts";
import { Busy } from "./left.ts";
import { repairPackages } from "./repair-list.ts";
import { changes } from "./here.ts";
import { patiently, type Asks } from "./patient.ts";

export interface Change {
	add: string[];
	remove: string[];
	testing?: string;
	/** Names to check even after the last operation has left the queue. */
	audit?: string[];
	/** The current removal as planned by apt before it starts. */
	removing?: string[];
	left?: string[];
	failed?: string[];
	kept?: string[];
	retained?: string[];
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
		/** Linux repairs its packages, and the change waits for it. */
		busy?(on: boolean): void;
	};
	stop: AbortSignal;
	pause: (ms: number, stop: AbortSignal) => Promise<void>;
	ops?: Pick<SetupOps, "can" | "run" | "order" | "present" | "unfinished" | "finish"> & Partial<Pick<SetupOps, "removePlan" | "resumeRemoval" | "settled">>;
}

export const canChange = (p: System): boolean => ["install", "remove"].every((op) => Object.hasOwn(p.agent.limits, op)) && Object.keys(p.features ?? {}).length > 0;

export async function runChange(o: ChangeOptions, change: Change): Promise<{ left: string[]; failed: string[]; kept?: string[]; retained?: string[]; unfinished?: string[] }> {
	const { system, view, stop, pause } = o, all = system.features ?? {};
	const machine = () => {
		const m = o.machine();
		if (!m) throw new CodedError("guest-ended", "Linux does not run");
		return m;
	};
	const agent = new SetupOps(system.agent, machine);
	agent.onLine = view.line;
	const ops = o.ops ?? agent, has = () => o.record().features ?? [];
	const left = [...change.left ?? []], failed = [...change.failed ?? []], kept = [...change.kept ?? []];
	const patient = <T>(what: string, fn: () => Promise<T>, id: string | null, tested = false) => patiently({ view, stop, pause, what, tested }, fn, id);
	const keep = (x: Partial<MachineRecord>) => patient("save program choices", () => o.set(x), null);
	// This change was begun before and cut. It is finished from its own record:
	// a program that is half removed is not "there" any more, and still has to go.
	const resumed = !!o.record().change;
	const audit = change.audit ?? [...new Set([...change.add, ...change.remove].flatMap((id) => all[id]?.packages ?? []))];
	let pending = { ...change, audit };
	// A tab can take over as soon as this record is visible. Save the apt
	// names together with the operation, before the first guest write.
	const prepare = async (next: typeof pending, installed: string[]): Promise<typeof pending> => {
		const id = next.remove[0];
		if (!ops.removePlan || !id || !all[id] || !installed.includes(id)) return next;
		if (installed.some((other) => other !== id && closure(all, [other]).includes(id))) return next;
		const names = packagesOnlyOf(all, id, [...installed, ...next.add], o.record().recipe?.packages);
		if (!names.length) return next;
		try {
			const removing = await ops.removePlan(names);
			return { ...next, removing, audit: [...new Set([...next.audit, ...removing])] };
		} catch (e) {
			// Keep the request. The removal step retries and shows the refusal.
			view.line((e as Error).message);
			return next;
		}
	};
	if (!resumed) pending = await prepare(pending, has());
	await keep({ change: pending });
	// The record is saved. Now let Linux's own repair end before any write here.
	if (ops.settled) {
		const slow = setTimeout(() => view.busy?.(true), 3000);
		try {
			if (!await patient("wait for the repair of Linux", () => ops.settled!(), null)) throw new Busy("Linux is still busy with its programs");
		} finally {
			clearTimeout(slow);
			view.busy?.(false);
		}
	}
	if (resumed && (change.add.length || change.remove.length)) await ops.finish();
	const of = change.add.length + change.remove.length;
	let n = 0;
	const show = (id: string, what: "add" | "remove" | "test") => view.step(id, what, n, of), part = (p: number) => view.part((n - 1 + p) / of);
	const changeGuest = async (what: string, id: string, apply: () => Promise<unknown>): Promise<boolean> => {
		const changed = await patient(what, async () => {
			const m = machine();
			await apply();
			return m;
		}, id);
		if (!changed) return false;
		// Retry the flush on the guest that did the work. Only then may the
		// record say to skip this operation on the next visit.
		await patient("flush program changes", async () => {
			if (!await changed.sync()) throw new CodedError("disk-failed", "the guest disk has not finished writing");
		}, null);
		return true;
	};
	/** "Done" is what Linux shows afterwards, and never only that nothing went wrong. */
	const install = (names: string[], id: string): Promise<boolean> | true => !names.length || changeGuest("install", id, async () => {
		await ops.run("install", names, part);
		const there = await ops.present(names), no = names.filter((p) => !there.includes(p));
		if (no.length) throw new CodedError("guest-refused", `not in Linux after the installation: ${no.join(", ")}`);
	});
	/** A package of the image stays, also when others of the same program go. When none goes, the program is still there. */
	const take = async (names: string[], id: string): Promise<boolean> => {
		let went = true;
		return (!names.length || await changeGuest("remove", id, async () => {
			const before = await ops.present(names);
			if (ops.resumeRemoval) {
				let allowed = pending.removing;
				if (!allowed && !resumed && ops.removePlan) {
					allowed = await ops.removePlan(names);
				}
				if (!allowed) {
					// Old records hold the program ID only. Include only its marked packages.
					const owned = new Set(repairPackages(system, [id]));
					const stay = new Set([...has().filter((x) => x !== id), ...pending.add].flatMap((x) => all[x]?.packages ?? []).concat(o.record().recipe?.packages ?? []));
					const marked = (await ops.unfinished()).filter((p) => /^r[iHU]$/.test(p.status) && owned.has(p.name) && !stay.has(p.name) && !stay.has(p.name.split(":")[0]!));
					allowed = [...new Set([...names, ...marked.map((p) => p.name)])];
				}
				if (!pending.removing) {
					pending = { ...pending, removing: allowed, audit: [...new Set([...pending.audit, ...allowed])] };
					await keep({ change: pending });
				}
				const retained = await ops.resumeRemoval(names, allowed, part);
				if (retained.length) pending = { ...pending, retained: [...new Set([...pending.retained ?? [], ...retained])] };
			} else {
				await ops.run("remove", names, part);
			}
			went = !before.length || (await ops.present(names)).length < before.length;
		})) && went;
	};
	/** Its test still passes, so it is still switched on. */
	const still = (f: Feature): Promise<boolean> => ops.run("try", f.check!).then(() => true, (e) => {
		if (e instanceof Refusal) return false;
		throw e;
	});
	const off = async (id: string): Promise<boolean> => {
		const f = all[id]!;
		if (!changes(f) || !await order(f.off, id)) return false;
		if (!f.packages.length && f.check?.length && ops.can("try")) return await patient("look at a program", () => still(f), id) === false;
		// What comes next can need the same packages: a single program of a bundle that goes.
		return take(packagesOnlyOf(all, id, [...has(), ...pending.add], o.record().recipe?.packages), id);
	};
	const order = async (program: string[] | undefined, id: string): Promise<boolean> =>
		!program || changeGuest("switch a program", id, () => ops.order(program));
	for (const id of change.remove) {
		n++;
		const installed = has();
		let features = installed;
		// Of a resumed removal, the record can have lost what Linux still has a part of.
		const some = () => patient("look at a program", async () => {
			if (pending.removing?.length || (await ops.present(all[id]!.packages)).length) return true;
			const scope = new Set(repairPackages(system, [id]));
			return (await ops.unfinished()).some((p) => /^r[iHU]$/.test(p.status) && scope.has(p.name));
		}, id);
		if (all[id] && (installed.includes(id) || resumed && await some()) && !installed.some((other) => other !== id && closure(all, [other]).includes(id))) {
			show(id, "remove");
			if (await off(id)) features = installed.filter((x) => x !== id);
			else if (!installed.includes(id)) features = [...installed, id];
		}
		if (features.includes(id)) kept.push(id);
		pending = { ...pending, remove: pending.remove.slice(1), removing: undefined, kept: [...kept] };
		if (!resumed) pending = await prepare(pending, features);
		await keep({ features, change: pending });
	}
	for (const id of change.add) {
		n++;
		const f = all[id];
		if (!has().includes(id)) {
			// With no packages and no switch there is nothing to install, and nothing is not "added".
			if (!f || !changes(f) || f.needs.some((x) => !has().includes(x))) left.push(id);
			else {
				show(id, "add");
				if (await install(f.packages, id) && await order(f.on, id)) {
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
	// "Finished" is what the package manager shows, and nothing less.
	const half = await ops.unfinished();
	const ours = new Set(pending.audit);
	const retained = new Set(pending.retained);
	// A fully installed dependency can have a separate, queued user removal.
	const open = half.filter((p) => {
		const base = p.name.split(":")[0]!;
		return (ours.has(p.name) || ours.has(base)) && !(p.status === "ri" && (retained.has(p.name) || retained.has(base)));
	}).map((p) => p.name);
	await keep({ change: open.length ? pending : undefined });
	view.part(1);
	return { left, failed, ...(pending.retained?.length ? { retained: pending.retained } : {}), ...(kept.length ? { kept } : {}), ...(open.length ? { unfinished: open } : {}) };
}
