// SPDX-License-Identifier: 0BSD
// The C compiler as a real program: cc1 is large (30 MB), it computes for a long
// time, and it needs memory that the guest did not have before. deflate.c of
// zlib is not in the profile of a pack. gcc is the same arm64 program in each
// target, so the object file must have the same bytes.
import { now, sleep } from "../lib/host.mjs";
import { SETTLE_MS } from "./resources.mjs";

const D = "/root/cc";
const MB = 1024 * 1024;
const OBJECT = "OBJECT_HASH";

export async function compiler(c) {
	if (c.target.distro !== "debianwork") throw new Error("the check compiler needs the system debianwork (tools/setup.sh debianwork)");
	await c.exec(`rm -rf ${D} && mkdir ${D} && tar -xzf /root/work/zlib.tar.gz -C ${D} --strip-components=1`);
	const own = async () => (await c.target.stats()).footprint - (c.blank?.footprint ?? 0);
	const mib = (id, bytes, more = {}) => c.record(id, { unit: "MiB", value: bytes / MB, ...more });
	await sleep(SETTLE_MS);
	await mib("cc1-memory-before", await own());

	const known = { self: true, unit: "s", value: (ms) => ms / 1000, timeoutMs: 600_000 };
	// The start of the program without work.
	for (const turn of ["first", "later"]) await c.timed(`cc1-start-${turn}`, `cd ${D} && echo "int x;" >x.c && gcc -c x.c -o x.o && echo made`, { ...known, unit: "ms", value: (ms) => ms, check: (s) => s === "made\n" });
	const cmd = `cd ${D} && rm -f deflate.o && gcc -O2 -c deflate.c && sha256sum deflate.o`;
	for (const turn of ["first", "later"]) await c.timed(`cc1-deflate-${turn}`, cmd, { ...known, check: (s) => s.startsWith(OBJECT) });

	// The same work again, not timed, because reading the memory costs time.
	// ru_maxrss is what the guest gave to cc1; the other value is the browser.
	const python = `import resource, subprocess; subprocess.run(["gcc", "-O2", "-c", "deflate.c"], check=True, cwd="${D}"); print(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)`;
	let running = true;
	const job = c.exec(`python3 -c '${python}'`).finally(() => (running = false));
	let most = 0;
	let readings = 0;
	for (; running; readings++) {
		most = Math.max(most, await own());
		await Promise.race([job.catch(() => {}), sleep(500)]);
	}
	const inside = Number((await job).stdout.trim());
	if (!(inside > 10_000) || readings < 3) throw new Error(`cc1: ${inside} KiB, ${readings} readings`);
	await mib("cc1-memory-guest", inside * 1024);
	await mib("cc1-memory-highest", most, { readings });

	// How much of it comes back, at once and after 40 s without input.
	const t0 = now();
	await c.exec(`rm -rf ${D}; sync; echo 3 >/proc/sys/vm/drop_caches`);
	await sleep(SETTLE_MS);
	await mib("cc1-memory-after", await own());
	await sleep(Math.max(0, 40_000 - (now() - t0)));
	await mib("cc1-memory-rest", await own());
	await c.exec("true"); // a dead guest has a small footprint
}
