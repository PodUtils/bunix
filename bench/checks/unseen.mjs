// SPDX-License-Identifier: 0BSD
// The set "unseen": jobs for a fair test of a build with packs. A pack is made
// from a profile of programs that ran. The programs of this set (gcc, python3,
// git, node) can be in it, but not these jobs or their inputs. When a pack is
// made from one of them, replace the job: the inputs are not on the disk of the
// guest, they come from $BENCH_WORK/unseen (tools/setup.sh makes it).
// Each job knows its answer, so no native output is necessary.
import { join } from "node:path";

const U = "/root/unseen";
const JOBS = {
	// make also runs the tests: it packs and unpacks three files and compares.
	c: { cmd: `cd ${U}/src && make clean >/dev/null && make >/tmp/make.log 2>&1 && ls -1 bzip2 libbz2.a && ./bzip2 -c words0 >/tmp/words.bz2 && ./bzip2 -dc /tmp/words.bz2 >/tmp/words && cmp /tmp/words words0 && grep -c ^cmp /tmp/make.log`, answer: "bzip2\nlibbz2.a\n6\n" },
	python: { cmd: `python3 ${U}/job.py ${U}/src/manual.xml`, answer: "e3701df81b82a3ac 1161 2277\n" },
	git: { cmd: `sh ${U}/job.sh ${U}/src0 ${U}/repo`, answer: "1572\n 4 files changed, 299 insertions(+)\nc860581586097c8a77f7c898a2f54a8e2929bf01\n" },
	node: { cmd: `node ${U}/job.mjs ${U}/src0`, answer: "b893de70bfa22ef2 42886 1185 31 Int32:314\n" },
};

export async function unseen(c) {
	if (c.target.distro !== "debianwork") throw new Error("the check unseen needs the system debianwork (tools/setup.sh debianwork)");
	await c.exec(`mkdir -p ${U}`);
	for (const f of ["job.py", "job.mjs", "job.sh", "src.tar.gz"]) await c.put(join(c.target.env.work, "unseen", f), `${U}/${f}`);
	await c.exec(`cd ${U} && tar -xzf src.tar.gz && cp -r src src0`);
	for (const [name, { cmd, answer }] of Object.entries(JOBS)) {
		if (!c.wants(name)) continue;
		for (const turn of ["first", "later"])
			await c.timed(`unseen-${name}-${turn}`, cmd, { unit: "s", value: (ms) => ms / 1000, timeoutMs: 900_000, self: true, check: (s) => s === answer });
	}
}
