// SPDX-License-Identifier: 0BSD
/**
 * The number of the messages between a page and the kernel's worker of a
 * release (serve-vm.ts). A machine keeps its release, so a new page can meet
 * an old worker. Raise it with each change that an old side does not
 * understand.
 */
export const PROTOCOL = 2;
