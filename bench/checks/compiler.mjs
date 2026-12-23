// SPDX-License-Identifier: 0BSD
// The C compiler as a real program: cc1 is large (30 MB), it computes for a long
// time, and it needs memory that the guest did not have before. deflate.c of
// zlib is not in the profile of a pack. gcc is the same arm64 program in each
// target, so the object file must have the same bytes.
//
// What the rows of the memory say: the private memory of the browser above a
// blank one, after the source is unpacked (before), the largest of the readings
// during a third compilation that is not timed (highest: one reading each half
// second, so a short peak can be missed), and after the clean-up, at once and
// 40 s later. cc1-memory-guest is the largest process of that compilation, as
// the guest counts it.
import { now, sleep } from "../lib/host.mjs";
import { SETTLE_MS } from "./resources.mjs";

const D = "/root/cc";
const MB = 1024 * 1024;
const OBJECT = "OBJECT_HASH";

export async function compiler(c) {
	if (c.target.distro !== "debianwork") throw new Error("the check compiler needs the system debianwork (tools/setup.sh debianwork)");
	await c.exec(`rm -rf ${D} && mkdir ${D} && tar -xzf /root/work/zlib.tar.gz -C ${D} --strip-components=1`);
	if (!Number.isFinite(c.blank?.footprint)) throw new Error("the check compiler needs the memory of a blank browser");
	const own = async () => (await c.target.stats()).footprint - c.blank.footprint;
	const mib = (id, bytes, more = {}) => c.record(id, { unit: "MiB", value: bytes / MB, ...more });
	await sleep(SETTLE_MS);
	await mib("cc1-memory-before", await own());

	const known = { self: true, unit: "s", value: (ms) => ms / 1000, timeoutMs: 600_000 };
	// The start of the program without work.
	for (const turn of ["first", "later"]) await c.timed(`cc1-start-${turn}`, `cd ${D} && echo "int x;" >x.c && gcc -c x.c -o x.o && echo made`, { ...known, unit: "ms", value: (ms) => ms, check: (s) => s === "made\n" });
	for (const turn of ["first", "later"]) {
		await c.exec(`rm -f ${D}/deflate.o`);
		await c.timed(`cc1-deflate-${turn}`, `cd ${D} && gcc -O2 -c deflate.c`, { ...known, verify: `sha256sum <${D}/deflate.o`, check: (s) => s.startsWith(OBJECT) });
	}

	// The same work again, not timed, because reading the memory costs time.
	// ru_maxrss is what the guest gave to cc1; the other value is the browser.
	const python = `import resource, subprocess; subprocess.run(["gcc", "-O2", "-c", "deflate.c"], check=True, cwd="${D}"); print(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)`;
	let running = true;
	const job = c.exec(`python3 -c '${python}'`).finally(() => (running = false));
	const ended = job.catch(() => {}); // before the first reading: the job can fail during it
	let most = 0;
	let readings = 0;
	for (; running; readings++) {
		most = Math.max(most, await own());
		await Promise.race([ended, sleep(500)]);
	}
	const inside = Number((await job).stdout.trim());
	if (!(inside > 10_000) || readings < 3) throw new Error(`cc1: ${inside} KiB, ${readings} readings`);
	await mib("cc1-memory-guest", inside * 1024);
	await mib("cc1-memory-highest", most, { readings });

	// How much of it comes back, at once and after 40 s without input.
	await c.exec(`rm -rf ${D} && sync && echo 3 >/proc/sys/vm/drop_caches`);
	const t0 = now();
	await sleep(SETTLE_MS);
	const after = await own();
	await sleep(Math.max(0, 40_000 - (now() - t0)));
	const rest = await own();
	await c.exec("true"); // a dead guest has a small footprint
	await mib("cc1-memory-after", after);
	await mib("cc1-memory-rest", rest);
}
