// SPDX-License-Identifier: 0BSD
// T4: makes files in OPFS, or counts the ones that a power cut left.

import { opfsFiles } from "../../src/opfs.ts";
import { diskDir, type Place } from "../../src/place.ts";

const params = new URLSearchParams(location.search), count = Number(params.get("count"));
const post = (path: string, body: string) => fetch(`/api/${path}${location.search}`, { method: "POST", body });
const name = (i: number) => `seg-${String(i).padStart(4, "0")}`;

async function main(): Promise<void> {
	const be = opfsFiles((await diskDir({ machine: "names" }, { create: true, place: params.get("place") as Place })).dir, { flushWorker: false });
	if (params.get("do") === "make") {
		const t = performance.now();
		for (let i = 0; i < count; i++) {
			// The content is durable: only the name is in question.
			const f = await be.open(name(i), true);
			f.write(new Uint8Array(512).fill(1 + i % 250), { at: 0 });
			f.flush();
			f.close();
		}
		const made = performance.now();
		if (params.get("sync") === "true") await be.syncNames();
		await post("made", JSON.stringify({ makeMs: Math.round(made - t), syncMs: Math.round(performance.now() - made) }));
		return;
	}
	let there = 0, good = 0;
	const names = new Set(await be.list());
	for (let i = 0; i < count; i++) {
		if (!names.has(name(i))) continue;
		there++;
		const f = await be.open(name(i), false).catch(() => null), b = new Uint8Array(512);
		if (f && f.read(b, { at: 0 }) === 512 && b.every((x) => x === 1 + i % 250)) good++;
		f?.close();
	}
	await post("counted", JSON.stringify({ there, good }));
}

main().catch((e) => post("error", String((e as Error)?.stack ?? e)));
