// SPDX-License-Identifier: 0BSD
// The limits for the verdict of the set "work". They are fixed before the first
// run, and they do not depend on a result. A change needs a reason in the
// commit message. The numbers are what a person at a slow laptop accepts:
//
//   good    the person waits and does not think about it
//   usable  the person does something else for a moment, and the work goes on
//   more    too slow
//
// Unit: seconds, for one job. For the editor: ms, for 95 of 100 keys.
export const LIMITS = {
	apt: { title: "apt: install 4 small tools", good: 10, usable: 30 },
	git: { title: "git: clone, change, commit, log", good: 10, usable: 30 },
	build: { title: "zlib: configure, make, make test", good: 20, usable: 60 },
	csv: { title: "python3: summary of a CSV file, 100,000 lines", good: 2, usable: 10 },
	npm: { title: "npm install express, run a script", good: 10, usable: 30 },
	search: { title: "grep and find in /usr", good: 3, usable: 10 },
	pack: { title: "tar and zstd: pack 100 MB", good: 10, usable: 30 },
	unpack: { title: "tar and zstd: unpack 100 MB", good: 5, usable: 20 },
	open: { title: "vim: open a C file of 5000 lines", good: 1, usable: 3 },
	key: { title: "vim: key to screen, 95% of the keys", good: 50, usable: 150, unit: "ms" },
};

export const verdict = (job, value) => (value <= LIMITS[job].good ? "good" : value <= LIMITS[job].usable ? "usable" : "too slow");

/** The set "unseen" (checks/unseen.mjs) compares two builds, so it has no limits. */
export const UNSEEN = {
	c: { title: "C: configure-free make and test of a library" },
	python: { title: "python3: graph, text and numbers" },
	git: { title: "git: new repository, 40 commits, blame, gc" },
	node: { title: "node: parse, sort, hash, regular expressions" },
};
