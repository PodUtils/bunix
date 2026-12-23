// SPDX-License-Identifier: 0BSD
/**
 * The limits of a measured group. A CPU list hides the other CPUs from
 * Chromium; a CPU quota does not. On the Linux host, CPUs 0 and 2 are two
 * cores, and 0 and 1 are two threads of one core.
 *
 * cpuWeight: a group with a CPU list gets these CPUs before other programs.
 * Without it, a build on a shared host takes a part of them.
 *
 * P0, P0C and L4 work on each system. P1 and P2 need Linux.
 *
 * deviceMemory is what a browser on such a PC reports (GB). A memory limit does
 * not change what Chromium reads, so the page gets the value from here.
 */
export const PROFILES = {
	P0: { title: "No limit", cpus: null },
	P0C: { title: "2 CPUs, no memory limit, normal disk", cpus: [0, 2], cpuWeight: 10_000 },
	L4: { title: "2 CPUs, the guest size of a PC with 4 GB, no memory limit, normal disk", cpus: [0, 2], cpuWeight: 10_000, deviceMemory: 4 },
	P1: { title: "2 CPUs, 2 GiB, swap 4 GiB, disk and swap with 8 ms delay", cpus: [0, 2], cpuWeight: 10_000, memoryMax: "2G", swapMax: "4G", slowDisk: true, deviceMemory: 4 },
	P2: { title: "2 CPUs, 1 GiB, no swap, disk with 8 ms delay", cpus: [0, 2], cpuWeight: 10_000, memoryMax: "1G", swapMax: "0", slowDisk: true, deviceMemory: 4 },
};
