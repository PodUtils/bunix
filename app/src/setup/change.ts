// SPDX-License-Identifier: 0BSD
// The record keeps the work that is left when a program change is cut.

import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import type { MachineRecord } from "../machines.ts";
import type { Feature, System } from "../release.ts";
import { closure } from "./choices.ts";
import { Refusal, SetupOps } from "./guest.ts";
import { changes } from "./here.ts";
import { patiently, type Asks } from "./patient.ts";

export interface Change {
	add: string[];
	remove: string[];
	/** Put the newer package of the desktop over the desktop that is there. */
	update?: boolean;
	testing?: string;
	left?: string[];
	failed?: string[];
	kept?: string[];
	/** What came with a removed desktop and stays in Linux (SetupAnswer). */
	stayed?: string[];
	/** The work was cut because this Linux moved to another tab. */
	moved?: boolean;
	/** Remove what earlier removals that were cut have left. */
	leftovers?: boolean;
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
		step(id: string, what: "add" | "remove" | "test" | "update", n: number, of: number): void;
		part(done: number): void;
		line(s: string): void;
	};
	stop: AbortSignal;
	pause: (ms: number, stop: AbortSignal) => Promise<void>;
	/** The bytes of a package of ours. */
	file: (part: string) => Promise<Uint8Array>;
	/** The desktop package of the release, for `update`. */
	desktop?: Feature;
	ops?: Pick<SetupOps, "can" | "run" | "order" | "present" | "install" | "update"> & Partial<Pick<SetupOps, "heal" | "left" | "settle" | "unfinished">>;
}

export const canChange = (p: System): boolean => ["install", "remove"].every((op) => Object.hasOwn(p.agent.limits, op)) && Object.keys(p.features ?? {}).length > 0;

export interface Changed {
	left: string[];
	failed: string[];
	kept?: string[];
	stayed?: string[];
	/** Packages of this change that are not finished. The change stays in the record, and can go on. */
	unfinished?: string[];
	/** Other packages that are not set up completely. */
	broken?: string[];
}

export async function runChange(o: ChangeOptions, change: Change): Promise<Changed> {
	const { system, view, stop, pause } = o, all = system.features ?? {};
	const machine = () => {
		const m = o.machine();
		if (!m) throw new CodedError("guest-ended", "Linux does not run");
		return m;
	};
	const agent = new SetupOps(system.agent, machine);
	agent.onLine = view.line;
	const ops = o.ops ?? agent, has = () => o.record().features ?? [];
	const left = [...change.left ?? []], failed = [...change.failed ?? []], kept = [...change.kept ?? []], stayed = [...change.stayed ?? []];
	const patient = <T>(what: string, fn: () => Promise<T>, id: string | null, tested = false) => patiently({ view, stop, pause, what, tested }, fn, id);
	const keep = (x: Partial<MachineRecord>) => patient("save program choices", () => o.set(x), null);
	const { moved: _, ...plan } = change;
	// This change was begun before and cut. It is finished from its own record:
	// a program that is half removed is not "there" any more, and still has to go.
	const resumed = !!o.record().change;
	let pending: Change = { ...plan, ...(resumed && plan.remove.length ? { leftovers: true } : {}) };
	await keep({ change: pending });
	const of = change.add.length + change.remove.length + (change.update ? 1 : 0);
	let n = 0;
	const show = (id: string, what: "add" | "remove" | "test" | "update") => view.step(id, what, n, of), part = (p: number) => view.part((n - 1 + p) / of);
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
	const install = (f: Feature, id: string): Promise<boolean> | true => !f.packages.length || changeGuest("install", id, async () => {
		await ops.install(f, o.file, part);
		const there = await ops.present(f.packages), no = f.packages.filter((p) => !there.includes(p));
		if (no.length) throw new CodedError("guest-refused", `not in Linux after the installation: ${no.join(", ")}`);
	});
	/** A package of the image stays, also when others of the same program go. When none goes, the program is still there. */
	const take = async (names: string[], id: string): Promise<boolean> => {
		let went = true;
		return (!names.length || await changeGuest("remove", id, async () => {
			const before = await ops.present(names);
			stayed.push(...(await ops.run("remove", names, part))?.stayed ?? []);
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
	if (resumed && ops.heal) await ops.heal().catch((e: Error) => view.log(`programs: ${e.message}`));
	for (const id of change.remove) {
		n++;
		const installed = has();
		let features = installed;
		if ((resumed || installed.includes(id)) && all[id] && !installed.some((other) => other !== id && closure(all, [other]).includes(id))) {
			show(id, "remove");
			if (await off(id)) features = installed.filter((x) => x !== id);
			else if (!installed.includes(id)) features = [...installed, id];
		}
		if (features.includes(id)) kept.push(id);
		pending = { ...pending, remove: pending.remove.slice(1), kept: [...kept], ...(stayed.length ? { stayed: [...stayed] } : {}) };
		await keep({ features, change: pending });
	}
	// A cut can leave parts that no program names: the history of apt has them.
	if (change.leftovers || resumed && change.remove.length) {
		await patient("remove what a cut left", async () => {
			const m = machine(), there = await ops.left?.() ?? [];
			if (there.length) stayed.push(...(await ops.run("remove", there, part))?.stayed ?? []);
			await ops.settle?.();
			if (!await m.sync()) throw new CodedError("disk-failed", "the guest disk has not finished writing");
		}, null);
	}
	if (change.update) {
		n++;
		show("desktop", "update");
		const f = o.desktop;
		// The release can have lost the package meanwhile: then the old desktop stays.
		if (!f?.own || !await changeGuest("update the desktop", "desktop", () => ops.update(f, o.file, part))) left.push("desktop");
		pending = { ...pending, update: false };
		await keep({ change: pending });
	}
	for (const id of change.add) {
		n++;
		const f = all[id];
		if (!has().includes(id)) {
			// With no packages and no switch there is nothing to install, and nothing is not "added".
			if (!f || !changes(f) || f.needs.some((x) => !has().includes(x))) left.push(id);
			else {
				show(id, "add");
				if (await install(f, id) && await order(f.on, id)) {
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
	const half = await ops.unfinished?.().catch((e: Error) => (view.log(`programs: ${e.message}`), [])) ?? [];
	const ours = new Set([...change.add, ...change.remove].flatMap((id) => all[id]?.packages ?? []));
	const taking = change.remove.length > 0 || !!change.leftovers;
	const unfinished = half.filter((p) => ours.has(p.name) || taking && p.removal).map((p) => p.name);
	const broken = half.map((p) => p.name).filter((name) => !unfinished.includes(name));
	// What the user chose to keep or to leave out is not asked again.
	await keep({ change: unfinished.length && !kept.length && !left.length ? { ...pending, leftovers: true } : undefined });
	view.part(1);
	return { left, failed, ...(kept.length ? { kept } : {}), ...(stayed.length ? { stayed } : {}), ...(unfinished.length ? { unfinished } : {}), ...(broken.length ? { broken } : {}) };
}
