// SPDX-License-Identifier: 0BSD
// All text that a user sees after the start of the page. Plain words, short
// sentences, and always what to do next. The parts give codes
// (mem/src/codes.ts); this table has the sentences for them. Another
// language is another table with the same names.

import type { Code } from "../../mem/src/codes.ts";
import type { NetReport, Way } from "./net-worker.ts";
import type { Step } from "./session.ts";

export const size = (n: number): string => {
	if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
	if (n >= 10e6 || n === 0) return `${Math.round(n / 1e6)} MB`;
	return n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
};

const EN = {
	steps: {
		kernel: "Get the Linux kernel",
		disk: "Open the disk",
		memory: "Get the system, ready to run",
		boot: "Start the system",
		name: "Give this Linux its own name and keys",
	} satisfies Record<Exclude<Step, "ready">, string>,
	net: { none: "Internet: web names only", off: "Internet: off", on: "Internet: on", down: "Internet: the relay does not answer" },

	ways: { own: "The relay from the settings", site: "The relays of this site" } satisfies Record<Way["name"], string>,
	wayState: { ready: "not used yet.", works: "it works.", slow: "it works, but it is slow.", fails: "it does not answer." } satisfies Record<Way["state"], string>,

	/** Bytes of the system that are here, and all of them. `waits`: the site did not give a part. */
	rest: (have: string, all: string, waits: boolean): string => `${have} of ${all} of the system is here${waits ? ". The site does not send the rest now, and the page asks again" : ""}`,
	offlineReady: "It also starts without internet.",
	silent: "The site sends nothing now. Linux waits, and goes on by itself when the next part comes.",
	first: "Linux starts for the first time",
	starts: "Linux starts",
	moves: "Linux moves to this tab",
	opens: "Linux opens from the file",
	older: "Linux opens in the version of the page that made it",
	olderBroken: "There is a Linux from an older version of this site in this browser, and its description cannot be read now. Nothing of it was changed. Load the page again. A new Linux does not touch it.",
	erased: "Linux is erased",
	cannotStart: "Linux cannot start here yet",
	failed: "Linux could not start",
	install: "Install",
	saveFile: "Save to a file",
	setRelay: "Set a relay",
	tryAgain: "Try again",

	restart: "Linux starts again.",
	fault: "Linux stopped because of a fault and starts again. Your files are on the disk.",
	wentBack: "Linux has a new version, but this Linux did not start with it. It runs again with the old one, and nothing is lost.",
	off: "Linux is off. Your files are on the disk of this browser.",
	cold: "The tab ended before Linux was saved. Linux started again from its disk, and the programs that ran have ended.",
	newVersion: "Linux has a new version from this site, and it started again. Your files are here. The programs that ran at your last visit have ended.",
	asleep: "Linux is saved and uses no memory. Click here or press a key to go on.",
	saving: "Saving Linux.",
	staysHere: "Another tab asked for this Linux. It could not be saved, so it stays here and runs on.",
	staysThere: "The other tab could not save Linux, so it runs on there, and nothing is lost.",
	noAnswer: "The other tab does not answer. Perhaps the browser stopped it to save power, or the drive of this PC is slow. Look at that tab first: it goes on when you see it.",
	takeLoses: "You can still use Linux here. Then the programs that are open there end, and what you did not save in them is lost. The files on its disk stay.",
	opening: "Opening the file:",
	notKept: "The browser can delete this Linux when the drive of this PC is almost full. Many browsers keep the files of a page that is installed as an app. A copy in a file is always safe.",
	kept: "The browser keeps this Linux now, also when the drive of this PC is almost full.",
	notPromised: "The app is installed, but the browser still does not promise to keep this Linux. Save it to a file from time to time.",
	notify: "Linux worked while you could not see this tab. If you allow notifications, the browser does not stop it in the background, and Linux tells you when a long job is done.",
	jobDone: "The job in Linux is done.",
	low: "The drive of this PC is almost full. Linux can still write a little. Make space on the drive.",
	stalled: "The drive of this PC is full. Programs in Linux that write wait now and lose nothing. Make space on the drive, then click \"Try again\".",
	diskError: "The browser reported a fault of the drive. Linux can read its files but not write. Save this Linux to a file now.",
	saved: "Saved. The file has all files and programs of this Linux, also its passwords and keys. It does not have the programs that run now.",
	download: "The browser saves the file now. It has all files and programs of this Linux, also its passwords and keys. Look at the download before you erase this Linux: the page cannot see how it ends.",
	stop: "Stop",
	notSynced: "Linux could not write its newest changes to its disk before, so they can be missing in the file.",
	openBeside: "The Linux from the file is in this browser now. Use \"More\" to go to it.",
	staysOpen: "The Linux here could not be saved, so it stays open.",
	badFile: "This file is not a complete saved Linux. Nothing was changed.",
	newerFile: "This file is from a newer version of this site. Nothing was changed.",
	olderFile: "This file is from an old test version of this site, and this version cannot open it. Nothing was changed.",
	openTitle: "Open this saved Linux?",
	openYes: "Open it",
	openWarning: "Its programs run inside that Linux and can use its internet, but they cannot reach this PC or your other Linux machines. If the file is from somebody else, type no password into that Linux.",
	openRelay: "You set a relay of your own: its programs can also reach all that this relay can reach.",
	otherDisk: "This file is a disk, but not of this Linux. Nothing was changed.",
	openOther: "Open Linux",
	lastUsed: "Last used:",
	missingParts: "This saved Linux needs a version of the system that this site does not have. Nothing was changed. A file that was saved \"with the whole system\" opens on any site.",
	noRoomFile: "The drive of this PC does not have enough space for this Linux. Nothing was changed.",
	memory: "Linux gets this much memory at its next start. It takes only what its programs use. More memory is for large programs.",
	relayDown: "The relay does not answer now, so programs in Linux cannot make new connections. Names and a few web sites still work. Linux tries the relay again by itself.",
	desktopFailed: "The desktop did not start. The terminal works as before.",
	didNotWork: "That did not work.",

	/** Why a start or an order failed. */
	codes: {
		"disk-in-use": "The files of Linux are in use by another tab. Close the other tabs of this site, and try again.",
		"disk-none": "The disk of this Linux is not in this browser any more. You can erase what is left and start with a new Linux, or open a saved one.",
		"disk-damaged": "The disk of this Linux is damaged and cannot be opened. You can erase it and start with a new Linux, or put a saved Linux in its place.",
		"disk-other": "This page does not know what the disk in this browser belongs to, so it does not touch it. You can erase it and start with a new Linux.",
		"disk-unsupported": "This Linux was made with a newer version of this site. Load the page again to get that version. Nothing was changed.",
		"disk-full": "The drive of this PC is full. Make space on the drive, and try again.",
		"disk-failed": "The browser reported a fault of the drive.",
		"content-offline": "The site did not answer. Try again in a minute.",
		"content-missing": "The site does not have a file that this Linux needs. Try again later.",
		"content-damaged": "The site sent a file with wrong bytes, and Linux did not use it. Try again in a minute.",
		"no-memory": "This PC does not have enough free memory for Linux now. Close other programs or tabs, and try again.",
		"guest-fault": "Linux stopped each time it started.",
		"guest-silent": "Linux did not answer after its start.",
		"guest-refused": "Linux could not get ready for this.",
		"machine-gone": "The Linux of this address is not in this browser. It was erased, or it is in another browser or on another PC.",
		"release-old": "This Linux was made with an older version of this site and starts only with that version. The site does not have it now. Nothing was changed: try again later.",
		"protocol": "This Linux needs another version of this page. Load the page again.",
		"worker-failed": "The browser did not start a part of this page. Load the page again.",
		"task-stopped": "A program in Linux is stopped, so Linux cannot be saved now.",
	} satisfies Partial<Record<Code, string>> as Partial<Record<Code, string>>,
	unknown: "Linux could not start, and the page does not know why. The details below help to find the reason.",
	offline: "There is no internet connection, and this browser does not have the files of Linux yet. Connect once, and start again.",
};
export type Words = typeof EN;
export const words: Words = EN;

/** The sentence for a code. */
export function say(code: Code, online = true): string {
	if (!online && code.startsWith("content-")) return words.offline;
	return words.codes[code] ?? words.unknown;
}

export function netWord(r: NetReport | null, online: boolean): string {
	return words.net[online ? r?.relay ?? "on" : "off"];
}

/** What works without a relay. `mirror`: the site has a package mirror that a page can read. */
export const noRelayText = (mirror: boolean): string => mirror
	? "This page has no relay. Linux can install programs with apt and read a few web sites that allow it. Other connections, for example those of git and ssh, do not work until you set a relay."
	: "This page has no relay. Linux can look up names and read a few web sites that allow it. Other connections, for example those of apt, git and ssh, do not work until you set a relay.";
export const refusedText = (host: string, port: number): string => `A program in Linux tried to reach ${host}, port ${port}. This page has no relay, so it cannot make that connection.`;
