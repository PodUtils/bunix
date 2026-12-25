#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Does the public site give each file that a machine can ask for?
//
//   node scripts/check-live.mjs [URL] [--release DIGEST]... [--all] [--from r/]
//                               [--full N] [--some N] [--rounds N]
//
// It reads each file of the releases: those that are named, else the one of
// site.json, with --all each one of releases.json. Each answer must be 200
// with the right length; N files (default 3, or "all") are read to the end
// and a whole part is compared with its digest when all of its files are
// read. --some N asks for N random files only. --from r/ asks the second
// source of the content (deploy/worker.ts). Also the page itself: the shell,
// sw.js, relay.json.
// --page: a page that is not the one we built is always a fault.
// HTTP 429 (too many requests from here) is asked again after a pause, and the
// result says how many there were. One that stays is a fault.
// Exit codes: 0 all good, 1 not, 2 the check could not run, 64 usage.
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

const { values: v, positionals } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== "-"), allowPositionals: true, options: { release: { type: "string", multiple: true }, page: { type: "boolean" }, all: { type: "boolean" }, from: { type: "string", default: "" }, full: { type: "string", default: "3" }, some: { type: "string" }, rounds: { type: "string", default: "1" } } });
if (positionals.length > 1) process.exit(64);
const base = positionals[0] ?? "https://bunix.ajam.dev/", sha256 = (b) => createHash("sha256").update(b).digest("hex");
const bad = [], places = new Set();
let asked = 0, bytes = 0;

/** The host answers 429 when one address asks very often in a short time: two rounds over a large release do that. It says nothing about the file, so all requests wait, and this one is asked again. */
const PAUSES = [15_000, 30_000, 60_000];
let quick = 0, calm = Promise.resolve();

/** Requests with no answer that came at the second try. */
const late = [];
/** The page asks again when nobody answers, so one silent connection is no fault of the site. More than three are. */
async function ask(path, method = "GET") {
	await calm;
	let r = await askOnce(path, method);
	if (r.status === 429) quick++;
	for (const ms of PAUSES) {
		if (r.status !== 429) break;
		await (calm = new Promise((done) => setTimeout(done, ms)));
		r = await askOnce(path, method);
	}
	if (r.status) return r;
	await new Promise((done) => setTimeout(done, 3000));
	const again = await askOnce(path, method);
	if (again.status) late.push(`${path}: ${r.why}, and good at the second try`);
	if (late.length === 4) bad.push("more than three requests had no answer at the first try");
	return again;
}
async function askOnce(path, method) {
	asked++;
	try {
		const r = await fetch(new URL(path, base), { method, cache: "no-store", headers: { "accept-encoding": "identity" }, signal: AbortSignal.timeout(60_000) });
		places.add(r.headers.get("cf-ray")?.split("-")[1] ?? "?");
		const body = method === "HEAD" ? null : Buffer.from(await r.arrayBuffer());
		if (body) bytes += body.length;
		return { status: r.status, length: body ? body.length : Number(r.headers.get("content-length") ?? -1), body, type: r.headers.get("content-type") ?? "", cache: r.headers.get("cache-control") ?? "" };
	} catch (e) {
		return { status: 0, length: -1, body: null, type: "", why: e.cause?.code ?? e.name };
	}
}
const note = (path, r, why = "") => bad.push(`${path}: ${r.status ? `HTTP ${r.status}` : `no answer (${r.why})`}${why}`);
async function json(path) {
	const r = await ask(path);
	if (r.status !== 200) throw new Error(`${path}: HTTP ${r.status}${r.why ?? ""}`);
	return [JSON.parse(r.body), r.body];
}
/** Run `work` for each item, 8 at a time. */
async function each(items, work) {
	const list = [...items];
	await Promise.all(Array.from({ length: 8 }, async () => { for (let x; (x = list.shift()) !== undefined;) await work(x); }));
}

async function round() {
	const [site] = await json("site.json"), known = await ask("releases.json");
	const listed = known.status === 200 ? JSON.parse(known.body).releases ?? [] : [];
	const releases = v.release ?? (v.all ? [...new Set([site.release, ...listed])] : [site.release]);
	for (const f of v.release || v.from ? [] : ["sw.js", ...site.shell]) {
		const r = await ask(f);
		if (r.status !== 200 || !r.length) note(f, r);
		else if (/\.js$/.test(f) && !/javascript/.test(r.type)) note(f, r, `, but the type is ${r.type}`);
	}
	if (!v.release && !v.from) {
		// A browser must get the page as we built it: a host can put something into it, for example a script of its analytics.
		// The page asks for that with "no-transform". A build that did not ask yet gets a line, and with --page it is a fault.
		const plain = await ask("./"), seen = await fetch(base, { cache: "no-store", signal: AbortSignal.timeout(60_000), headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8", "accept-encoding": "gzip, deflate, br", "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36" } }).then(async (r) => Buffer.from(await r.arrayBuffer()), () => null);
		const say = v.page || /no-transform/.test(plain.cache) ? (t) => bad.push(t) : (t) => console.log(`check-live: note: ${t}`);
		if (seen && plain.body && !seen.equals(plain.body)) say(`./: a browser gets another page than the one that we built, ${seen.length} and ${plain.body.length} bytes: ${[...seen.toString().matchAll(/<script[^>]*src="?([^" >]+)/g)].map((m) => m[1]).find((u) => !plain.body.includes(u)) ?? "something is put into it"}`);
		const r = await ask("relay.json");
		const f = r.status === 200 ? JSON.parse(r.body) : null;
		if (!f) note("relay.json", r);
		else if (!(f.expires > Date.now() + 6 * 3.6e6)) note("relay.json", r, ", but the token ends in less than 6 hours");
	}
	const files = new Map();
	for (const d of releases) {
		const [release, text] = await json(`${v.from}c/${d}/release.json`);
		if (sha256(text) !== d) bad.push(`c/${d}/release.json: another content than its digest says`);
		for (const [digest, p] of Object.entries(release.parts)) for (const [i, f] of p.files.entries()) files.set(`${v.from}c/${digest}/${f}`, { digest, p, i });
	}
	let names = [...files.keys()];
	if (v.some) names = names.toSorted(() => Math.random() - 0.5).slice(0, Number(v.some));
	const whole = v.full === "all" ? new Set(names) : new Set(Array.from({ length: Number(v.full) }, () => names[Math.floor(Math.random() * names.length)]));
	const got = new Map();
	await each(names, async (n) => {
		const { digest, p, i } = files.get(n), r = await ask(n, whole.has(n) ? "GET" : "HEAD");
		// A piece has the size that its name says, the last one what is left.
		const piece = p.piece ? Math.min(p.piece, p.bytes - i * p.piece) : p.files.length === 1 ? p.bytes : null;
		if (r.status !== 200) note(n, r);
		else if (piece !== null && r.length !== piece && !(r.length === -1 && !r.body)) note(n, r, `, but ${r.length} bytes and not ${piece}`);
		if (v.full === "all" && r.body) (got.get(digest) ?? got.set(digest, []).get(digest))[i] = r.body;
	});
	if (v.full === "all") for (const [digest, list] of got) {
		const p = [...files.values()].find((x) => x.digest === digest).p, h = createHash("sha256");
		for (const b of list) if (b) h.update(b);
		const lines = p.files.map((f, i) => `${sha256(list[i] ?? "")}  ${f}\n`).sort().join("");
		if (h.digest("hex") !== digest && sha256(lines) !== digest) bad.push(`c/${digest}: the ${p.role} is not the content of its digest`);
	}
	return names.length;
}

try {
	let n = 0;
	for (let i = 0; i < Number(v.rounds); i++) n = await round();
	console.log(`check-live: ${base}: ${n} files of releases, ${asked} requests, ${(bytes / 1e6).toFixed(0)} MB, ${v.from ? `source ${v.from}, ` : ""}places ${[...places].join(" ")}: ${bad.length ? `${bad.length} NOT GOOD` : "all good"}`);
	if (quick) console.log(`check-live: ${quick} requests came too quickly for the host (429) and were asked again after a pause`);
	for (const l of late.slice(0, 5)) console.log(`check-live: ${l}`);
	for (const b of [...new Set(bad)].slice(0, 30)) console.log(`check-live: ${b}`);
	process.exit(bad.length ? 1 : 0);
} catch (e) {
	console.error(`check-live: ${e.message}`);
	process.exit(2);
}
