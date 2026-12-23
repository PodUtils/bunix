// SPDX-License-Identifier: 0BSD
// SQLite and file I/O, on the root file system. In a browser guest that is
// ext4 in OPFS; a run starts with a copy that is not in the page cache.
const B = "/root/bench";

export async function sqlite(c) {
	await c.exec(`cat ${B}/speedtest1 >/dev/null`);
	// The program prints its own times from the guest clock: keep the hash only.
	await c.timed("sqlite", `cd ${B} && rm -f t.db && ./speedtest1 --size 10 --verify t.db >/tmp/st.out`, {
		verify: "grep -c . /tmp/st.out; grep -i 'verification hash' /tmp/st.out",
		check: (s) => /verification hash/i.test(s),
	});
	await c.exec(`rm -f ${B}/t.db`);
}

export async function files(c) {
	const per = (n) => ({ unit: "us", value: (ms) => (ms * 1000) / n });
	const flushes = c.diskFlushes();
	await c.exec(`${B}/fbench write /tmp/warm.dat 1 && rm /tmp/warm.dat`);
	await c.timed("file-write", `${B}/fbench write ${B}/new.dat 64`);
	await c.timed("file-read", `${B}/fbench read ${B}/seq.dat 0`);
	await c.timed("file-random-read", `${B}/fbench rand ${B}/rand.dat 1000`, per(1000));
	const before = c.diskFlushes();
	await c.timed("file-sync-write", `${B}/fbench sync ${B}/sync.dat 100`, {
		...per(100),
		// On a private disk the harness can count the flushes that arrive. A
		// guest whose fdatasync does not reach the disk looks fast here, and
		// this number shows it.
		extra: () => (flushes === null ? {} : { flushesPerSync: (c.diskFlushes() - before) / 100 }),
	});
	await c.timed("file-small", `${B}/fbench files ${B}/small 2000`, per(2000));
	await c.exec(`rm -f ${B}/new.dat`);
}
