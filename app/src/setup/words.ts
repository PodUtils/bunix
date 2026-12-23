// SPDX-License-Identifier: 0BSD
// All text of setup. Plain words: the reader has never used Linux. Each
// Linux word is explained where it stands. Another language is another table
// with the same names. The numbers come from the caller, already in words.

import type { FeatureGroup } from "../release.ts";
import type { Page } from "./frame.ts";
import type { State } from "./state.ts";

export interface CardWords {
	title: string;
	line: string;
}

const EN = {
	pages: {
		welcome: "Welcome", system: "System", use: "Desktop", features: "Programs", pc: "This PC", summary: "Summary", progress: "Installation", ready: "Ready",
	} satisfies Record<Page, string>,
	railLabel: "Steps of the setup",
	stepOf: (n: number, all: number) => `Step ${n} of ${all}`,
	next: "Next",
	back: "Back",
	change: "Change",
	recommended: "Recommended",

	welcome: {
		title: "Set up Linux in this browser",
		lead: (os: string) => `${os || "Your system"} stays as it is. Linux lives in this browser: its files stay here when you close the tab, and you can delete it at any time. You need no account.`,
		main: "Install the recommended Linux",
		own: "Choose myself",
		open: "Open a saved Linux (.bunix file)",
		what: (what: string, bytes: string, space: string, time: string | null) => `Recommended for this PC: ${what}. It loads about ${bytes}, needs about ${space} on the drive${time ? `, and takes ${time} on this line` : ""}.`,
		check: "Check of this PC",
		allGood: "This PC can run Linux.",
		is: { ok: "Good", unknown: "Not known", look: "Look at this" },
		browser: "Browser",
		browserOk: (name: string) => `${name} can run Linux.`,
		memory: "Memory",
		memoryOk: (gb: string) => `This PC has ${gb}. That is enough.`,
		memoryMore: (gb: string) => `This PC has ${gb} or more. That is enough.`,
		memoryUnknown: "The browser does not say how much this PC has. Linux can start all the same.",
		space: "Space on the drive",
		spaceOk: (free: string) => `This site can use ${free}.`,
		spaceUnknown: "The browser does not say how much is free. Linux can start all the same.",
		test: "This is a test version of bunix: a later one may not open the Linux that you make now. Who clears the data of this site in the browser also deletes Linux. For a copy that is safe, open Linux and choose \"Save to a file\".",
	},

	system: {
		title: "Which Linux do you want?",
		lead: "Different groups of people make Linux, each in its own way. If you are not sure, take the one marked \"Recommended\".",
		size: (bytes: string) => `Loads ${bytes}`,
		/** The line that says who made what. */
		/** Which project the packages are from. */
		origin: (bytes: string, project: string) => (project ? `${bytes} to load, with packages from ${project}.` : `${bytes} to load.`),
		notMade: "These projects do not make or approve bunix.",
	},

	/** For whom each system is. A system that is not here shows its title only. */
	systems: {
		debian: { title: "Debian", project: "the Debian project", line: "Calm and reliable. It changes little, and most guides on the web fit it. Good for everybody." },
		ubuntu: { title: "Ubuntu", line: "Made from Debian, with newer programs. Many guides on the web are for it.", project: "Ubuntu" },
		arch: { title: "Arch Linux", line: "Always the newest programs. For people who want to learn how Linux works inside.", project: "Arch Linux ARM" },
		alpine: { title: "Alpine Linux", line: "Very small and quick to load. For people who know Linux. Some programs do not run on it.", project: "Alpine Linux" },
	} as Record<string, CardWords & { project: string }>,

	use: {
		title: "How do you want to use it?",
		lead: "Take the desktop for programs with windows. Take only text to type commands. You can add the desktop later.",
		desktop: { title: "With a desktop", line: "Programs open in windows, with a menu and a mouse pointer, as on the PC that you know." } satisfies CardWords,
		terminal: { title: "Only with text", line: "A window where you type commands, called a terminal. It is smaller and quicker, and needs less memory." } satisfies CardWords,
		more: (bytes: string, memory: string) => `Loads ${bytes} more. Uses up to ${memory} of memory.`,
		less: (memory: string) => `Uses up to ${memory} of memory.`,
	},

	features: {
		title: "Which programs do you want?",
		lead: "You can add and remove programs at any time later, so there is no wrong choice here.",
		none: "This Linux comes with its basic programs. You can add more after the setup.",
		size: (bytes: string) => bytes,
		needs: (what: string) => `This also adds: ${what}`,
		added: (what: string) => `Also added: ${what}.`,
		gone: (what: string) => `Also removed: ${what}.`,
		chosen: (n: number, bytes: string) => (n ? `${n} chosen, ${bytes} to load` : "No more programs chosen. The basic ones are always there."),
	},
	groups: { daily: "For every day", code: "To write programs", server: "For servers" } satisfies Record<FeatureGroup, string>,
	/** The features by their ids. `short` goes after "with". */
	feature: {
		desktop: { title: "Desktop", short: "a desktop", line: "Programs in windows, a menu and a mouse pointer." },
		browser: { title: "Web browser", short: "a web browser", line: "Firefox, inside Linux." },
		office: { title: "Office", short: "an office", line: "LibreOffice: texts, tables and slides. It opens Word and Excel files." },
		media: { title: "Pictures and media", short: "programs for pictures and media", line: "GIMP to change pictures, and a player for music and video." },
		tools: { title: "Handy tools", short: "handy tools", line: "mc, a file manager with two columns, and htop, which shows what Linux is doing. Both work without a desktop." },
		python: { title: "Python", short: "Python", line: "A language that is good to learn with, and its package tool pip." },
		node: { title: "Node.js", short: "Node.js", line: "JavaScript outside the browser, and its package tool npm." },
		code: { title: "Programming tools", short: "programming tools", line: "The C and C++ compiler, make, and git to keep versions of your work." },
		containers: { title: "Containers", short: "containers", line: "Podman: runs programs that come packed with all that they need, like Docker." },
		ssh: { title: "Remote access", short: "remote access", line: "SSH: connects to other computers, and copies files to and from them." },
	} as Record<string, CardWords & { short: string }>,
	with: (system: string, what: string) => `${system} with ${what}`,

	pc: {
		title: "Settings inside Linux",
		lead: "Language, time and keyboard come from your browser. If they look right, go on. You can change all of it later.",
		name: "Your name (you can leave it empty)",
		nameHelp: "Programs in Linux can show it, for example in a text that you write.",
		badName: "Please use at most 64 characters, and no \":\" or \",\".",
		own: "A name for this Linux (you can leave it empty)",
		ownHelp: (name: string, host: string) => `Its full name is ${name}. In front of each command Linux shows "${host}".`,
		hem: "The hem of your cloth carries this name in ones and zeros.",
		language: "Language of the programs in Linux",
		languageHelp: "Many programs in Linux have texts in English only.",
		keyboard: "Keyboard",
		keyboardHelp: "The desktop needs it. If a key gives another letter than the one on it, change it here.",
		zone: "Time zone",
		more: "Memory and space",
		memory: "Most memory that Linux can use",
		memoryHelp: "Linux takes only what its programs use, and gives the rest back.",
		disk: "Most space that the files of Linux can use",
		diskHelp: "The files of Linux take only the space that they need.",
		usual: (what: string) => `${what} (normal)`,
	},

	summary: {
		title: "Ready to install",
		lead: "Setup starts when you click \"Install\".",
		main: "Install",
		name: "Name",
		system: "Linux",
		use: "Use",
		features: "Programs",
		nothing: "Only the basic programs",
		you: "You",
		place: "Language and time",
		load: "Download",
		space: "Space on the drive",
		time: "Time",
		about: (x: string) => `About ${x}`,
		timeUnknown: "Not known, because the line could not be measured. You can start all the same.",
		noRoom: (needs: string, free: string) => `This Linux needs about ${needs}, and the browser can give this site only ${free}. Make space on the drive of this PC, or choose fewer programs.`,
		timeText: (time: string) => `${upper(time)} on this line. You can use other tabs in that time.`,
		saver: "This browser is set to save data. Setup loads all of the download at once, and your internet plan may count it.",
	},

	progress: {
		title: "Linux is being installed",
		lead: "You can use other tabs and programs. To pause, close this tab. To go on, open this page again in the same browser.",
		again: "The setup of Linux goes on",
		againLeft: (done: string, left: string) => `${done} were downloaded and checked before. ${left} are left.`,
		againLoaded: "The files of the system are here. Setup goes on with the next step.",
		left: (time: string) => `${upper(time)} left`,
		measuring: "Setup measures how long it takes",
		waiting: "Waiting",
		stop: "Cancel this installation",
		stopTitle: "Delete this unfinished Linux?",
		stopText: "To pause only, close the tab instead. Deleting takes this unfinished Linux out of the browser. Your files on this PC and other Linux machines of this page stay.",
		stopYes: "Delete it",
		say: "What Linux says",
		done: "Done",
		now: "In progress",
		later: "Not started",
		loaded: (done: string, all: string, rate: string) => (rate ? `${done} of ${all}, ${rate} a second` : `${done} of ${all}`),
		at: (what: string, n: number, all: number) => (all > 1 ? `${what} (${n} of ${all})` : what),
	},
	/** The states of a setup, as the user sees them. */
	states: {
		loading: "Load Linux",
		starting: "Put Linux together and start it for the first time",
		settings: "Set your name, language and time",
		features: "Install your programs",
		checking: "Check that all of it works",
		saving: "Save Linux, close it and open it again",
	} satisfies Record<Exclude<State, "chosen" | "reopening" | "ready">, string>,

	trouble: {
		again: "Try again",
		offline: "There is no internet connection now. Setup goes on by itself when it is back. Nothing is lost.",
		slow: "The site does not answer now. Setup tries again by itself. Nothing is lost.",
		full: "The browser could not store more files of Linux. Make space on the drive of this PC, then click \"Try again\". Setup goes on where it stopped.",
		feature: (what: string) => `"${what}" could not be installed now. Linux works without it.`,
		skip: (what: string) => `Go on without "${what}"`,
		settings: (steps: string[]) => `Linux did not take ${list([...new Set(steps.map((x) => SETTINGS[x] ?? SETTINGS.other!))])}. It works without that, and you can change it later in Linux.`,
		skipSettings: "Go on without it",
		other: "Setup stopped. Click \"Try again\": it goes on where it stopped. If it stops again, open \"What Linux says\" below to see the reason.",
	},

	ready: {
		title: "Linux is ready",
		lead: (name: string) => `Welcome${name ? `, ${name}` : ""}. From now on this page opens your Linux at once.`,
		main: "Open Linux",
		missing: (what: string) => `Left out, because it could not be installed: ${what}.`,
		hintDesktop: "The menu at the lower left has all programs. Your files are in the folder \"Home\".",
		hintText: "Linux waits for commands. For a first try, type date and press Enter: it tells the date and the time.",
		/** How a program is installed, by system. */
		install: { debian: "sudo apt install", ubuntu: "sudo apt install", arch: "sudo pacman -S", alpine: "sudo apk add" } as Record<string, string>,
		installHint: (command: string) => `To install a program, type ${command} and its name.`,
	},
};
/** The settings as the guest names them when it refuses one. */
const SETTINGS: Record<string, string> = { host: "the name of this Linux", hosts: "the name of this Linux", name: "your name", zone: "the time zone", language: "the language", keyboard: "the keyboard", other: "one of the settings" };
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

export const systemWords = (id: string, title: string): CardWords & { project: string } => text.systems[id] ?? { title, line: "", project: title };
export const featureWords = (id: string): CardWords & { short: string } => text.feature[id] ?? { title: id, short: id, line: "" };
/** What a recipe has, in a few words: "Debian with a desktop and a web browser". */
export const recipeWords = (system: string, features: string[]): string => (features.length ? text.with(system, list(features.map((f) => featureWords(f).short))) : system);
