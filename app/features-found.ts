// SPDX-License-Identifier: 0BSD
// Reads the size and the time of a feature from what its installation said.

import type { Feature } from "./src/release.ts";

export type Found = Pick<Feature, "bytes" | "space" | "seconds">;

const UNITS: Record<string, number> = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9 };
const amount = (n: string, unit: string): number => Number(n.replaceAll(",", "")) * UNITS[unit]!;

/** Read what the package manager said about a feature. The time is without the download, which depends on the line. */
export function found(lines: string[], ms: number, needsSize = false): Found {
	const all = lines.join("\n"), sum = (re: RegExp, f: (m: RegExpMatchArray) => number) => [...all.matchAll(re)].reduce((n, m) => n + f(m), 0);
	const load = sum(/^Fetched [\d,.]+ \w+ in (?:(\d+)min )?(\d+)s/gm, (m) => Number(m[1] ?? 0) * 60 + Number(m[2]));
	const sizes = [...all.matchAll(/^\s*(?:Need to get|Download size:) ([\d,.]+) (\w+)/gm)];
	const bytes = sizes.reduce((n, m) => n + amount(m[1]!, m[2]!), 0);
	const unchanged = /^0 upgraded, 0 newly installed, 0 to remove and \d+ not upgraded\.$/m.test(all);
	if (needsSize && (!Number.isFinite(bytes) || !sizes.length && !unchanged)) throw new Error("the package manager did not report a download size");
	return {
		bytes: Math.round(bytes),
		space: Math.round(sum(/^\s*(?:After this operation, |Space needed: )([\d,.]+) (\w+)/gm, (m) => amount(m[1]!, m[2]!))),
		seconds: Math.max(1, Math.round(ms / 1000 - load)),
	};
}
