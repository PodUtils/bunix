// SPDX-License-Identifier: 0BSD
// Restore the complete public site used for the first-visit comparison.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { checkPart, sha256, unpack } from "../../../deploy/content.mjs";

const build = "26a866ed03db", release = "db6d87822b415e0c5a652c33906e3afbaaa6b032cd7f0159024d073d716fc575";
const siteSum = "72c570fe40483c34ad52b87e762750f2ffce9ed19c5273de921fe4e13995f328";
const pageSum = "d8ad2a1ab888111016c1890dd63cbef9e3c4967e578d8e35400d722deaf9764f";
const sums = {
	"7a6754b3932887b351d655d3dfb21d9d8fc1d154930edd3f2f639d8798313db9": "986e4b82e734af835f3baaf7e4f5bbc21171033b09db6c8f129b6f3021682a41",
	e0690b94b83dfd684c6237c1a3f0926f829192bebbac755d3c97451e0b2af2ee: "59a7ebe62192842f4b4de8ff98791f262d2e33a765ecafffe4394b3bc28406c8",
	cfd0145720f069c25448443f391533279b2783a9f7cd8959b336ff0795a86525: "1a9d5a5bef76b3bc90f0839b486d185f71acd5253bb9d0bbd6bbf50f90b59821",
	"821b955a96ca4ec401c2534a8121b4c0501765587b44286f66dfdc4100839748": "f918857cc1713783eab978b09bcac865602cdc09429ee9ffe4d01428a378afcb",
	"00942fb728ffe59112345187cf6da9cda4bfd45e304674342d254872d5280666": "2274f58623ced6825385921f2a7e20ff370c4f86f57191b9c2b776fc2c7416fc",
};

async function file(name, sum) {
	const url = "https://github.com/PodUtils/bunix/releases/download/content/" + name;
	let failure;
	for (const prefix of ["https://fetch.web.pkgforge.dev/", ""]) {
		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				const response = await fetch(prefix + url + "?n=" + crypto.randomUUID(), { signal: AbortSignal.timeout(120000) });
				if (!response.ok) {
					await response.body?.cancel();
					throw Error("HTTP " + response.status);
				}
				const bytes = Buffer.from(await response.arrayBuffer());
				assert.equal(sha256(bytes), sum, "wrong bytes for " + name);
				return bytes;
			} catch (error) {
				failure = error;
				if (!attempt) await wait(1000);
			}
		}
	}
	throw Error("Could not restore " + name, { cause: failure });
}

if (!process.argv[2]) throw Error("Pass a new directory for the comparison site.");
const out = resolve(process.argv[2]);
if (existsSync(out)) throw Error("The comparison directory already exists.");
const tmp = mkdtempSync(join(dirname(out), "reference-"));
try {
	unpack(await file("site-51517990776.tar", siteSum), tmp);
	const site = JSON.parse(readFileSync(join(tmp, "site.json"), "utf8"));
	assert.equal(site.build, build);
	assert.equal(site.release, release);
	unpack(await file("page-" + build + ".tar", pageSum), join(tmp, "p"));
	const manifest = await file("release-" + release + ".json", release);
	const content = join(tmp, "c");
	mkdirSync(join(content, release), { recursive: true });
	writeFileSync(join(content, release, "release.json"), manifest);
	const { parts } = JSON.parse(manifest);
	assert.deepEqual(Object.keys(parts).sort(), Object.keys(sums).sort());
	for (const [digest, sum] of Object.entries(sums)) {
		unpack(await file("part-" + digest + ".tar", sum), content);
		checkPart(content, digest, parts[digest]);
	}
	renameSync(tmp, out);
	console.log("Restored public build " + build + " and all five verified parts.");
} finally { rmSync(tmp, { recursive: true, force: true }); }
