// SPDX-License-Identifier: 0BSD
/**
 * The limits of a measured group. A CPU list hides the other CPUs from
 * Chromium; a CPU quota does not. On the Linux host, CPUs 0 and 2 are two
 * cores, and 0 and 1 are two threads of one core.
 *
 * cpuWeight: a group with a CPU list gets these CPUs before other programs.
 * Without it, a build on a shared host takes a part of them.
 *
 * P0, P0C and L4 work on each system. P1, P2 and P3 need Linux. In P3 the
 * browser needs more memory than it gets, so the system must page: this is the
 * PC with 4 GB on which other programs have the rest. It uses the swap that the
 * host has, and changes nothing on the host. The others need
 * Windows. They are stress tests on a server, not a laptop: they show in which
 * direction a weak PC changes a result. slow, cpuRate and commitMax are in
 * lib/windows.mjs. slow 0.6 makes each CPU 2.5 times slower. That is about the
 * step from the server to a Celeron N4020 or a Core i3-7020U.
 *
 * deviceMemory is what a browser on such a PC reports (GB). A memory limit does
 * not change what Chromium reads, so the page gets the value from here.
 */
export const PROFILES = {
	P0: { title: "No limit", cpus: null },
	P0C: { title: "2 CPUs, no memory limit, normal disk", cpus: [0, 2], cpuWeight: 10_000 },
	L4: { title: "2 CPUs, the guest size of a PC with 4 GB, no memory limit, normal disk", cpus: [0, 2], cpuWeight: 10_000, deviceMemory: 4 },
	"L4-slow": { title: "STRESS TEST. L4, and a helper takes 60% of each of the 2 CPUs", cpus: [0, 2], cpuWeight: 10_000, deviceMemory: 4, slow: 0.6 },
	"L4-rate": { title: "STRESS TEST. L4, and the browser gets at most half a CPU in total", cpus: [0, 2], cpuWeight: 10_000, deviceMemory: 4, cpuRate: 0.5 },
	"L4-memory": { title: "STRESS TEST. L4, and the browser can commit at most 1 GiB", cpus: [0, 2], cpuWeight: 10_000, deviceMemory: 4, commitMax: "1024M" },
	"laptop-4gb": { title: "STRESS TEST, not a laptop. L4, a helper takes 60% of each of the 2 CPUs, at most 1 GiB of commit", cpus: [0, 2], cpuWeight: 10_000, deviceMemory: 4, slow: 0.6, commitMax: "1024M" },
	P1: { title: "2 CPUs, 2 GiB, swap 4 GiB, disk and swap with 8 ms delay", cpus: [0, 2], cpuWeight: 10_000, memoryMax: "2G", swapMax: "4G", slowDisk: true, deviceMemory: 4 },
	P3: { title: "STRESS TEST. 2 CPUs, 640 MiB for the complete browser and its file cache, the rest goes to the swap of the host (a fast disk)", cpus: [0, 2], cpuWeight: 10_000, memoryMax: "640M", swapMax: "4G", deviceMemory: 4 },
	P2: { title: "2 CPUs, 1 GiB, no swap, disk with 8 ms delay", cpus: [0, 2], cpuWeight: 10_000, memoryMax: "1G", swapMax: "0", slowDisk: true, deviceMemory: 4 },
};
