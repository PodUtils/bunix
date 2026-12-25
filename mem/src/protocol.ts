// SPDX-License-Identifier: 0BSD
/**
 * The number of the messages between a page and the kernel's worker of a
 * release (serve-vm.ts). A machine keeps its release, so a new page can meet
 * an old worker. Raise it with each change that an old side does not
 * understand.
 */
export const PROTOCOL = 3;

/**
 * The result of a save at the end of the page. 0: none yet.
 *   SAVED    it is on the drive, and proven
 *   FAILED   there is no save of now
 *   WRITTEN  it is in its file, and the next visit checks it
 *   OLDER    the guest could not stand still in the moments after its return. The save that it came from stays good, because no change of the disk has passed. What programs did by themselves since then is not in it
 */
export const SAVED = 1, FAILED = 2, WRITTEN = 3, OLDER = 4;
