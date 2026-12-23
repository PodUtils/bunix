// SPDX-License-Identifier: 0BSD
// Checks that other work packages own. They have a name and a method here, so
// a report shows that they are missing. run.mjs refuses to run them.
export const STUBS = {
	systemd: {
		stub: true,
		title: "boot to multi-user.target",
		method: "A unit with After=multi-user.target writes a marker to the console. The page records performance.now() when it sees the marker. " +
			"systemctl --failed must be empty. 10 new boots. Use c.record('systemd-boot', { unit: 'ms', value }).",
	},
	durability: {
		stub: true,
		title: "no loss of data that the guest synced",
		method: "The guest writes numbered files with a checksum, calls fsync and prints each number. The harness stops the power, not the process: " +
			"dm-log-writes below the profile, a replay to each flush, then e2fsck -fn and a check of each printed number. " +
			"A kill of the process proves nothing: the page cache of the host stays.",
	},
};
