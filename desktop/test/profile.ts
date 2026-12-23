// SPDX-License-Identifier: 0BSD
// Where the guest's instructions go, between two reports of the kernel's
// profiler: by file, by function and by command.
import { readFileSync, realpathSync } from "node:fs";
import { symbolizeProfile, type ProfileReport } from "../../app/.work/sdk/js/core/profile.ts";

type Row = [name: string, share: number];
export interface Shares {
	/** Instructions of the time between, in millions. */
	minsns: number;
	files: Row[];
	symbols: Row[];
	commands: Row[];
}

const top = (m: Map<string, number>, all: number, n: number): Row[] =>
	[...m].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, Math.round((1000 * v) / all) / 10]);
const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

/** The part of `b` that came after `a`. `root` is a directory with the files of the guest, for the names of functions. */
export async function shares(b: ProfileReport, a: ProfileReport | null, root: string, n = 15): Promise<Shares> {
	await symbolizeProfile(b, (path) => {
		try {
			// A link of the guest can point outside of `root`.
			const f = realpathSync(root + path);
			return f.startsWith(realpathSync(root)) ? readFileSync(f) : undefined;
		} catch {
			return undefined;
		}
	});
	const files = new Map<string, number>(), symbols = new Map<string, number>(), commands = new Map<string, number>();
	const site = (s: { path: string; off: string; pid?: number }) => `${s.path}|${s.off}|${s.pid ?? ""}`;
	const before = new Map((a?.sites ?? []).map((s) => [site(s), s.insnSamples]));
	let all = 0;
	for (const s of b.sites) {
		const v = s.insnSamples - (before.get(site(s)) ?? 0);
		if (v <= 0) continue;
		all += v;
		add(files, s.path, v);
		add(symbols, `${s.path.split("/").pop()} ${(s.symbol ?? "?").replace(/\+0x[0-9a-f]+$/, "")}`, v);
	}
	const old = new Map<string, number>();
	for (const r of a?.rows ?? []) add(old, r.comm, r.insnSamples);
	for (const r of b.rows) add(commands, r.comm, r.insnSamples);
	for (const [k, v] of old) add(commands, k, -v);
	return { minsns: all, files: top(files, all, n), symbols: top(symbols, all, n * 2), commands: top(commands, all, n) };
}
