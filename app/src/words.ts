// SPDX-License-Identifier: 0BSD
// All text that a user sees after the start of the page. Plain words, short
// sentences, and always what to do next. The parts give codes
// (mem/src/codes.ts); this table has the sentences for them. Another
// language is another table with the same names.

import type { Code } from "../../mem/src/codes.ts";
import type { NetReport, Way } from "./net-worker.ts";
import type { Step } from "./session.ts";

export const size = (n: number): string => {
	if (n >= 10e9) return `${Math.round(n / 1e9)} GB`;
	if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
	if (n >= 10e6 || n === 0) return `${Math.round(n / 1e6)} MB`;
	return n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
};

const EN = {
	full: {
		title: (keys: string) => `Fill the screen and send every key to Linux. ${keys} enters and leaves.`,
		enter: (keys: string) => `Every key now goes to Linux. To leave, press ${keys}, or hold Esc.`,
		asks: "The browser asks if this page may use all keys. Allow it, and Esc, Alt+Tab and the Windows key go to Linux too.",
		fewer: (keys: string) => `Full screen works, but some keys stay with this PC: Esc, Alt+Tab, the Windows key, and browser shortcuts like Ctrl+W. To send them to Linux, allow this page to use the keyboard in the browser's settings for this site. ${keys} leaves full screen.`,
		here: "The screen with this window",
		oneScreen: "The browser did not say which other screens there are. To allow it, open the browser's settings for this site and allow window management.",
		screen: (name: string, width: number, height: number, main: boolean) => `${name || "Screen"} (${width} × ${height}${main ? ", main" : ""})`,
		no: "The browser did not allow full screen. Try the button once more, or press F11.",
	},
	steps: {
		kernel: "Load the core of Linux",
		disk: "Open the Linux disk",
		memory: "Load Linux into memory",
		boot: "Start Linux",
		name: "Give your Linux its own name and security keys",
	} satisfies Record<Exclude<Step, "ready">, string>,
	net: { none: "Internet: limited", off: "Internet: off", on: "Internet: on", down: "Internet: relay isn't responding" },

	ways: { own: "The relay you chose", site: "This site's relays" } satisfies Record<Way["name"], string>,
	wayState: { ready: "not used yet.", works: "working.", slow: "working slowly.", fails: "no response." } satisfies Record<Way["state"], string>,

	typed: (text: string): string => `Your Linux gets this in a moment: ${text}`,
	/** Bytes of the system that are here, and all of them. `waits`: the site did not give a part; `noRoom`: it did, and the drive is full. "": the rest is too small to speak of. */
	rest: (have: string, all: string, waits: boolean, noRoom = false): string => have === all && !waits && !noRoom ? "" : `${have === all ? `Almost all of ${all}` : `${have} of ${all}`} of the system is here${noRoom ? ". There's no room on the drive for the rest. Free up some space, and this page goes on by itself. Until then, Linux needs internet to start" : waits ? ". The site isn't sending the rest right now. This page keeps trying" : ""}`,
	offlineReady: "Your Linux also starts without internet.",
	silent: "The site isn't sending anything right now. Your Linux is waiting, and it goes on by itself when the next part arrives.",
	first: "Starting your Linux for the first time",
	starts: "Starting your Linux",
	moves: "Moving your Linux to this tab",
	opens: "Opening your saved copy",
	erased: "Your Linux and its files are gone",
	cannotStart: "Your Linux can't start here yet",
	failed: "Your Linux couldn't start",
	install: "Install as an app",
	saveFile: "Save to a file",
	setRelay: "Set up a relay",
	tryAgain: "Try again",

	elsewhere: { title: "Your Linux is running in another tab", text: "You can use your Linux in one tab at a time. If you move it here, your programs keep running.", take: "Move to this tab", lose: "Close its programs and use it here" },
	setupElsewhere: { title: "Setup is open in another tab", text: "You can go back to that tab or continue setup here. Either way, you keep your files and progress.", take: "Continue setup here", lose: "Continue setup here" },

	restart: "Your Linux is restarting. Running programs close. Your files stay on the Linux disk.",
	fault: "Your Linux stopped because of an error. It's restarting. Your files are still on the Linux disk.",
	wentBack: "Your Linux couldn't start with the new version. It's running again with the previous version. All your files are still there.",
	off: "Your Linux is off. Your files are still on the Linux disk in this browser.",
	cold: "The tab closed before it could save your session. Your Linux started again with the files on its disk. The programs you had open have stopped.",
	newVersion: "This site has a new version of Linux, so your Linux started again with it. Your files are here. The programs you had open last time have closed.",
	asleep: "Your Linux is asleep. This browser has saved your session. Your Linux isn't using any memory. Click here or press a key to wake it.",
	saving: "Saving your Linux.",
	staysHere: "Another tab asked for your Linux. It couldn't be saved, so it's staying in this tab and keeps running.",
	staysThere: "The other tab couldn't save your Linux, so it's still running there. You haven't lost anything.",
	noAnswer: "The other tab isn't answering. The browser may have paused it to save power, or this PC's drive is slow. Have a look at that tab first: it wakes up when you open it.",
	takeLoses: "You can still use it here, but the programs open in that tab will close, and anything you haven't saved in them is lost. The files on the Linux disk stay.",
	opening: "Opening the file:",
	notKept: "Your Linux lives in this browser. If the drive of this PC gets almost full, the browser may clear it to make room. To be safe, save a copy to a file now and then, or install bunix as an app.",
	kept: "This browser will now keep your Linux and its files even if the drive on this PC is almost full.",
	notPromised: "You've installed the app. This browser may still delete your Linux and its files. Choose \"Save to a file\" from time to time to keep a copy.",
	notify: "Your Linux was working while this tab was out of view. If you allow notifications, this browser will let your Linux keep running in the background. Your Linux can then tell you when a long job finishes.",
	jobDone: "Your Linux has finished the job.",
	low: "The drive on this PC is almost full. Your Linux still has room to save a little more. Free up space on the drive.",
	stalled: "The drive on this PC is full. Programs that need to save data are waiting. They haven't lost anything. Free up space on the drive, then choose \"Try again\".",
	diskError: "This browser reported a drive error. Your Linux can still read its files. It can't save changes. Choose \"Save to a file\" now to keep a copy.",
	saved: "Your copy is ready. It includes all your Linux files and installed programs, including passwords and security keys. It doesn't save what open programs are doing.",
	download: "This browser is downloading your copy. It includes all your Linux files and installed programs, including passwords and security keys. This page can't tell when the download finishes. Check that it finished before you delete your Linux.",
	stop: "Stop",
	notSynced: "Your Linux couldn't write its newest changes to its disk earlier, so they might be missing from the file.",
	openBeside: "Your saved copy is now in this browser. Choose \"More\" to switch to it.",
	staysOpen: "This browser couldn't save the Linux you were using, so it's still open.",
	badFile: "This file doesn't contain a complete saved copy of Linux. Your files haven't changed.",
	newerFile: "A newer version of this site saved this file. Your files haven't changed.",
	olderFile: "An older test version of this site saved this file. This version can't open it. Your files haven't changed.",
	openTitle: "Open this saved copy?",
	openYes: "Open saved copy",
	openWarning: "Programs in this copy run inside its own Linux. They can use its internet connection. They can't reach this PC or your other copies of Linux. If someone else gave you the file, don't enter any passwords in that copy.",
	openRelay: "You've set up your own relay. Programs in this copy can also connect to anything your relay can reach.",
	otherDisk: "This file contains a disk for a different copy of Linux. Your files haven't changed.",
	openOther: "Open Linux",
	lastUsed: "Last used:",
	missingParts: "This site doesn't have the system version your saved copy needs. Your files haven't changed. A copy saved with the whole system opens on any bunix site.",
	noRoomFile: "The drive on this PC doesn't have enough room for this copy of Linux. Your files haven't changed.",
	memory: "This limit takes effect the next time your Linux starts. Your Linux uses only the memory its programs need. A higher limit gives large programs more room.",
	relayDown: "The relay isn't responding. Linux programs can't make new connections through it. Your Linux can still look up internet addresses and reach a few websites. It will try the relay again on its own.",
	desktopFailed: "The desktop couldn't start. You can still type commands in the terminal.",
	didNotWork: "That didn't work.",

	/** Why a start or an order failed. */
	codes: {
		"disk-in-use": "Another tab is using your Linux files. Close the other tabs for this site, then try again.",
		"disk-none": "This browser no longer has your Linux disk or the files on it. You can delete what's left and start over. You can also open a saved copy.",
		"disk-damaged": "Your Linux disk is damaged. This browser can't open the files on it. You can delete the disk and its files to start over, or replace it with a saved copy.",
		"disk-other": "This page can't tell what the disk in this browser belongs to. It has left the disk and its files alone. You can delete the disk and its files to start over.",
		"disk-unsupported": "A newer version of this site created your Linux. Your files haven't changed. Reload the page to get the newer version.",
		"disk-full": "The drive on this PC is full. Free up space on the drive, then try again.",
		"disk-failed": "This browser reported a drive error.",
		"content-offline": "The site didn't respond. Try again in a minute.",
		"content-missing": "The site doesn't have a file your Linux needs. Try again later.",
		"layer-missing": "Some files of your programs are incomplete, and the site doesn't send the rest. Try again in a minute.",
		"content-damaged": "The site sent a damaged file. Your Linux didn't use it. Try again in a minute.",
		"no-memory": "This PC doesn't have enough free memory to start Linux right now. Close other programs or tabs, then try again.",
		"guest-fault": "Your Linux stopped every time it tried to start.",
		"guest-silent": "Your Linux started but didn't respond.",
		"guest-refused": "Your Linux couldn't get ready for this step.",
		"machine-gone": "This browser doesn't have the copy of Linux at this address. Someone may have deleted it and its files. It may be in another browser or on another PC.",
		"release-old": "A test version of this site created your Linux, and this version can't open it. You can delete that copy and its files to start over.",
		"protocol": "Your Linux needs a different version of this page. Reload the page.",
		"worker-failed": "This browser couldn't start part of the page. Reload the page.",
		"task-stopped": "A program in your Linux is paused, so your Linux can't be saved right now.",
	} satisfies Partial<Record<Code, string>> as Partial<Record<Code, string>>,
	unknown: "This page couldn't tell why your Linux didn't start. The details below can help you find out what happened.",
	offline: "You're offline. This browser doesn't have the files it needs to start Linux yet. Connect to the internet once, then try again.",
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
	? "This page has no relay to help your Linux connect to the internet. You can still install programs with apt and visit a few websites that allow access. Other connections, including those that Git and SSH use, need a relay."
	: "This page has no relay to help your Linux connect to the internet. Your Linux can still look up internet addresses and visit a few websites that allow access. Other connections, including those that apt, Git and SSH use, need a relay.";
export const refusedText = (host: string, port: number): string => `A program in your Linux tried to connect to ${host} on port ${port}. This page has no relay to make that connection.`;
