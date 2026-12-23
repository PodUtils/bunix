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
	openingCopy: "Opening the copy:",
	openTitle: "Open this saved Linux?",
	openYes: "Open it",
	openWarning: "Its programs run inside that Linux and can use its internet, but they cannot reach this PC or your other Linux machines. If the file is from somebody else, type no password into that Linux.",
	openRelay: "You set a relay of your own: its programs can also reach all that this relay can reach.",
	otherDisk: "This file is a disk, but not of this Linux. Nothing was changed.",
	openOther: "Open Linux",
	lastUsed: "Last used:",
	missingParts: "This saved Linux needs a version of the system that this site does not have. Nothing was changed. A file that was saved \"with the whole system\" opens on any site.",
	noRoomFile: "The drive of this PC does not have enough space for this Linux. Nothing was changed.",
	relayDown: "The relay does not answer now, so programs in Linux cannot make new connections. Names and a few web sites still work. Linux tries the relay again by itself.",
	desktopFailed: "The desktop did not start. The terminal works as before.",
	didNotWork: "That did not work.",

	/** The dialogs "Memory and storage" and "Folders and copies" (storage-ui.ts). */
	storage: {
		usual: (n: number) => `${n} MB (normal)`,
		otherSize: "Another size",
		pcMemory: (gib: number) => `This PC has about ${gib} GB of memory${gib >= 8 ? ", or more" : ""}.`,
		advice: {
			good: "This is a sensible size for this PC.",
			tight: "This is less than normal. The terminal and small programs work. Large programs can stop because of too little memory.",
			much: "This is a large part of the memory of this PC. Close other programs before you use large programs in Linux.",
			"too-much": "This is more than half of the memory of this PC. Windows and the browser can become very slow.",
		},
		badMemory: "Type a number from 256 to 3584.",
		useIt: "Use it",
		useAndRestart: "Use it and restart Linux",
		leastDrive: (gb: number) => `This Linux needs at least ${gb} GB.`,
		badDrive: (gb: number) => `Type a number from ${gb} to 256.`,
		badDisk: (gb: number) => `The disk of Linux can only grow. Type a whole number from ${gb} to 1024.`,
		changes: "Files and programs of Linux",
		image: "The system as it came",
		savedMemory: "Saved memory, for a fast start",
		sum: (used: string) => `Linux takes ${used} on the drive of this PC now.`,
		sumOf: (used: string, all: string) => `Linux takes ${used} of ${all} now.`,
		limitReached: "Linux has reached the limit that you set for the drive. Programs in Linux now say \"no space left\". Delete files in Linux, or raise the limit.",
		change: "Change the limit",

		saveOverTitle: (file: string) => `Save into "${file}"?`,
		saveOver: "This Linux runs from this file. The page writes the complete Linux beside it and then puts it in its place, so the drive needs the space of both for a short time. After it, the file has everything, and it can go to another PC.",
		saveOverYes: "Save into this file",
		saveOther: "Another file",
		savedOver: "Saved. The file has all files and programs of this Linux, also its passwords and keys.",
		notAllowed: "The browser did not allow it to change the file. Nothing was saved.",
		baseLost: "Linux waits: the browser cannot read the file that it runs from. Connect the drive again. Linux then goes on by itself, and nothing is lost.",
		baseChanged: "Linux waits: the file that it runs from was changed, or another file is in its place. Put the right file back. Linux then goes on by itself.",
		baseDamaged: "Linux waits: a part of the file that it runs from is damaged.",
		baseChoice: "If you have a good copy of this file, put it in its place and click \"Try again\". Or go on without it: programs that need this part, or another damaged part of the file, get an error, and all other files work. Then save your files to another place, and check the drive.",
		goOnWithout: "Go on without it",

		noPicker: "This browser does not let a page use folders of the PC. Edge and Chrome do. In Brave, the setting brave://flags/#file-system-access-api turns it on. \"Save to a file\" works in each browser.",
		noFolders: "This Linux is from an older version of the system, which cannot show folders of the PC. A new Linux can.",
		/** `ready`: the site has the newer kernel. */
		oldKernel: (ready: boolean) => `Folders of the PC need a newer Linux kernel: with this one, a file could get lost when a drive is full. ${ready ? "Restart Linux to get it." : "It comes with the next version of this site."}`,
		noneYet: "Linux sees no folder of this PC yet.",
		notAFolder: "Drop a folder here, not a file.",
		readOnly: "only for reading",
		readWrite: "for reading and writing",
		folderState: { on: "Connected.", off: "Not connected: click \"Connect\".", lost: "The folder is not there. Is the drive connected?", failed: "Linux could not connect it." },
		remove: "Remove",
		waits: (names: string) => `The browser asks again before Linux may use these folders: ${names}. Choose "Allow on every visit", then this question does not come again.`,
		connect: "Connect",
		notNow: "Not now",
		folderLost: (name: string) => `Linux cannot reach the folder "${name}" of this PC. Is its drive connected? Programs in Linux get an error. Nothing is deleted.`,
		notSaved: (path: string, why: string) => `This file is not saved on the PC: ${path}. ${why} The PC still has the old file. Save it again, or save it in Linux.`,
		driveFull: "The drive is full.",
		changedThere: "Another program of the PC changed the file at the same time.",
		refused: "Windows or the browser did not allow it. Perhaps another program has the file open.",

		pickFolder: "Pick a folder",
		otherFolder: "Pick another folder",
		noCopy: "There is no copy yet.",
		copyOnlyHere: "This site does not have the system of this Linux, so a copy in a folder would not open on another PC. Use \"Save to a file\", \"With the whole system\".",
		copyNotYet: (folder: string) => `Copy to "${folder}": not complete yet`,
		copyWorks: (folder: string) => `Copy to "${folder}": in work`,
		copyAt: (folder: string, when: string) => `Copy in "${folder}": ${when}`,
		copyWaits: (folder: string) => `Copy in "${folder}": waits for your click on "Connect"`,
		copyFailed: (folder: string) => `Copy in "${folder}": failed`,
		copyFailedWhy: (folder: string) => `Linux could not write its copy to the folder "${folder}". Is the drive connected, and does it have space? The copy from before is still good.`,
		noCopyThere: "There is no copy of a Linux in this folder. Pick the folder that you chose for the copy.",
		copyFrom: (when: string, bytes: string) => `${when}, ${bytes}`,
		copyDamaged: "The copy in this folder is damaged or not complete, and it cannot be opened. Nothing was changed.",
		copyUnreadable: "The browser could not read the copy in this folder. Is the drive connected? Nothing was changed.",
		copyOlder: (when: string) => `The newest state of this copy was not complete, so Linux has the one before it, from ${when}.`,
		replaceCopyTitle: "Replace the copy in this folder?",
		replaceCopy: (folder: string) => `The folder "${folder}" has the copy of another Linux. If you go on, that copy is deleted.`,
		copyForeign: (folder: string) => `The place for the copy in the folder "${folder}" has files that this page did not make, so it changes nothing there. Pick an empty folder.`,
		replace: "Replace",
		justNow: "just now",
		minutesAgo: (n: number) => (n === 1 ? "1 minute ago" : `${n} minutes ago`),
		hoursAgo: (n: number) => (n === 1 ? "1 hour ago" : `${n} hours ago`),
		daysAgo: (n: number) => (n === 1 ? "1 day ago" : `${n} days ago`),
		codes: {
			"guest-refused": "A program in Linux uses this folder. Close it, and try again.",
			"device-busy": "A program in Linux uses this folder. Close it, and try again.",
			"disk-away": "The file of this Linux is not there. Connect its drive, and try again.",
		},
	},

	/** Why a start or an order failed. */
	codes: {
		"disk-in-use": "The files of Linux are in use by another tab. Close the other tabs of this site, and try again.",
		"disk-none": "The disk of this Linux is not in this browser any more. You can erase what is left and start with a new Linux, or open a saved one.",
		"disk-damaged": "The disk of this Linux is damaged and cannot be opened. You can erase it and start with a new Linux, or put a saved Linux in its place.",
		"disk-other": "This page does not know what the disk in this browser belongs to, so it does not touch it. You can erase it and start with a new Linux.",
		"disk-unsupported": "This Linux was made with a newer version of this site. Load the page again to get that version. Nothing was changed.",
		"disk-full": "The drive of this PC is full. Make space on the drive, and try again.",
		"disk-failed": "The browser reported a fault of the drive.",
		"disk-ask": "This Linux runs from a file of this PC, and the browser asks again before it opens this file. Click \"Try again\", and choose \"Allow on every visit\". Then this question does not come again.",
		"disk-away": "This Linux runs from a file, and the browser cannot read this file now. Connect its drive, and click \"Try again\". If the file has another place or another name now, click \"Pick the file\". Nothing is lost.",
		"disk-changed": "This Linux runs from a file, and there is another file in its place now, or the file was changed. Linux does not start, because it would mix two disks. Put the right file back, or click \"Pick the file\". The changes in this browser are safe.",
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
