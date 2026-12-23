// SPDX-License-Identifier: 0BSD
// Names. A disk belongs to a machine, and a machine has an id. The place of
// the files, the lock and the channel to the page all come from this id, so
// one site can have many machines.

/** Which disk: the id of its machine, and its name in the machine. */
export interface DiskRef {
	machine: string;
	/** Default: `main`. */
	disk?: string;
}

/** 32 random hexadecimal digits: an id for a machine or a disk. */
export const newId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

/** A name is a part of a path, so it has only these characters. */
export function checkName(s: string): string {
	if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(s)) throw new TypeError(`bad name ${JSON.stringify(s)}: use 1 to 64 of a-z, 0-9 and -`);
	return s;
}

/** The same text for the same disk, on each side: MACHINE/DISK. */
export const labelOf = (r: DiskRef): string => `${checkName(r.machine)}/${checkName(r.disk ?? "main")}`;
