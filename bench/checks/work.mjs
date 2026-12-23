// SPDX-License-Identifier: 0BSD
// The set "work": jobs that a person does at a terminal, on the Debian image.
// Each job runs two times in a new boot: "first" has cold files and cold code,
// "later" runs the same job again. The result of each job is checked. The jobs
// need no network: the disk has a package repository, a git repository and a
// registry of npm packages (tools/work.sh). A job starts only from its first
// state: it fails when the result of an earlier turn is still there.
const W = "/root/work";
const S = 1000;

export async function work(c) {
	if (c.target.distro !== "debianwork") throw new Error("the check work needs the system debianwork (tools/setup.sh debianwork)");
	const quiet = (cmd) => c.target.exec(cmd, 600_000); // clean-up: the next turn tests its result
	const job = async (name, cmd, { clean, ...options }) => {
		if (!c.wants(name)) return;
		for (const turn of ["first", "later"]) {
			await c.timed(`work-${name}-${turn}`, cmd, { unit: "s", value: (ms) => ms / S, timeoutMs: 900_000, ...options });
			if (clean) await quiet(clean);
		}
	};
	// A job that fails is a result. The next job still runs.

	await quiet("rm -f /tmp/summary.txt");
	await job("csv", `python3 ${W}/report.py ${W}/sales.csv /tmp/summary.txt`, { verify: "cat /tmp/summary.txt && rm /tmp/summary.txt" });

	// The files of /usr are not the same on two CPU types. So a second program
	// counts them in the same guest, and the two counts must be equal.
	await job("search", `grep -rlF "Copyright" /usr/share /usr/lib | wc -l; find /usr -type f -size +100k | wc -l; find /usr -name "*.py" | wc -l`, {
		verify: `python3 ${W}/count.py`, self: true,
		check: (s) => {
			const n = s.trim().split(/\s+/).map(Number);
			return n.length === 6 && n[0] > 100 && n.slice(0, 3).join() === n.slice(3).join();
		},
	});

	const apt = `apt-get -qq -o Dir::Etc::sourcelist=${W}/repo.list -o Dir::Etc::sourceparts=/dev/null -o APT::Sandbox::User=root`;
	// Not tmux: the published image of the guest has it already.
	await job("apt", `export DEBIAN_FRONTEND=noninteractive; ! command -v rg && ! command -v jq && ! command -v sqlite3 && ${apt} update && ${apt} install -y jq ripgrep sqlite3 >/dev/null 2>&1 && rg --version | head -n 1 && sqlite3 :memory: "select 6*7" && echo "{\\"a\\":[1,2]}" | jq -c .a`, {
		self: true, // the answer is known
		check: (s) => /^ripgrep 14\.1\.1.*\n42\n\[1,2\]\n$/.test(s),
		clean: `${apt} purge -y jq ripgrep sqlite3 >/dev/null 2>&1; ${apt} autoremove -y >/dev/null 2>&1`,
	});

	const id = "-c user.name=bench -c user.email=bench@example.invalid";
	await job("git", `rm -rf /root/clone && git clone -q --no-local ${W}/project.git /root/clone 2>/dev/null && cd /root/clone && sed -i s/redis/Redis/g README.md src/server.c && git add -A && git ${id} commit -qm change && git log --oneline | wc -l && s=$(git status --porcelain) && printf %s "$s" | wc -l`, {
		verify: 'cd /root/clone && git rev-parse "HEAD^{tree}" && git fsck >/tmp/fsck 2>/dev/null && wc -l </tmp/fsck',
	});

	await job("build", `rm -rf /root/zlib && mkdir /root/zlib && cd /root/zlib && tar -xzf ${W}/zlib.tar.gz --strip-components=1 && ./configure >/dev/null && make -s -j$(nproc) >/dev/null 2>&1 && make -s test >/tmp/zlib.log 2>&1 && grep OK /tmp/zlib.log`, {
		check: (s) => (s.match(/zlib.* test OK/g) ?? []).length >= 2,
	});

	if (c.wants("npm")) await quiet(`python3 ${W}/loopback.py; cd ${W}/npm && (setsid node registry.mjs </dev/null >/dev/null 2>&1 &); for i in $(seq 100); do node ping.mjs && break; sleep 0.2; done; rm -rf /root/.npm`);
	await job("npm", "rm -rf /root/app && mkdir /root/app && cd /root/app && cp /root/work/npm/app/* . && npm install --registry http://127.0.0.1:4873 --no-audit --no-fund --no-update-notifier >/dev/null && ls node_modules | wc -l && node app.mjs", {
		check: (s) => /^\d+\nhello 42\n$/.test(s),
	});
	if (c.wants("npm")) await quiet("pkill -f registry.mjs");

	await job("pack", `cd ${W} && tar --sort=name --zstd -cf /root/t.tar.zst tree`, { verify: "zstd -dc /root/t.tar.zst | tar -xOf - | sha256sum" });
	await job("unpack", "rm -rf /root/out && mkdir /root/out && tar -xf /root/t.tar.zst -C /root/out", { verify: `diff -r ${W}/tree /root/out/tree && cd /root/out && find . -type f | LC_ALL=C sort | xargs cat | sha256sum` });

	if (c.wants("vim")) await editor(c);
}

/** The text that the harness types: 200 characters of C, without a new line. */
export const TEXT = "static int check(const char *name, int value) { return name != 0 && value >= 0 ? table[value % 64] : -1; } ".repeat(2).slice(0, 200);

/**
 * vim in a terminal of 120 x 40. The harness presses a key, waits until the
 * screen shows it, waits 50 ms, and presses the next one. In a browser the
 * screen is xterm.js, and the time ends at the frame after it drew the answer.
 * On the host there is no screen: the time ends at the answer of the program.
 * The time to open starts before the program does.
 */
async function editor(c) {
	for (const turn of ["first", "later"]) {
		await c.exec(`cp ${W}/table.c /root/edit.c`);
		const stop = await c.watch();
		const t = await c.target.type("vim", ["/root/edit.c"], { before: "Go", text: TEXT, after: "\u001b:wq\r" });
		const noise = await stop();
		// The file is the old one with one new line at its end.
		const same = await c.target.exec(`{ cat ${W}/table.c; printf "%s\\n" '${TEXT}'; } | cmp - /root/edit.c`);
		const failed = same.exit === 0 ? undefined : `the file has a false text: ${same.stdout}${same.stderr}`.slice(0, 300);
		const sorted = t.delays.toSorted((a, b) => a - b);
		const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
		await c.record(`work-open-${turn}`, { unit: "s", value: t.openMs / S, noise, failed });
		await c.record(`work-key-${turn}`, { unit: "ms", value: at(0.95), median: at(0.5), highest: sorted.at(-1), answerMedian: t.answers.toSorted((a, b) => a - b)[Math.floor(t.answers.length / 2)], keys: sorted.length, screen: t.screen, noise, failed });
	}
}
