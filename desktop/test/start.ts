// SPDX-License-Identifier: 0BSD
// What a start costs: the desktop, and each small program of it, the first
// time and again. Times of the page's clock, and instructions of the guest,
// which do not depend on the load of the test machine.
//
//   node desktop/test/start.ts [ROUNDS]
//
// Environment: see desk.ts. TREE: a directory with the files of the image
// (the tree of feature/merged.sh), for the names of functions. JSON_OUT: a
// line for each round. TAG: its name. FILES: as in product.ts.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { Desk, median, sleep } from "./desk.ts";
import { shares } from "./profile.ts";

const SCRIPT = "/usr/lib/podos/web-desktop", PROGRAMS = { editor: "l3afpad", terminal: "lxterminal", files: "pcmanfm /home/user" };
const s1 = (ms: number) => Math.round(ms / 100) / 10;

async function round(i: number): Promise<Record<string, unknown>> {
	const d = new Desk({ name: `start-${process.env.TAG ?? "x"}`, memMiB: Number(process.env.MEM ?? 1024), query: `profile${process.env.QUERY ? `&${process.env.QUERY}` : ""}`, size: { width: 1366, height: 650 } });
	const r: Record<string, unknown> = { tag: process.env.TAG ?? "", round: i };
	const now = () => d.eval<number>("performance.now()"), profile = () => d.eval<never>("lab.machine.ask(\"profile\")");
	try {
		await d.start();
		r.boot = s1((await d.boot()).user!);
		await d.sh("systemctl is-system-running --wait");
		if (process.env.FILES) {
			const tar = execFileSync("tar", ["czf", "-", "--owner=0", "--group=0", "-C", process.env.FILES, "."], { maxBuffer: 1 << 26 }).toString("base64");
			for (let at = 0; at < tar.length; at += 60_000) await d.sh(`echo ${tar.slice(at, at + 60_000)} | base64 -d >>/tmp/files.tgz`);
			await d.sh("tar xzf /tmp/files.tgz -C / && systemctl daemon-reload && rm /tmp/files.tgz");
		}
		await d.eval("lab.calm(1000)");
		r.textMiB = Math.round(await d.guestUsed());
		let before = await profile();
		const step = async (name: string, cmd: string) => {
			const t = await now(), drawn = await d.eval<number>("lab.frames");
			const out = await d.sh(`${cmd}; echo rc=$?`);
			if (!/rc=0/.test(out)) throw new Error(`${name}: ${out}`);
			await d.until(`${name} draws`, async () => await d.eval<number>("lab.frames") > drawn, 60_000, 20);
			r[name] = s1(await d.eval<number>("lab.calm(1000, 0.25)") - t);
			const after = await profile(), s = await shares(after, before, process.env.TREE ?? "/nonexistent", 8);
			r[`${name}Minsns`] = s.minsns;
			if (i === 1) r[`${name}Files`] = s.files.map(([f, v]) => `${f.split("/").pop()} ${v}`).join(", ");
			before = after;
		};
		await step("desktop", `${SCRIPT} start`);
		r.desktopMiB = Math.round(await d.guestUsed());
		for (const [name, cmd] of Object.entries(PROGRAMS)) for (const again of ["", "Again"]) {
			await step(name + again, `${SCRIPT} run -- ${cmd}`);
			await d.sh(`pkill -x ${cmd.split(" ")[0]}; true`);
			await sleep(500);
			await d.eval("lab.calm(1000, 0.25)");
			before = await profile();
		}
		await sleep(3000);
		r.idle = Math.round((await d.eval<number>("lab.busy(10000)")) * 1000) / 10;
		r.tabMiB = Math.round(d.memory().tab);
	} catch (e) {
		r.error = String((e as Error).message).slice(0, 300);
		process.exitCode = 1;
	}
	await d.close();
	return r;
}

const all: Record<string, unknown>[] = [], rounds = Number(process.argv[2] ?? 1);
for (let i = 1; i <= rounds; i++) {
	const r = await round(i);
	all.push(r);
	console.log(JSON.stringify(r));
	if (process.env.JSON_OUT) appendFileSync(process.env.JSON_OUT, `${JSON.stringify(r)}\n`);
}
if (rounds > 1) console.log("median", JSON.stringify(Object.fromEntries(Object.keys(all[0]!).filter((k) => typeof all[0]![k] === "number" && k !== "round").map((k) => [k, median(all.map((r) => Number(r[k])).filter(Number.isFinite))]))));
