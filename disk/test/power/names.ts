// SPDX-License-Identifier: 0BSD
// T4: how long does the name of a new OPFS file need until it survives a
// power cut? A browser makes files with durable content; then the power goes
// off 0, 1, 5 and 30 seconds later, with and without syncNames().
//
//   CHROME=... node disk/test/power/names.ts [--count 1024] [--names unsafe,sync]
//     [--place bucket,origin]: in a storage bucket or in the root of the origin (place.ts)
//     [--list]: also show the storage directory of the browser, live and after each cut

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Chrome } from "../browser/chrome.ts";
import { serve } from "../browser/server.ts";
import { random } from "../random.ts";
import { Recorder, WriteLog, withImage } from "./device.ts";

const { values: v } = parseArgs({ options: { count: { type: "string", default: "1024" }, names: { type: "string", default: "unsafe,sync" }, place: { type: "string", default: "bucket,origin" }, list: { type: "boolean" } } });
const SECONDS = [0, 1, 5, 30], root = mkdtempSync(join(tmpdir(), "web-disk-names-"));
let on: (path: string, body: string) => void = () => {};
const { server, origin } = await serve((path, _, body) => { on(path, body.toString()); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The files of the browser for OPFS and the quota, without the data files. */
function list(profile: string): string {
	const out: string[] = [];
	for (const top of ["File System", "WebStorage"]) {
		const dir = join(profile, "Default", top);
		if (!existsSync(dir)) out.push(`${top}: missing`);
		else for (const f of readdirSync(dir, { recursive: true, encoding: "utf8" }).sort()) {
			const s = statSync(join(dir, f));
			if (s.isFile() && !/\/\d{8}$/.test(f)) out.push(`${top}/${f} ${s.size}`);
		}
	}
	return out.join("\n");
}

/** Start the page and wait for its answer. */
async function ask(profile: string, query: string): Promise<{ b: Chrome; r: Record<string, number> }> {
	let b: Chrome;
	const r = await new Promise<Record<string, number>>((done, fail) => {
		const late = setTimeout(() => fail(new Error("no answer in 60 s")), 60000);
		on = (path, body) => {
			clearTimeout(late);
			path === "error" ? fail(new Error(body)) : done(JSON.parse(body));
		};
		b = new Chrome(profile, `${origin}/page?worker=test/browser/names-worker.ts&count=${v.count}&${query}`);
	});
	return { b: b!, r };
}

for (const place of v.place.split(",")) for (const mode of v.names.split(",")) {
	const dir = join(root, `${place}-${mode}`), rec = new Recorder(dir, `names-${process.pid}`, 768 * 1048576);
	let made: Record<string, number>;
	try {
		rec.start();
		const { b, r } = await ask(join(rec.mountPoint, "profile"), `do=make&place=${place}&sync=${mode === "sync"}`), t = Date.now();
		made = r;
		for (const s of SECONDS) {
			await sleep(Math.max(0, t + s * 1000 - Date.now()));
			rec.mark(`at-${s}`);
			if (v.list) console.log(`--- ${place}, ${mode}, live at ${s} s\n${list(join(rec.mountPoint, "profile"))}`);
		}
		await b.kill();
	} finally {
		rec.end();
	}
	const log = new WriteLog(dir, rec.bytes), left: Record<string, string> = {};
	mkdirSync(join(dir, "check/mnt"), { recursive: true });
	for (const s of SECONDS) for (const part of [0, 0.5]) {
		log.image(log.entries.findIndex((e) => e.mark === `at-${s}`), join(dir, "cut.img"), random(s + 1), part);
		left[`${s} s${part ? ", a half of the cache" : ""}`] = await withImage(join(dir, "check"), join(dir, "cut.img"), async (mnt) => {
			if (v.list) console.log(`--- ${place}, ${mode}, cut at ${s} s, part ${part}\n${list(join(mnt, "profile"))}`);
			const { b, r } = await ask(join(mnt, "profile"), `do=count&place=${place}`);
			await b.kill();
			return `${r.there} names, ${r.good} with their content`;
		});
	}
	log.close();
	rmSync(dir, { recursive: true, force: true });
	console.log(JSON.stringify({ place, names: mode, files: Number(v.count), ...made, left }, null, 1));
}
server.close();
server.closeAllConnections();
rmSync(root, { recursive: true, force: true });
