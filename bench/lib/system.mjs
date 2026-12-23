// SPDX-License-Identifier: 0BSD
// All that depends on the operating system of the host is behind this module.
// linux.mjs is complete. windows.mjs says what to write for Windows.
//
//   new Group(profile, options)    a group of processes with limits
//     .start(command, options)     start its first process
//     .cpuUs()                     CPU time of all its processes, ended ones too
//     .usage()                     { footprint, processes, cpuUs, peak, detail }
//     .stop(graceMs)               end all; the number of processes that stayed
//   watch(cpus, ownCpuUs)          start to measure noise; returns a function
//                                  that gives { steal, stealTicks, foreignCpus, load }
//   waitQuiet(limit, minutes)      false when the host did not become quiet
//   lockFile(path)                 { waitedMs, release() }
//   keepAway(cpus)                 the harness itself does not use these CPUs
//   copyCold(from, to, options)    copy, and drop the copy from the file cache
//   dropCache(dir, options)
//   remove(dir, options)
//   stopAll(), cleanUp()           end all groups; remove what a session set
//
// footprint is the memory, in bytes, that the host gets back when the group
// ends: PSS and swap on Linux, private memory on Windows. It never counts a
// shared page two times.
const file = { linux: "./linux.mjs", win32: "./windows.mjs" }[process.platform];
if (!file) throw new Error(`no module for ${process.platform}: write lib/${process.platform}.mjs with the functions in lib/system.mjs`);
export const { Group, UNIT, watch, waitQuiet, lockFile, keepAway, copyCold, dropCache, remove, loads, stopAll, cleanUp } = await import(file);
