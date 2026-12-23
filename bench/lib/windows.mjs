// SPDX-License-Identifier: 0BSD
// NOT WRITTEN. The functions of lib/system.mjs for a Windows host. Nothing here
// was run; the notes say which counter is the equal of the Linux one.
//
//   Group      a job object (CreateJobObject, AssignProcessToJobObject). Limits:
//              JOB_OBJECT_LIMIT_AFFINITY (cpus), JOB_OBJECT_LIMIT_JOB_MEMORY
//              (memoryMax; it limits the commit, not the resident memory).
//   cpuUs      JobObjectBasicAccountingInformation, TotalUserTime plus
//              TotalKernelTime. It counts processes that ended.
//   usage      footprint: the sum of the private commit of the processes
//              (PROCESS_MEMORY_COUNTERS_EX.PrivateUsage). detail: the sum of the
//              private working set (PROCESS_MEMORY_COUNTERS_EX2, or the counter
//              "Working Set - Private"), which shows what is in RAM now. The
//              working set counts shared pages many times; do not add it up.
//              peak: PeakJobMemoryUsed.
//   watch      GetSystemTimes for the busy time. There is no steal time in a
//              Windows guest: return steal null, and measure the noise with A
//              against A.
//   lockFile   open a file with no sharing, and try again until it opens.
//   dropCache  open each file with FILE_FLAG_NO_BUFFERING; that drops its cache.
//
// A run with Edge or Chrome needs only Group and these functions: the page, the
// protocol client, the server, the checks and the statistics are portable.
const missing = (name) => () => {
	throw new Error(`lib/windows.mjs: ${name} is not written`);
};
export class Group {
	constructor() {
		missing("Group")();
	}
}
export const UNIT = "podos-bench";
export const [watch, waitQuiet, lockFile, keepAway, copyCold, dropCache, remove, loads, stopAll, cleanUp] = ["watch", "waitQuiet", "lockFile", "keepAway", "copyCold", "dropCache", "remove", "loads", "stopAll", "cleanUp"].map(missing);
