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

export const checkIds = ["secure", "jspi", "basics", "browser-check", "files", "space", "low", "isolated", "speed"] as const;
export type CheckId = typeof checkIds[number];

const EN = {
	securePage: "The browser needs a secure connection to start Linux here.",
	secureStep: "Open the HTTPS address for this bunix page in its own tab.",
	secureLink: "Open bunix at its HTTPS address",
	close: "Close",
	pickCopy: "Open a saved copy",
	pickAgain: "Choose your saved .bunix file to open a copy here.",
	launchFailed: "This page could not read the file. Keep it on this PC. You can choose the file again.",
	launchBlocked: "Keep your saved file on this PC. Follow the steps on this page, then open the file again.",
	panel: {
		read: "Read the guide", keys: "Keyboard guide", all: "All help", close: "Close help",
		guideNames: { "first-steps": "Firefox guide", "text-only": "Terminal guide", programs: "Program guide" },
		problem: "What went wrong?", problemText: "Open the fault guide to find out what happened, whether your files are affected and what to do next.",
		notice: "About this message",
		pageKeys: "Tab moves to the next control on this page. Shift+Tab moves back. Press Escape to close help.",
		guestKeys: "Click inside Linux to type there. Click the bar below Linux to use the page controls. Press Escape to close help.",
		welcome: ["Set up Linux", "If the recommendation lists a desktop and a web browser, choose “Install the recommended Linux” for Firefox. Otherwise choose “Choose my own setup” and look for Web browser.", "first-steps"],
		noBrowser: ["Choose your programs", "This setup does not offer Firefox. Choose “Choose my own setup” to see the programs available here.", "programs"],
		ownChoice: ["Bring your own Linux", "Choose a file with a whole Linux system for 64-bit ARM, or enter the name of a public container image for that processor.", "own-linux"],
		ownProgress: ["Keep this tab open", "Setup is making a computer from your Linux. You can use another tab. If you close this one, you will need to start the import again.", "own-linux"],
		textSetup: ["Use Linux with a terminal", "This setup does not offer Firefox. You can use a terminal to type commands. Choose “Choose my own setup” to check your settings before installing.", "text-only"],
		system: ["Choose a Linux system", "Read the descriptions and choose the system you want. The Firefox guide tells you which choice can run the browser on this site.", "first-steps"],
		use: ["Choose how to use Linux", "Choose “Desktop” for windows and a program menu. Choose “Text only” to type commands at a prompt.", "first-steps"],
		features: ["Choose your programs", "For Firefox, tick “Web browser” if it appears in the list.", "programs"],
		pc: ["Check your settings", "Give this Linux a name you will recognise on the computers page. Check the language and keyboard layout if they appear here.", "keyboard"],
		summary: ["Check before installing", "Read “Desktop or text only” and “Programs” to check what you will get. Check the space on the drive, then choose “Install”."],
		file: ["Check the setup file", "Read the program list and each command. Install only if you understand and trust what the commands will do.", "setup-file"],
		progress: ["While setup is working", "You can use another tab. To pause, close this tab and return to bunix in the same browser."],
		ready: ["Open the desktop", "Choose “Open Linux”. If a terminal opens, choose “Start desktop” in the bar below it."],
		readyText: ["Open the terminal", "Choose “Open Linux”. At the prompt, type date and press Enter to see the date and time.", "text-only"],
		desktop: ["Open a program", "Open the program menu to choose a program. On the desktop with a dock, the first round button opens the menu."],
		fromTerminal: (button: string) => `Choose “${button}” in the bar below the terminal to see your desktop. Open its program menu to choose a program.`,
		terminal: ["Type a command", "Click the terminal, type date and press Enter. Linux shows the date and time, then waits for your next command.", "text-only"],
		programs: ["Change your programs", "Tick a program to add it. Clear its tick to remove it. Check the list before choosing “Apply”.", "programs"],
		changingPrograms: ["Changing your programs", "To keep working, choose “Back to Linux, keep going”. Leave the tab open until removal finishes.", "programs"],
		programsDone: ["Return to Linux", "Check whether any programs were left out or failed their test. Choose “Back to Linux” to use your computer.", "programs"],
		steps: ["Starting Linux", "The step list shows what Linux is doing. If the page is waiting for a download, leave the tab open while it tries again.", "first-steps"],
		offline: ["This PC is offline", "If Linux still needs a download, reconnect this PC. Keep this site’s data so the files you already have stay here.", "internet"],
		relay: ["Check the internet connection", "Read the internet status below Linux. Open it to see the relay settings.", "internet"],
		home: ["Find your Linux", "The computer you used most recently comes first. Choose “Open” or “Continue setup” beside the computer you want.", "computers"],
		other: ["Linux is open in another tab", "Go to the tab that has this computer. Read the choices here before moving it.", "computers"],
		off: ["Linux is off", "Choose “Start your Linux” to open it again.", "computers"],
	} as const,
	noticeHelp: "Read help (opens in a new tab)",
	faultHelp: (id: string) => `Help for ${id} (opens in a new tab)`,
	noSpeedSample: "The browser could not measure how fast this page runs. You can continue setup.",
	checkIncomplete: "The browser did not finish checking whether it can run Linux.",
	checkAgain: "Choose “Try again” to repeat the check in this browser.",
	siteFull: "This site has no space left to write files for Linux.",
	spaceSteps: ["Free up space on the drive of this PC.", "If this is a private window, open the page in a normal one.", "Reload this page."],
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
	notKept: "If this PC runs low on space, the browser may clear the Linux files it keeps here. Choose “Save to a file” to keep a separate copy. If you install bunix as an app, it asks the browser again to keep your files.",
	kept: "This browser will now keep your Linux and its files even if the drive on this PC is almost full.",
	notPromised: "You've installed the app. This browser may still delete your Linux and its files. Choose \"Save to a file\" from time to time to keep a copy.",
	notify: "Your Linux was working while this tab was out of view. If you allow notifications, this browser will let your Linux keep running in the background. Your Linux can then tell you when a long job finishes.",
	jobDone: "Your Linux has finished the job.",
	low: "The space this browser can use for Linux is almost full. Free up space on the drive. Keep this site's data so your Linux files stay here.",
	stalled: "This browser has run out of space for Linux. Programs are waiting to save. Keep this tab open. Free up space without clearing this site's data, then choose \"Try again\".",
	diskError: "This browser reported a drive error. Your Linux can still read its files. It can't save changes. Choose \"Save to a file\" now to keep a copy.",
	saved: "Your copy is ready in the folder you chose. It contains a copy of the Linux disk. Keep it private. It can contain passwords and security keys. When you open it, start your programs again.",
	download: "Check your browser’s downloads for the .bunix file. Wait for the download to finish before you move the file or delete your Linux. Keep the copy private. It can contain passwords and security keys.",
	stop: "Stop",
	notSynced: "Linux could not write its newest changes to disk. They may be missing from the copy. Keep the original Linux and check your documents in the copy.",
	openBeside: "Your saved copy is now in this browser. Choose \"More\" to switch to it.",
	staysOpen: "This browser couldn't save the Linux you were using, so it's still open.",
	badFile: "This file doesn't contain a complete saved copy of Linux. Your files haven't changed.",
	newerFile: "A newer version of this site saved this file. Your files haven't changed.",
	olderFile: "An older test version of this site saved this file. This version can't open it. Your files haven't changed.",
	openTitle: "Open this saved copy?",
	openYes: "Open saved copy",
	openWarning: "You’re opening a separate Linux computer. Its programs can use its internet connection. If someone else gave you this file, keep your passwords out of that computer.",
	openRelay: "You've set up your own relay. Programs in this copy can also connect to anything your relay can reach.",
	otherDisk: "This file contains a disk for a different copy of Linux. Your files haven't changed.",
	openOther: "Open Linux",
	lastUsed: "Last used:",
	missingParts: "This site doesn't have the system version your saved copy needs. Your files haven't changed. On the original PC, save a copy with “Include the whole system”. If you already did, open it on a bunix site that offers this kind of Linux.",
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
		"device-busy": "Linux could not finish using a device. Keep this tab open and try the step again.",
		"task-stopped": "A program in your Linux is paused, so your Linux can't be saved right now.",
	} satisfies Partial<Record<Code, string>> as Partial<Record<Code, string>>,
	unknown: "This page couldn't tell why your Linux didn't start. The details below can help you find out what happened.",
	lastRefusal: ({ host, port, count }: NonNullable<NetReport["refused"]>) =>
		`Connection attempts without a relay: ${count}. The last attempt was to ${host} on port ${port}.`,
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
