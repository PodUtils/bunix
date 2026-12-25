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

const offlineReady = "Your Linux also starts without internet.";

export const checkIds = ["secure", "jspi", "basics", "browser-check", "files", "space", "low", "isolated", "speed"] as const;
export type CheckId = typeof checkIds[number];

const EN = {
	pickCopy: "Open a saved copy",
	pickAgain: "Choose your saved .bunix file to open a copy here.",
	launchFailed: "This page could not read the file. Keep it on this PC. You can choose the file again.",
	launchBlocked: "Keep your saved file on this PC. Follow the steps on this page, then open the file again.",
	panel: {
		read: "Read the guide", keys: "Keyboard guide", all: "All help", close: "Close help",
		problem: "What went wrong?", problemText: "Open the fault guide to find out what happened, whether your files are affected and what to do next.",
		notice: "About this message",
		pageKeys: "Tab moves to the next control on this page. Shift+Tab moves back. Press Escape to close help.",
		guestKeys: "Click inside Linux to type there. Click the bar below Linux to use the page controls. Press Escape to close help.",
		welcome: ["Set up Linux", "If the recommendation lists a desktop and a web browser, choose “Install the recommended Linux” for Firefox. Otherwise choose “Choose my own setup” and look for Web browser.", "first-steps"],
		noBrowser: ["Choose your programs", "This setup does not offer Firefox. Choose “Choose my own setup” to see the programs available here.", "programs"],
		textSetup: ["Use Linux with a terminal", "This setup does not offer Firefox. You can use a terminal to type commands. Choose “Choose my own setup” to check your settings before installing.", "text-only"],
		system: ["Choose a Linux system", "Read the descriptions and choose the system you want. The Firefox guide tells you which choice can run the browser on this site.", "first-steps"],
		use: ["Choose how to use Linux", "Choose “Desktop” for windows and a program menu. Choose “Text only” to type commands at a prompt.", "first-steps"],
		features: ["Choose your programs", "For Firefox, tick “Web browser” if it appears in the list.", "programs"],
		pc: ["Check your settings", "Give this Linux a name you will recognise on the computers page. Check the language and keyboard layout if they appear here.", "keyboard"],
		summary: ["Check before installing", "Read “Desktop or text only” and “Programs” to check what you will get. Check the space on the drive, then choose “Install”.", "first-steps"],
		file: ["Check the setup file", "Read the program list and each command. Install only if you understand and trust what the commands will do.", "setup-file"],
		progress: ["While setup is working", "You can use another tab. To pause, close this tab and return to bunix in the same browser.", "first-steps"],
		ready: ["Open the desktop", "Choose “Open Linux”. If a terminal opens, choose “Start desktop” in the bar below it.", "first-steps"],
		readyText: ["Open the terminal", "Choose “Open Linux”. At the prompt, type date and press Enter to see the date and time.", "text-only"],
		desktop: ["Open a program", "Open the program menu to choose a program. On the desktop with a dock, the first round button opens the menu.", "first-steps"],
		fromTerminal: (button: string) => `Choose “${button}” in the bar below the terminal to see your desktop. Open its program menu to choose a program.`,
		terminal: ["Type a command", "Click the terminal, type date and press Enter. Linux shows the date and time, then waits for your next command.", "text-only"],
		programs: ["Change your programs", "Read the list of changes before choosing “Apply”. You can return to Linux while its programs are changing.", "programs"],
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
	offlineReady,
	about(title: string | null | undefined, memory: number, changes: string | null, kernel: string | null | undefined, offline: boolean): string {
		const parts = [`${title ?? "Debian"}, ${memory} MB of memory at most`];
		if (changes) parts.push(`${changes} of changes on the drive`);
		if (kernel) parts.push(`Linux ${kernel}`);
		return `${parts.join(", ")}.${offline ? ` ${offlineReady}` : ""}`;
	},
	confirmOff: ["Turn off your Linux?", "Your open programs will close. Your files stay. You can also just close the tab instead.", "Turn off"] as const,
	confirmRestart: ["Restart your Linux?", "Your open programs will close. Your files stay.", "Restart"] as const,
	confirmErase: ["Delete this Linux?", "This deletes all its files and programs from this browser, and nobody can bring them back. To keep a copy, choose \"Save to a file\" first.", "Delete"] as const,
	notificationTitle: "Linux",
	allow: "Allow",
	close: "Close",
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
	off: "Your files are still on the Linux disk in this browser.",
	cold: "The tab closed before it could save your session. Your Linux started again with the files on its disk. The programs you had open have stopped.",
	newVersion: "This site has a new version of Linux, so your Linux started again with it. Your files are here. The programs you had open last time have closed.",
	asleep: "Your Linux is asleep. This browser has saved your session. Your Linux isn't using any memory. Click here or press a key to wake it.",
	saving: "Saving your Linux.",
	staysHere: "Another tab asked for your Linux. It couldn't be saved, so it's staying in this tab and keeps running.",
	staysThere: "The other tab couldn't save your Linux, so it's still running there. You haven't lost anything.",
	noAnswer: "The other tab isn't answering. The browser may have paused it to save power, or this PC's drive is slow. Have a look at that tab first: it wakes up when you open it.",
	takeLoses: "You can still use it here, but the programs open in that tab will close, and anything you haven't saved in them is lost. The files on the Linux disk stay.",
	opening: "Opening the file:",
	openingCopy: "Opening the copy:",
	notKept: "If this PC runs low on space, the browser may clear the Linux files it keeps here. Choose “Save to a file” to keep a separate copy. If you install bunix as an app, it asks the browser again to keep your files.",
	kept: "This browser will now keep your Linux and its files even if the drive on this PC is almost full.",
	notPromised: "You've installed the app. This browser may still delete your Linux and its files. Choose \"Save to a file\" from time to time to keep a copy.",
	notify: "Your Linux was working while this tab was out of view. If you allow notifications, this browser will let your Linux keep running in the background. Your Linux can then tell you when a long job finishes.",
	jobDone: "Your Linux has finished the job.",
	low: "The drive on this PC is almost full. Free up space on the drive. Keep this site's data so your Linux files stay here.",
	stalled: "The drive on this PC is full. Programs are waiting to save. Keep this tab open. Free up space without clearing this site's data, then choose \"Try again\".",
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
	openWarning: "You’re opening a separate Linux computer. Its programs can use its internet connection. If someone else gave you this file, keep your passwords out of that computer.",
	openRelay: "You've set up your own relay. Programs in this copy can also connect to anything your relay can reach.",
	otherDisk: "This file contains a disk for a different copy of Linux. Your files haven't changed.",
	openOther: "Open Linux",
	lastUsed: "Last used:",
	unfinished: "Setup isn't finished yet.",
	openUnfinished: "Continue setup",
	missingParts: "This site doesn't have the system version your saved copy needs. Your files haven't changed. A copy saved with the whole system needs a bunix site that supports this kind of Linux.",
	noRoomFile: "The drive on this PC doesn't have enough room for this copy of Linux. Your files haven't changed.",
	memory: "This limit takes effect the next time your Linux starts. Your Linux uses only the memory its programs need. A higher limit gives large programs more room.",
	relayDown: "The relay isn't responding. Linux programs can't make new connections through it. Your Linux can still look up internet addresses and reach a few websites. It will try the relay again on its own.",
	desktopFailed: "The desktop couldn't start. You can still type commands in the terminal.",
	didNotWork: "That didn't work.",

	storage: {
		usual: (n: number) => `${n} MB (usual)`,
		otherSize: "Choose another size",
		pcMemory: (gib: number) => `This PC has about ${gib} GB of memory${gib >= 8 ? " or more" : ""}.`,
		advice: {
			good: "This size works well on this PC.",
			tight: "This is less memory than usual. You can use the terminal and small programs. Large programs might run out of memory and stop.",
			much: "This uses a large share of this PC's memory. Close other programs before you run a large program in your Linux.",
			"too-much": "This is more than half of this PC's memory. Windows and your browser could slow down a lot.",
		},
		badMemory: "Enter a number from 256 to 3584.",
		useIt: "Apply settings",
		useAndRestart: "Apply and restart your Linux",
		leastDrive: (gb: number) => `Your Linux needs at least ${gb} GB.`,
		badDrive: (gb: number) => `Enter a number from ${gb} to 256.`,
		badDisk: (gb: number) => `You can only make your Linux disk bigger. Enter a whole number from ${gb} to 1024.`,
		changes: "Your Linux files and programs",
		image: "The original system",
		savedMemory: "Memory saved for a faster start",
		sum: (used: string) => `Your Linux uses ${used} on this PC's drive.`,
		sumOf: (used: string, all: string) => `Your Linux uses ${used} of its ${all} limit.`,
		ahead: "Space kept ready for new files",
		pcFull: "The drive on this PC is almost full, so programs in your Linux now report \"no space left\". Keep your documents open. Make room on this PC without clearing this site’s data, then save the documents again in their programs.",
		limitReached: "Your Linux has reached the drive space limit you set. Programs in your Linux now report \"no space left\". Delete files in your Linux or raise the limit.",
		change: "Change the limit",

		saveOverTitle: (file: string) => `Save your Linux to "${file}"?`,
		saveOver: "Your Linux runs from this file. This page saves a complete copy next to it, then replaces the file. The drive needs room for both files while it saves. Afterwards, the file contains your whole Linux and you can take it to another PC.",
		saveOverYes: "Save to this file",
		saveOther: "Choose another file",
		savedOver: "Your copy is ready. It includes all your Linux files and programs, including passwords and security keys.",
		notAllowed: "This browser didn't allow changes to the file. Your copy wasn't saved.",
		baseLost: "Your Linux is waiting because this browser can't read the file it runs from. Reconnect the drive and your Linux will continue on its own. You haven't lost anything.",
		baseChanged: "Your Linux is waiting because the file it runs from has changed or another file has replaced it. Put the right file back and your Linux will continue on its own.",
		baseDamaged: "Your Linux is waiting because part of the file it runs from is damaged.",
		baseChoice: "If you have a good copy of this file, put it back and choose \"Try again\". You can also continue without it. Programs that need a damaged part will get an error. Your other files will still work. Save your files somewhere else, then check the drive.",
		goOnWithout: "Continue without it",

		noPicker: "This browser doesn't let this page use folders from your PC. Edge and Chrome support this. In Brave, you can turn it on at brave://flags/#file-system-access-api. You can use \"Save to a file\" in any of these browsers.",
		noFolders: "This version of your Linux can't use folders from this PC. A new Linux can.",
		oldKernel: (ready: boolean) => `To use folders from this PC, your Linux needs a newer kernel. With this kernel, you could lose a file if the drive fills up. ${ready ? "Restart your Linux to get the new kernel." : "You'll get it with the next version of this site."}`,
		noneYet: "You haven't connected any folders from this PC yet.",
		notAFolder: "Choose a folder to drop here. Individual files won't work.",
		readOnly: "read only",
		readWrite: "read and write",
		folderState: { on: "Connected.", off: "Choose \"Connect\" to use this folder.", lost: "Your Linux can't find this folder. Check that its drive is connected.", failed: "Your Linux couldn't connect to this folder." },
		remove: "Remove",
		waits: (names: string) => `This browser needs your permission before your Linux can use these folders again: ${names}. Choose "Allow on every visit" to keep using them without being asked again.`,
		connect: "Connect",
		notNow: "Not now",
		folderLost: (name: string) => `Your Linux can't reach the folder "${name}" on this PC. Check that its drive is connected. Programs in your Linux get an error when they use this folder. Nothing has been deleted.`,
		notSaved: (path: string, why: string) => `Your Linux couldn't save ${path} on this PC. ${why} The previous file is still on this PC. Try saving again, or save the file in your Linux.`,
		driveFull: "The drive is full.",
		changedThere: "Another program on this PC changed the file at the same time.",
		refused: "Windows or this browser didn't allow the change. Another program might have the file open.",

		pickFolder: "Choose a folder",
		otherFolder: "Choose another folder",
		noCopy: "You don't have a copy in a folder yet.",
		copyOnlyHere: "This site doesn't have the system your Linux needs. A copy in a folder wouldn't open on another PC. Choose \"Save to a file\", then \"Include the whole system\".",
		copyNotYet: (folder: string) => `The copy in "${folder}" isn't complete yet`,
		copyWorks: (folder: string) => `Copying your Linux to "${folder}"`,
		copyAt: (folder: string, when: string) => `Saved to "${folder}" ${when}`,
		copyWaits: (folder: string) => `Choose "Connect" to continue copying to "${folder}"`,
		copyFailed: (folder: string) => `Couldn't copy your Linux to "${folder}"`,
		copyFailedWhy: (folder: string) => `Your Linux couldn't save its copy in "${folder}". Check that the drive is connected and has room for the copy. You can still use the previous copy.`,
		noCopyThere: "This folder doesn't contain a copy of Linux. Choose the folder where you saved the copy.",
		copyFrom: (when: string, bytes: string) => `${when}, ${bytes}`,
		copyDamaged: "The copy in this folder is damaged or incomplete. This browser couldn't open it. Your files haven't changed.",
		copyUnreadable: "This browser couldn't read the copy in this folder. Check that its drive is connected. Your files haven't changed.",
		copyOlder: (when: string) => `The latest copy was incomplete. Your Linux opened the previous copy from ${when}.`,
		replaceCopyTitle: "Replace the copy in this folder?",
		replaceCopy: (folder: string) => `"${folder}" already contains a copy of another Linux. Replacing it will delete that copy.`,
		copyForeign: (folder: string) => `Where this page would save its copy in "${folder}", it found files it didn't create. It left them alone. Choose an empty folder.`,
		replace: "Replace",
		justNow: "just now",
		minutesAgo: (n: number) => (n === 1 ? "1 minute ago" : `${n} minutes ago`),
		hoursAgo: (n: number) => (n === 1 ? "1 hour ago" : `${n} hours ago`),
		daysAgo: (n: number) => (n === 1 ? "1 day ago" : `${n} days ago`),
		codes: {
			"guest-refused": "A program in your Linux is using this folder. Close it, then try again.",
			"device-busy": "Keep this tab open. If a folder copy is running, let it finish. If you are removing a folder, save and close any files open in it. Then try again.",
			"disk-away": "Your Linux can't find the file it runs from. Reconnect its drive, then try again.",
		},
	},

	/** Why a start or an order failed. */
	codes: {
		"disk-in-use": "Another tab is using your Linux files. Close the other tabs for this site, then try again.",
		"disk-none": "This browser no longer has your Linux disk or the files on it. You can delete what's left and start over. You can also open a saved copy.",
		"disk-damaged": "Your Linux disk is damaged. This browser can't open the files on it. You can delete the disk and its files to start over, or replace it with a saved copy.",
		"disk-other": "This page can't tell what the disk in this browser belongs to. It has left the disk and its files alone. You can delete the disk and its files to start over.",
		"disk-unsupported": "A newer version of this site created your Linux. Your files haven't changed. Reload the page to get the newer version.",
		"disk-full": "The drive on this PC is full. Free up space on the drive, then try again.",
		"disk-failed": "This browser reported a drive error.",
		"disk-ask": "Your Linux runs from a file on this PC. This browser needs your permission to open it again. Choose \"Try again\", then \"Allow on every visit\" so you won't be asked next time.",
		"disk-away": "This browser can't read the file your Linux runs from. Reconnect its drive, then choose \"Try again\". If you've moved or renamed the file, choose \"Choose the file\". You haven't lost anything.",
		"disk-changed": "The file your Linux runs from has changed or another file has replaced it. Your Linux stopped before it could mix up the two disks. Put the right file back or choose \"Choose the file\". Your changes are safe in this browser.",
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
