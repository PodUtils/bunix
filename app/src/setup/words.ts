// SPDX-License-Identifier: 0BSD
// All text of setup. Plain words: the reader has never used Linux. Each
// Linux word is explained where it stands. Another language is another table
// with the same names. The numbers come from the caller, already in words.

import { UNNAMED } from "../without.ts";
import { CATALOG, entry } from "./choices.ts";
import type { Page } from "./frame.ts";
import type { State } from "./state.ts";

export interface CardWords {
	title: string;
	line: string;
}

const EN = {
	pages: {
		welcome: "Welcome", system: "Choose Linux", use: "Desktop", features: "Programs", pc: "Settings", summary: "Summary", progress: "Installation", ready: "Ready",
	} satisfies Record<Page, string>,
	railLabel: "Setup steps",
	stepOf: (n: number, all: number) => `Step ${n} of ${all}`,
	next: "Next",
	back: "Back",
	change: "Change",
	recommended: "Recommended",

	welcome: {
		title: "Set up Linux in this browser",
		lead: (os: string) => `${os || "Your operating system"} stays as it is. Linux runs in this browser. Your Linux files stay here when you close the tab. You can delete your Linux and its files at any time. You don't need an account.`,
		main: "Install the recommended Linux",
		text: (bytes: string, time: string | null) => `Install text only: ${bytes}${time ? `, ${time}` : ""}`,
		textNote: "It has no desktop, and you can't add one later yet.",
		noDesktop: "This one is text only, without a desktop, and you can't add one later yet. If you want a desktop, choose \"Choose my own setup\".",
		own: "Choose my own setup",
		open: "Open a saved copy (.bunix file)",
		what: (what: string, bytes: string, space: string, time: string | null) => `We recommend ${what} for this PC. Setup downloads about ${bytes}. You'll need about ${space} on the drive.${time ? ` Setup takes ${time} on your connection.` : ""}`,
		check: "Can this PC run Linux?",
		allGood: "This PC can run Linux.",
		is: { ok: "OK", unknown: "Unknown", look: "Needs attention" },
		browser: "Browser",
		browserOk: (name: string) => `${name} can run Linux.`,
		memory: "Memory",
		memoryOk: (gb: string) => `This browser reports about ${gb} of memory.`,
		memoryMore: (gb: string) => `This browser reports at least ${gb} of memory.`,
		memoryUnknown: "This browser doesn't say how much memory this PC has. You can still start Linux.",
		space: "Space on the drive",
		spaceOk: (free: string) => `This site can use ${free} on the drive.`,
		spaceMuch: "There's enough space on the drive.",
		spaceUnknown: "This browser doesn't say how much space is free. You can still start Linux.",
		test: "This is a test version of bunix. A later version might not open the Linux you set up now. Clearing this site's data deletes your Linux and its files. The browser can also clear them if the drive fills up. To keep a copy, open your Linux and choose \"Save to a file\".",
	},

	system: {
		title: "Which Linux would you like?",
		lead: "Different groups make their own versions of Linux. If you're unsure, choose the one marked \"Recommended\".",
		size: (bytes: string) => `Download size: ${bytes}`,
		/** The line that says who made what. */
		/** Which project the packages are from. */
		origin: (bytes: string, project: string) => (project ? `${bytes} to download. Software from ${project}.` : `${bytes} to download.`),
		notMade: "The names and logos belong to these projects. They don't make or endorse bunix.",
	},
	/** For whom each system is. A system that is not here shows its title only. */
	systems: {
		debian: { title: "Debian", project: "the Debian project", line: "Reliable, and a good choice for anyone. It changes slowly, and most Linux guides online apply to it." },
		ubuntu: { title: "Ubuntu", line: "Built on Debian, with newer programs. Many guides online are written for it.", project: "Ubuntu" },
		arch: { title: "Arch Linux", line: "Updates arrive frequently. Choose it if you want to learn how Linux works.", project: "Arch Linux ARM" },
		alpine: { title: "Alpine Linux", line: "Small and quick to download. Best if you already know Linux. Some programs need a different system.", project: "Alpine Linux" },
	} as Record<string, CardWords & { project: string }>,

	use: {
		title: "How will you use Linux?",
		lead: "Choose a desktop to use programs in windows. Choose text only to type commands.",
		desktop: { title: "Desktop", line: "Use a menu and a mouse pointer. Programs open in windows." } satisfies CardWords,
		terminal: { title: "Text only", line: "Type commands in a window called a terminal. This setup needs fewer files." } satisfies CardWords,
		notLater: "You can't add a desktop later yet.",
		more: (bytes: string, memory: string) => `Adds ${bytes} to the download. Uses up to ${memory} of memory.`,
		less: (bytes: string, memory: string) => `Downloads ${bytes} in all. Uses up to ${memory} of memory.`,
	},

	features: {
		title: "Which programs would you like?",
		lead: "Tick the programs you want to have when Linux opens.",
		none: "Your Linux comes with the basic programs. You can add more after setup.",
		size: (bytes: string) => bytes,
		needs: (what: string) => `This choice also adds ${what}.`,
		stays: "It's a fixed part of this Linux, so it can't be removed.",
		added: (what: string) => `Setup also added ${what} to your selection.`,
		gone: (what: string) => `Setup also removed ${what} from your selection.`,
		chosen: (n: number, bytes: string) => (n ? `${n} selected, ${bytes} to download` : "Just the basic programs, which are always included."),
		notSet: "Not set",
		everything: "Show everything",
		everythingHelp: "Pick each program by itself, search, or add any program by its name.",
		less: "Show only the usual choices",
		allLead: "Tick exactly what you want. Nothing else is installed.",
		find: "Search",
		findHelp: "For example: editor, video or Python",
		found: (n: number) => (n ? `${n} found.` : "Nothing found here. You can still add a program by its name below."),
		name: "Another program, by its name",
		nameHelp: (system: string, remove?: string) => `The name that ${system} uses for it, for example neovim. Setup installs it at the end, and asks you if it can't find it.${remove ? ` To remove it later, type "${remove} neovim" in the terminal.` : ""}`,
		remove: { debian: "sudo apt remove", ubuntu: "sudo apt remove", arch: "sudo pacman -R", alpine: "sudo apk del" } as Record<string, string>,
		namedSize: "The size of programs added by name is unknown, so this number is without them.",
		known: (name: string, title: string) => `${name} is ${title}. It's ticked in the list above now.`,
		add: "Add",
		badName: "That isn't the name of a program. Names have small letters, digits and dashes, for example neovim.",
		take: (name: string) => `Remove ${name}`,
		notHere: (n: number) => `Not possible here (${n})`,
		notWith: (system: string) => `Nobody has tested these with ${system} yet, so setup doesn't offer them:`,
		noLine: "These need the internet service of this site, and it has none:",
	},
	with: (system: string, what: string) => `${system} with ${what}`,

	pc: {
		title: "Settings for your Linux",
		lead: "Check the settings below. Setup uses this browser's settings where your Linux supports them.",
		name: "Your name (optional)",
		nameHelp: "Linux programs can show your name in places like documents you write.",
		badName: "Use 64 characters or fewer. Leave out hidden characters, colons and commas.",
		own: "Name your Linux (optional)",
		ownOnly: (full: string) => `Its full name is ${full}. This name helps you find it.`,
		ownHelp: (name: string, host: string) => `Its full name is ${name}. You'll see "${host}" where you type commands.`,
		language: "Language for Linux programs",
		languageHelp: "Many Linux programs are available only in English.",
		keyboard: "Keyboard layout",
		keyboardHelp: "The desktop uses this layout. If a key types a different letter than the one on it, change the layout here.",
		zone: "Time zone",
		more: "Memory and storage",
		memory: "Memory limit for your Linux",
		memoryHelp: "A higher limit gives Linux more room for large programs. Leave enough memory for this browser and your other programs.",
		disk: "Space limit for your Linux files",
		diskHelp: "The disk grows as you save files. You can set a limit here before setup creates it.",
		usual: (what: string) => `${what} (default)`,
	},

	summary: {
		title: "Ready to install",
		lead: "Choose \"Install\" to start setup.",
		noDesktop: "This Linux will be text only, and you can't add a desktop to it later yet.",
		namedCosts: "The size of the programs you added by name is unknown. The numbers above are without them, so setup may need more download data, drive space and time.",
		main: "Install",
		name: "Name",
		system: "Linux",
		use: "Desktop or text only",
		features: "Programs",
		nothing: "Basic programs only",
		you: "Your name",
		place: "Language and time zone",
		load: "Download size",
		space: "Space on the drive",
		time: "Time needed",
		about: (x: string) => `About ${x}`,
		timeUnknown: "Setup couldn't measure your connection speed to estimate the time. You can still install Linux.",
		noRoom: (needs: string, free: string) => `Your Linux needs about ${needs}. This browser can give the site only ${free}. Free up space on the drive or choose fewer programs.`,
		timeText: (time: string) => `${upper(time)} on your connection. You can use other tabs while you wait.`,
		saver: "This browser has data saver turned on. Setup downloads the system files during installation. The download may count toward your data plan.",
	},

	progress: {
		title: "Installing your Linux",
		lead: "You can use other tabs and programs during setup. Close this tab to pause and keep your progress. To continue, open this page again in this browser.",
		again: "Picking up where setup left off",
		againLeft: (done: string, left: string) => `Setup already has ${done} of the files that Linux needs to start. There's about ${left} of them left. The other system files download while you use Linux.`,
		againLoaded: "Setup already has the files that Linux needs to start, and goes on with the next step. The other system files download while you use Linux.",
		left: (time: string) => `${upper(time)} left`,
		measuring: "Estimating the time left",
		fileTime: "The time left depends on the work in your setup file.",
		waiting: "Waiting",
		stop: "Cancel installation",
		stopTitle: "Delete this unfinished installation?",
		stopText: "Deleting removes this unfinished copy of Linux and its files from this browser. Your other copies of Linux on this site and your other files on this PC stay where they are. To pause and keep your progress, close this tab.",
		stopYes: "Delete unfinished installation",
		lateTitle: "Your Linux is finished already",
		lateText: "Setup finished before you chose to delete it, so nothing was deleted. To delete this Linux, open it and choose \"More\".",
		lateYes: "Open Linux",
		heldTitle: "Another tab is still using these files",
		heldText: "Close the other tab with this Linux, then try again. Until then, nothing is deleted.",
		say: "Show Linux messages",
		done: "Done",
		now: "In progress",
		later: "Not started",
		loaded: (done: string, all: string, rate: string) => (rate ? `${done} of ${all}, ${rate} per second` : `${done} of ${all}`),
		at: (what: string, n: number, all: number) => (all > 1 ? `${what} (${n} of ${all})` : what),
	},
	/** The states of a setup, as the user sees them. */
	states: {
		loading: "Download the files that Linux needs to start",
		starting: "Prepare Linux and start it for the first time",
		settings: "Apply your Linux settings",
		features: "Install your programs",
		packages: "Install packages from the setup file",
		checking: "Restart Linux and check the installation",
		commands: "Run commands from the setup file",
		saving: "Save your Linux, close it and open it again",
	} satisfies Record<Exclude<State, "chosen" | "reopening" | "ready">, string>,

	/** A program of an installed Linux whose files are not whole. */
	incomplete: {
		fetching: (ids: string[], done: string, all: string) => `Some files of ${titles(ids)} are missing in this browser. Getting them again: ${done} of ${all}.`,
		title: (ids: string[]) => `${upper(titles(ids))}: some files are missing, and the site doesn't send them`,
		text: (all: string[]) => `Try again, or start without saving. Then you have your home folder, and changes in it are kept. Everything else is like in a new Linux with only the basic programs, so without ${titles(all)}. Programs and settings that you added are back when nothing is missing any more, and those that you add now are gone then. Programs that were still open are closed.`,
		again: "Try again",
		start: "Start without saving",
		now: (ids: string[]) => `Started without ${titles(ids)}. Only your home folder is saved.`,
		back: "Start with everything",
		backText: "Linux restarts. What is open now is closed, and only your home folder stays. If the files are still missing, you're asked again.",
		backYes: "Restart",
	},

	trouble: {
		again: "Try again",
		offline: "You're offline. Setup has kept your files and progress. It will continue when you're back online.",
		slow: "The site isn't responding. Setup has kept your files and progress. It will try again on its own.",
		shared: "Another tab is downloading the same files. Setup continues here when they're ready.",
		damaged: "The downloaded file is damaged or incomplete. Setup could not use it. Choose \"Try again\" to download it again.",
		gaveUp: "The site isn't responding. Setup has kept your files and progress. Choose \"Try again\" when you're ready, or close this tab and come back later.",
		storeFull: "This browser can't give this site any more room, so setup is waiting. Free up space on the drive of this PC, or delete a copy of Linux on this site that you don't need, then choose \"Try again\".",
		full: "This browser couldn't save any more Linux files. Free up space on the drive, then choose \"Try again\". Setup will pick up where it left off.",
		update: "Setup couldn't finish updating the desktop.",
		leave: "Leave it for now",
		noRoomHere: "This browser can't give this site any more room, so Linux couldn't save. Free up space on the drive of this PC, or delete a copy of Linux on this site that you don't need, then choose \"Try again\".",
		atLimit: "Linux reached the drive space limit that you set for it. Raise the limit, or delete files in Linux, then choose \"Try again\".",
		guestFull: "Linux ran out of space. Free up space inside Linux, then choose \"Try again\".",
		feature: (what: string) => `Setup couldn't install "${what}". Your Linux works without it.`,
		skip: (what: string) => `Continue without "${what}"`,
		tested: (what: string) => `"${what}" is installed, but it didn't pass a quick test, so it might not work.`,
		keep: "Keep it and continue",
		notRemoved: (what: string) => `Linux couldn't remove "${what}". You can keep it and continue.`,
		needed: (what: string, by: string[]) => `You installed ${list(by)} yourself, and ${by.length > 1 ? "they need" : "it needs"} "${what}". Nothing was removed. To remove "${what}" too, first remove ${list(by)} in Linux, then choose "Try again".`,
		settings: (steps: string[]) => `Linux couldn't apply ${list([...new Set(steps.map((x) => SETTINGS[x] ?? SETTINGS.other!))])}. You can still use your Linux. You can change these settings later.`,
		skipSettings: "Continue with current settings",
		other: "Setup stopped. Choose \"Try again\" to pick up where you left off. If setup stops again, choose \"Show Linux messages\" below to see why.",
	},

	programs: {
		title: "Add or remove programs",
		lead: "Tick the programs you want. Your Linux keeps running while its package manager makes the changes.",
		nothing: "Nothing changes yet.",
		noDesktop: (what: string) => `This Linux is text only, and you can't add a desktop to it yet. So the list doesn't have ${what ? `programs that need one, such as ${what}` : "programs that need one"}.`,
		never: (what: string) => `You can't add ${what || "some programs"} to this Linux.`,
		another: (bytes: string | null) => `To use them, set up another Linux with a desktop.${bytes ? ` That downloads up to ${bytes}.` : ""} This Linux and its files stay as they are. You can't move files from one Linux to another yet.`,
		adds: (what: string, bytes: string, space: string) => `Adds ${what}. That downloads about ${bytes} and needs about ${space} on the drive.`,
		desktopTime: (seconds: number) => seconds > 0 ? `Adding the desktop took ${time(seconds)} on the test PC.` : "The installation time is unknown.",
		memory: (mib: number | undefined, gib: number) => `${mib ? `The desktop needs ${mib} MB of memory, and Linux` : "The memory needed is unknown. Linux"} restarts once to open it.${gib <= 4 ? " This PC has little memory. Close other tabs and programs while you use the desktop." : ""}`,
		removes: (what: string) => `Removes ${what}. Linux may also remove programs that need these packages and dependencies it no longer uses. The files that belong to these programs go too, even if you changed them. Your files in the home folder stay.`,
		apply: "Apply",
		back: "Back to Linux",
		working: "Changing your programs",
		workingLead: "You can go back to Linux and keep working. To check progress, open \"Add or remove programs\" again.",
		behind: "Back to Linux, keep going",
		step: {
			add: (what: string, n: number, all: number) => `Installing ${what} (${n} of ${all})`,
			remove: (what: string, n: number, all: number) => `Removing ${what} (${n} of ${all})`,
			test: (what: string, n: number, all: number) => `Testing ${what} (${n} of ${all})`,
			update: (what: string, n: number, all: number) => `Updating ${what} (${n} of ${all})`,
		},
		done: "Program changes finished",
		doneLead: "You can return to Linux.",
		restartLead: "The desktop is installed. To open it, Linux has to restart once. Your open programs will close, and your files stay.",
		restart: "Restart and open the desktop",
		newer: (bytes: string) => `A newer desktop is ready. It downloads about ${bytes}. Your files and settings stay.`,
		show: "Show",
		notNow: "Not now",
		update: (bytes: string) => `Update the desktop (about ${bytes})`,
		updates: (bytes: string, space: string) => `Updates the desktop. That downloads about ${bytes} and needs about ${space} on the drive. Linux restarts once to use it. Your files and settings stay. If you changed a desktop file in /etc, Linux keeps your copy in /var/lib/bunix/replaced.`,
		updatesLater: "A newer desktop comes with a new version of bunix. This page tells you then, and asks.",
		updatedLead: "The desktop is updated. To use it, Linux has to restart once. Your open programs will close, and your files stay.",
		restartOnly: "Restart Linux",
		notUpdated: "The desktop isn't updated yet. You can try again in \"Add or remove programs\".",
		later: "Later",
		cut: "Setup was still changing your programs when this page closed.",
		moved: "Setup was still changing your programs when your Linux moved to another tab.",
		stayed: (what: string) => `Still in Linux, because you installed them yourself: ${what}.`,
		noRecord: "The programs that came with the desktop are still in Linux, because it has no record of which ones they were.",
		goOn: "Continue",
		repairing: "Linux is repairing a program change that was interrupted. This can take a minute or two.",
		leftovers: (n: number, what: string) => `A removal of programs was interrupted earlier. ${n === 1 ? "One package is" : `${n} packages are`} only half removed: ${what}.`,
		more: (n: number) => `${n} more`,
		finish: "Finish removing",
		busy: (who: string) => `Another program in Linux is installing or removing software (${who}). This page waits until it is done. Finish it in the terminal.`,
		halfBefore: (what: string) => `Linux has a package that isn't set up completely: ${what}. If this doesn't work, that can be why. In the terminal, "sudo dpkg --configure -a" says what is wrong.`,
		unfinished: (what: string) => `Still not finished: ${what}.`,
		broken: (what: string) => `Not set up completely in Linux: ${what}.`,
		notDone: "Program changes are not finished",
		notDoneLead: "Some packages are still unfinished. You can go back to Linux, and continue later.",
	},

	home: {
		title: "Your Linux computers",
		open: "Open",
		goOn: "Continue setup",
		unfinished: "Setup isn't finished yet",
		add: "Set up another Linux",
		remove: "Delete",
		today: (at: string) => `Last used today at ${at}`,
		yesterday: (at: string) => `Last used yesterday at ${at}`,
		date: (day: string) => `Last used ${day}`,
		removeTitle: (name: string) => `Delete "${name}"?`,
		removeText: "This deletes this Linux and all its files from this browser, and nobody can bring them back. Your other copies of Linux stay. To keep a copy, open it first and choose \"Save to a file\".",
		removeYes: "Delete it",
		cannotTitle: "It's still in use",
		cannotText: "Another tab is using this Linux. Close that tab, then try again.",
		ok: "OK",
		back: "Back to your Linux computers",
		addTitle: "Set up another Linux",
		addLead: "It gets its own programs, files and settings. The Linux you already have stays as it is.",
	},

	own: {
		use: "Use my own Linux",
		title: "Use your own Linux",
		lead: "Bring a Linux system from a file or from a container image. Setup makes a computer from it. Your file stays as it is.",
		fileTitle: "From a file",
		file: "A .tar file with a whole Linux system, also packed (.tar.gz, .tar.xz, .tar.zst), or a file from \"docker save\".",
		choose: "Choose a file",
		imageTitle: "From a container image",
		image: "Name of the image",
		imageHelp: "For example: fedora:latest, or docker.io/library/alpine:3. The image must be public.",
		get: "Get this image",
		badName: "That isn't the name of a container image. Try something like fedora:latest.",
		arm: "It must be a Linux for 64-bit ARM processors (arm64 or aarch64). A Linux made for an Intel or AMD PC can't start here.",
		time: "This takes a few minutes. While it works, it needs about four times the size of your file on the drive.",
		noLine: "To do this, bunix needs its internet service, and this site has none.",
		working: "Making a computer from your Linux",
		workingLead: "You can use other tabs and programs meanwhile. Keep this tab open: if you close it, you'll need to start this step again.",
		steps: { helper: "Start a helper Linux", tools: "Prepare the tools", read: "Read your Linux and check it", keep: "Save it in this browser" },
		/** What happens in the step "read". */
		parts: { get: "Loading it", unpack: "Unpacking it", look: "Looking at its files", sort: "Putting its files in order", pack: "Packing it for this browser" } as Record<string, string>,
		bytes: (n: string) => `Checking it: ${n} so far`,
		stop: "Cancel",
		faults: {
			architecture: "This Linux is made for another kind of processor. It needs to be one for 64-bit ARM (arm64 or aarch64).",
			archive: "This doesn't look like a whole Linux system. Setup needs a .tar file with folders such as etc, usr and bin, or a file from \"docker save\".",
			digest: "The image arrived with wrong content, so setup didn't use it. Try again.",
			space: "There wasn't enough room to unpack this Linux. Free up space on the drive, then try again.",
			source: "Setup couldn't find this image. Check its name, and that it's public.",
			network: "The connection to the image's server broke. Check your internet connection, then try again.",
		} as Record<string, string>,
		other: (detail: string) => `Setup couldn't use this Linux. ${detail}`,
	},

	ready: {
		title: "Your Linux is ready",
		lead: (name: string) => `Welcome${name ? `, ${name}` : ""}. Open Linux to start using it.`,
		main: "Open Linux",
		untested: (what: string) => `${what}: installed, but it didn't pass a quick test. It might not work yet.`,
		missing: (what: string) => `Left out: ${what}. Your Linux works without it.`,
		hintDesktop: "Open the desktop menu to see your programs. Your files are in the \"Home\" folder.",
		hintText: "You can type commands now. Try typing date and pressing Enter to see the date and time.",
		rest: (left: string) => `You can start now. This page still downloads ${left} of system files. When it's done, your Linux also starts without internet.`,
		noRoom: (left: string) => `You can start now. There's no room on the drive for the last ${left} of system files. Free up some space, and this page goes on by itself. Until then, Linux needs internet to start.`,
		all: "All system files are in this browser now.",
		/** How a program is installed, by system. */
		install: { debian: "sudo apt install", ubuntu: "sudo apt install", arch: "sudo pacman -S", alpine: "sudo apk add" } as Record<string, string>,
		installHint: (command: string) => `To install a program, type ${command} followed by a space and the program's name.`,
	},
};
/** The settings as the guest names them when it refuses one. */
const SETTINGS: Record<string, string> = { host: "the name of your Linux", hosts: "the name of your Linux", name: "your name", zone: "the time zone", language: "the language", keyboard: "the keyboard layout", other: "one of your settings" };
export type SetupWords = typeof EN;
export const text: SetupWords = EN;

/** A time in words. It never says more than it knows. */
export function time(seconds: number): string {
	if (seconds < 50) return "less than a minute";
	const m = Math.round(seconds / 60);
	if (m <= 1) return "about a minute";
	if (m < 10) return `about ${m} minutes`;
	if (m < 55) return `about ${Math.round(m / 5) * 5} minutes`;
	const h = Math.round(seconds / 1800) / 2;
	return h <= 1 ? "about an hour" : `about ${h} hours`;
}

/** The same words at the start of a line. */
export const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** "a", "a and b", "a, b and c" */
export const list = (all: string[]): string => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);

export const systemWords = (id: string, title: string): CardWords & { project: string } => Object.hasOwn(text.systems, id) ? text.systems[id]! : { title, line: "", project: title };
const titles = (ids: string[]): string => list(ids.map((id) => id === UNNAMED ? "the programs of this copy" : featureWords(id).title));
/** `id` can be several ones: "desktop+browser". */
export const featureWords = (id: string): CardWords & { short: string } => {
	if (id.includes("+")) return { title: list(id.split("+").map((x) => featureWords(x).title)), short: id, line: "" };
	const { title = id, line = "", short = title } = entry(id) ?? {};
	return { title, line, short };
};
export const groupWords = (id: string): string => CATALOG.groups[id] ?? id;
/** What a recipe has, in a few words: "Debian with a desktop and a web browser". */
export const recipeWords = (system: string, features: string[]): string => (features.length ? text.with(system, list(features.map((f) => featureWords(f).short))) : system);
