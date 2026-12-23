// SPDX-License-Identifier: 0BSD
// All that depends on the operating system of the host is behind this module:
// linux.mjs and windows.mjs. Each function can give a promise.
//
//   new Group(profile, options)    a group of processes with limits
//     .start(command, options)     start its first process
//     .cpuUs()                     CPU time of all its processes, ended ones too
//     .usage()                     { footprint, processes, cpuUs, peak, detail },
//                                  and commit on Windows
//     .limits()                    numbers of the group that cost nothing
//     .stop(graceMs)               end all; the number of processes that stayed
//   watch(cpus, ownCpuUs)          start to measure noise; gives a function that
//                                  gives { steal, foreignCpus, load, ... }.
//                                  steal is null when the host cannot know it
//   waitQuiet(limit, minutes)      false when the host did not become quiet
//   lockFile(path)                 { waitedMs, release() }
//   keepAway(cpus)                 the harness itself does not use these CPUs
//   copyCold(from, to, options)    copy, and drop the copy from the file cache
//   dropCache(dir, options)
//   remove(dir, options)
//   browsers()                     paths where a browser can be
//   programVersion(path)
//   stopAll(), cleanUp()           end all groups; remove what a session set
//   stopDead()                     end the groups of sessions that were killed
//   guard()                        for each program that starts groups: a signal
//                                  ends them too, and stopDead() runs first
//
// footprint is the memory, in bytes, that belongs to the group alone and that
// is in RAM or in swap: anonymous and shared memory on Linux (PSS, so a shared
// page counts one time), the private working set on Windows. Pages of files,
// such as the program of the browser, are not in it.
const file = { linux: "./linux.mjs", win32: "./windows.mjs" }[process.platform];
if (!file) throw new Error(`no module for ${process.platform}: write lib/${process.platform}.mjs with the functions in lib/system.mjs`);
export const { Group, UNIT, watch, waitQuiet, lockFile, keepAway, copyCold, dropCache, remove, loads, stopAll, stopDead, cleanUp, programVersion, browsers } = await import(file);

export async function guard() {
	for (const s of ["SIGINT", "SIGTERM", "SIGHUP"])
		process.once(s, async () => {
			await stopAll();
			await cleanUp().catch(() => {});
			process.exit(1);
		});
	const dead = await stopDead();
	if (dead.length) console.error(`stopped what a killed session left: ${dead.join(" ")}`);
}
