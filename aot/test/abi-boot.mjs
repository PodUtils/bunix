// SPDX-License-Identifier: 0BSD
// Run the ABI guest on the release kernel before and after each late pack load.
// Usage: node abi-boot.mjs SDK KERNEL IMAGE IMAGE_JSON ABI_GUEST_DIR
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createReadStream, readFileSync} from "node:fs";
import path from "node:path";
import {pathToFileURL} from "node:url";

const [src, kernel, image, config, fixtures] = process.argv.slice(2);
if (!fixtures) throw Error("supply SDK KERNEL IMAGE IMAGE_JSON ABI_GUEST_DIR");
const sdk = await import(pathToFileURL(path.resolve(src, "js/node.ts")));
const mod = await WebAssembly.compile(readFileSync(kernel));
const template = await sdk.readKwsparse(sdk.bundledBoot(mod).datadisk);
const disk = new sdk.CowDisk(sdk.SparseBase.fromKwsparse(template));
const hash = createHash("sha256");
for await (const chunk of createReadStream(image)) hash.update(chunk);
const vm = await sdk.createKernel({worker: false, kernel: mod, disks: [disk], cpus: 1, memoryMiB: 512,
    distro: {kind: "file", path: path.resolve(image), readOnly: true, sha256: hash.digest("hex")},
    cmdline: JSON.parse(readFileSync(config, "utf8")).cmdline});

async function exec(name, args) {
    const r = await vm.exec(name, args, {user: "root", timeout: 180000});
    assert.equal(r.exitCode, 0, r.stderr);
    assert.ok(!r.signal);
    return r.stdout;
}

try {
    assert.equal((await exec("systemctl", ["is-system-running", "--wait"])).trim(), "running");
    const bytes = readFileSync(path.join(fixtures, "guest"));
    const file = "/run/aot-abi-guest";
    await exec("bash", ["-ec", `base64 -d <<< "${bytes.toString("base64")}" > ${file}; chmod 700 ${file}`]);
    assert.equal((await exec("sha256sum", [file])).split(" ")[0], createHash("sha256").update(bytes).digest("hex"));

    for (const [active, name] of [null, "foreign", "guest"].entries()) {
        if (name) {
            const pack = await WebAssembly.compile(readFileSync(path.join(fixtures, name + ".pack", "pack.wasm")));
            vm.addPacks([pack]);
        }
        const before = vm.stats().packs.insns;
        assert.equal(await exec(file, []), "ready\n");
        const stats = vm.stats().packs;
        assert.deepEqual(stats.errors, []);
        assert.equal(stats.active, active);
        const instructions = stats.insns - before;
        if (active === 2) assert.ok(instructions > 0, "the late matching pack did not run");
        else assert.equal(instructions, 0);
        console.log(`${active} active packs, ${instructions} translated instructions`);
    }
} finally {
    vm.stop();
    await vm.exited;
}
