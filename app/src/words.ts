// SPDX-License-Identifier: 0BSD
// All text that a user sees after the start of the page, in one place. Plain
// words, short sentences, and always what to do next.

import type { NetReport } from "./net-worker.ts";
import type { Step } from "./session.ts";

export const size = (n: number): string => {
	if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
	if (n >= 10e6 || n === 0) return `${Math.round(n / 1e6)} MB`;
	return n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
};

export const STEPS: Record<Exclude<Step, "ready">, string> = {
	kernel: "Get the Linux kernel",
	disk: "Open the disk",
	memory: "Get the system, ready to run",
	boot: "Start the system",
	name: "Give this Linux its own name and keys",
};

export const NET = {
	none: "Internet: web names only",
	off: "Internet: off",
	on: "Internet: on",
	down: "Internet: the relay does not answer",
};

export function netWord(r: NetReport | null, online: boolean): string {
	if (!online) return NET.off;
	return NET[r?.relay ?? "on"];
}

/** What works without a relay. `mirror`: the site has a package mirror that a page can read. */
export const noRelayText = (mirror: boolean): string => mirror
	? "This page has no relay. Linux can install programs with apt and read a few web sites that allow it. Other connections, for example those of git and ssh, do not work until you set a relay."
	: "This page has no relay. Linux can look up names and read a few web sites that allow it. Other connections, for example those of apt, git and ssh, do not work until you set a relay.";
export const RELAY_DOWN = "The relay does not answer now, so programs in Linux cannot make new connections. Names and a few web sites still work. Linux tries the relay again by itself.";
export const refusedText = (host: string, port: number): string => `A program in Linux tried to reach ${host}, port ${port}. This page has no relay, so it cannot make that connection.`;

export const MSG = {
	restart: "Linux starts again.",
	fault: "Linux stopped because of a fault and starts again. Your files are on the disk.",
	off: "Linux is off. Your files are on the disk of this browser.",
	cold: "The tab ended before Linux was saved. Linux started again from its disk, and the programs that ran have ended.",
	asleep: "Linux is saved and uses no memory. Click here or press a key to go on.",
	saving: "Saving Linux.",
	moved: "Linux now runs in another tab.",
	failed: "Linux could not start.",
	offline: "There is no internet connection, and this browser does not have the files of Linux yet. Connect once, and start again.",
	inUse: "The files of Linux are in use by another tab. Close the other tabs of this site, and try again.",
	storageDamaged: "The disk of this Linux is damaged and cannot be opened.",
	eraseHow: "You can erase it and start with a new Linux, or put a saved Linux in its place.",
	notKept: "The browser can delete this Linux when the drive of this PC is almost full. Many browsers keep the files of a page that is installed as an app. A copy in a file is always safe.",
	kept: "The browser keeps this Linux now, also when the drive of this PC is almost full.",
	notPromised: "The app is installed, but the browser still does not promise to keep this Linux. Save it to a file from time to time.",
	notify: "Linux worked while you could not see this tab. If you allow notifications, the browser does not stop it in the background, and Linux tells you when a long job is done.",
	jobDone: "The job in Linux is done.",
	low: "The drive of this PC is almost full. Linux can still write a little. Make space on the drive.",
	stalled: "The drive of this PC is full. Programs in Linux that write wait now and lose nothing. Make space on the drive, then click \"Try again\".",
	diskError: "The browser reported a fault of the drive. Linux can read its files but not write. Save this Linux to a file now.",
	saved: "Saved. The file has all files and programs of this Linux. It does not have the programs that run now.",
	badFile: "This file is not a complete saved Linux. Nothing was changed.",
	otherDisk: "This file is a disk, but not of this Linux. Nothing was changed.",
	memory: "Linux gets this much memory at its next start. It takes only what its programs use. More memory is for large programs.",
	otherVersion: "This saved Linux needs a version of the system that this site does not have. Nothing was changed.",
};

/** The reason of a failure in words, from the error that stopped the start. */
export function whyFailed(e: Error, online: boolean): string {
	const m = `${e.name} ${e.message}`;
	if (/DiskInUse|in use|is open in (a different|another)/.test(m)) return MSG.inUse;
	if (/CorruptDisk|superblock is damaged|checkpoints are damaged|segment files are missing/.test(m)) return `${MSG.storageDamaged} ${MSG.eraseHow}`;
	if (/QuotaExceeded|quota/i.test(m)) return MSG.stalled;
	if (!online || /Failed to fetch|NetworkError|HTTP \d|did not arrive/.test(m)) return online ? "The site did not send a file of Linux. Try again in a minute." : MSG.offline;
	if (/memory|allocat/i.test(m)) return "This PC does not have enough free memory for Linux now. Close other programs or tabs, and try again.";
	return "Linux stopped each time it started.";
}
