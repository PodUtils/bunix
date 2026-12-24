// SPDX-License-Identifier: 0BSD
// Run an offline Firefox screenshot in the guest. The data disk is disposable.
// --record writes a profile after a successful run. --elf copies the guest's
// libxul.so to a new file. --pack checks an explicitly loaded application pack.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createReadStream, mkdtempSync, readFileSync, openSync, closeSync, writeFileSync, linkSync, rmSync} from "node:fs";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {parseArgs} from "node:util";

const {values: opt} = parseArgs({options: Object.fromEntries(
	["src", "bundle", "image", "cmdline", "record", "elf", "pack"].map(name => [name, {type: "string"}])
)});
for (const name of ["src", "bundle", "image", "cmdline"]) if (!opt[name]) throw Error(`missing --${name}`);
if (opt.record && opt.pack) throw Error("record the interpreter without a pack");
const sdk = await import(pathToFileURL(path.resolve(opt.src, "js/node.ts")));
const mod = await WebAssembly.compile(readFileSync(opt.bundle));
const template = await sdk.readKwsparse(sdk.bundledBoot(mod).datadisk);
const disk = new sdk.CowDisk(sdk.SparseBase.fromKwsparse(template));
const hash = createHash("sha256");
for await (const chunk of createReadStream(opt.image)) hash.update(chunk);
const packs = opt.pack ? [await WebAssembly.compile(readFileSync(opt.pack))] : [];
const vm = await sdk.createKernel({worker: false, kernel: mod, disks: [disk], cpus: 1, memoryMiB: 1536,
	distro: {kind: "file", path: path.resolve(opt.image), readOnly: true, sha256: hash.digest("hex")},
	cmdline: readFileSync(opt.cmdline, "utf8").trim(), jit: !opt.record,
	packs: {packs, record: Boolean(opt.record)}});

async function exec(program, args, user = "root", timeout = 240000) {
	const r = await vm.exec(program, args, {user, timeout});
	if (r.exitCode !== 0 || r.signal) throw Error(`${program} exited ${r.exitCode ?? r.signal}: ${r.stderr.slice(-1200)}`);
	return r.stdout;
}

async function newFile(out, write) {
	const tmp = mkdtempSync(path.join(path.dirname(path.resolve(out)), ".firefox-"));
	const file = path.join(tmp, "output");
	try {
		await write(file);
		linkSync(file, out);
	} finally { rmSync(tmp, {recursive: true, force: true}); }
}

// Check each chunk and the whole file before publishing the extracted ELF.
async function copyLibrary(out) {
	const lib = "/usr/lib/firefox-esr/libxul.so";
	const digest = (await exec("sha256sum", [lib])).split(" ")[0];
	const size = Number((await exec("stat", ["-Lc", "%s", lib])).trim());
	assert.ok(Number.isSafeInteger(size) && size > 0);
	await newFile(out, async file => {
		const sum = createHash("sha256");
		const fd = openSync(file, "wx");
		try {
			const block = 192 * 1024;
			for (let off = 0; off < size; off += block) {
				const text = await exec("bash", ["-c", `set -o pipefail; dd if=${lib} bs=${block} skip=${off / block} count=1 status=none | base64 -w0`]);
				const chunk = Buffer.from(text, "base64");
				assert.equal(chunk.length, Math.min(block, size - off));
				sum.update(chunk);
				writeFileSync(fd, chunk);
			}
		} finally { closeSync(fd); }
		assert.equal(sum.digest("hex"), digest);
	});
	console.log(`libxul.so ${size} bytes sha256 ${digest}`);
}

try {
	assert.equal((await exec("systemctl", ["is-system-running", "--wait"])).trim(), "running");
	const before = vm.stats().packs.insns;
	const t = performance.now();
	const source = readFileSync(new URL("firefox.py", import.meta.url), "utf8");
	const output = await exec("python3", ["-c", source], "user", 660000);
	assert.equal(output.trim(), "320 x 200 PNG with the expected page colour");
	const ms = Math.round(performance.now() - t);
	const stats = vm.stats().packs;
	assert.equal(stats.errors.length, 0, JSON.stringify(stats.errors));
	assert.equal(stats.active, packs.length);
	assert.equal(stats.insns > before, Boolean(opt.pack));
	if (opt.record) {
		assert.ok(Object.keys(stats.profile?.counts ?? {}).length > 0, "empty Firefox profile");
		await newFile(opt.record, file => writeFileSync(file, JSON.stringify(stats.profile)));
	}
	console.log(JSON.stringify({output: output.trim(), ms, active: stats.active, instructions: stats.insns - before}));
	if (opt.elf) await copyLibrary(opt.elf);
} finally { vm.stop(); await vm.exited; }
