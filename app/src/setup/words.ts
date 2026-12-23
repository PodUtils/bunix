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
		lead: (os: string) => `You get a complete Linux computer in this browser. Your ${os ? `${os} ` : ""}files stay where they are, and you can remove Linux at any time.`,
		main: "Use the recommended setup",
		own: "Choose myself",
		open: "Open a saved Linux",
		what: (what: string, bytes: string, time: string | null) => `Recommended for this PC: ${what}. It loads ${bytes}${time ? ` and takes ${time} on this line` : ""}.`,
		check: "Check of this PC",
		allGood: "This PC can run Linux.",
		good: "Ready",
		look: "Look at this",
		browser: "Browser",
		browserOk: (name: string) => `${name} can run Linux.`,
		memory: "Memory",
		memoryOk: (gb: string) => `This PC has ${gb}. That is enough.`,
		memoryMore: (gb: string) => `This PC has ${gb} or more. That is enough.`,
		memoryUnknown: "The browser does not tell how much this PC has.",
		space: "Space on the drive",
		spaceOk: (free: string) => `This site can use ${free}.`,
		spaceUnknown: "The browser does not tell how much is free.",
		test: "This is a test version. A later version may not open the Linux that you make now. Save to a file what you want to keep.",
	},

	system: {
		title: "Which Linux do you want?",
		lead: "Different groups of people make Linux, each in its own way. If you do not know which one to take, take the first one.",
		size: (bytes: string) => `Loads ${bytes}`,
		/** The line that says who made what. */
		origin: (project: string) => `Made from packages of ${project}. bunix is not made or approved by that project.`,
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
		lead: "Both have the same files and the same programs. You can add the desktop later.",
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
		needs: (what: string) => `Needs: ${what}`,
		chosen: (n: number, bytes: string) => (n ? `${n} chosen, ${bytes} to load` : "Nothing chosen"),
	},
	groups: { daily: "For every day", code: "To write programs", server: "For servers" } satisfies Record<FeatureGroup, string>,
	/** The features by their ids. `short` goes after "with". */
	feature: {
		desktop: { title: "Desktop", short: "a desktop", line: "Programs in windows, a menu and a mouse pointer." },
		browser: { title: "Web browser", short: "a web browser", line: "Firefox, inside Linux." },
		office: { title: "Office", short: "an office", line: "LibreOffice: texts, tables and slides. It opens Word and Excel files." },
		media: { title: "Pictures and media", short: "programs for pictures and media", line: "GIMP to change pictures, and a player for music and video." },
		python: { title: "Python", short: "Python", line: "A language that is good to learn with, and its package tool pip." },
		node: { title: "Node.js", short: "Node.js", line: "JavaScript outside the browser, and its package tool npm." },
		code: { title: "Programming tools", short: "programming tools", line: "The C and C++ compiler, make, and git to keep versions of your work." },
		containers: { title: "Containers", short: "containers", line: "Podman: runs programs that come packed with all that they need, like Docker." },
		ssh: { title: "Remote access", short: "remote access", line: "SSH: connects to other computers, and copies files to and from them." },
	} as Record<string, CardWords & { short: string }>,
	with: (system: string, what: string) => `${system} with ${what}`,

	pc: {
		title: "A few details",
		lead: "Language, time and keyboard come from your browser. If they look right, go on. You can change all of it later.",
		name: "Your name, if you like",
		nameHelp: "Programs in Linux can show it, for example in a text that you write.",
		own: "A name for this Linux, if you like",
		ownHelp: (name: string, host: string) => `Its full name is ${name}. In front of each command Linux shows "${host}".`,
		language: "Language",
		languageHelp: "Many programs in Linux have texts in English only.",
		keyboard: "Keyboard",
		keyboardHelp: "The desktop needs it. If a key gives another letter than the one on it, change it here.",
		zone: "Time zone",
		more: "Memory and space",
		memory: "Memory for Linux, at most",
		memoryHelp: "Linux takes only what its programs use, and gives the rest back.",
		disk: "Space on the drive, at most",
		diskHelp: "The files of Linux take only the space that they need.",
		usual: (what: string) => `${what} (normal)`,
	},

	summary: {
		title: "Ready to install",
		lead: "Nothing is on this PC yet. Setup starts when you click \"Install\".",
		main: "Install",
		name: "Name",
		nameText: (own: string, name: string) => `${own} (${name})`,
		system: "Linux",
		use: "Use",
		features: "Programs",
		nothing: "Only the basic programs",
		you: "You",
		place: "Language and time",
		load: "Loads",
		space: "Needs on the drive",
		time: "Takes",
		timeText: (time: string) => `${upper(time)} on this line. You can use other tabs in that time.`,
		saver: "This line counts its data. Setup loads all of it now.",
	},

	progress: {
		title: "Linux is being installed",
		lead: "You can use other tabs and programs. You can also close this tab: setup goes on when you open the page again.",
		again: "The setup of Linux goes on",
		againLeft: (done: string, left: string) => `${done} were downloaded and checked before. ${left} are left.`,
		againLoaded: "All of it was downloaded before. Setup goes on where it stopped.",
		left: (time: string) => `${upper(time)} left`,
		measuring: "Setup measures how long it takes",
		waiting: "Waiting",
		stop: "Stop the setup",
		stopTitle: "Stop the setup?",
		stopText: "What is loaded so far is deleted from this browser. Nothing else on this PC changes.",
		stopYes: "Stop and delete",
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
		full: "The drive of this PC is full. Make space on it, then click \"Try again\". Setup goes on where it stopped.",
		feature: (what: string) => `"${what}" could not be installed now. Linux works without it, and you can add it later.`,
		skip: "Go on without it",
		other: "Setup stopped. Click \"Try again\": it goes on where it stopped.",
		elsewhere: "Setup runs in another tab of this browser. Go to that tab, or let setup go on here.",
		here: "Go on here",
	},

	ready: {
		title: "Linux is ready",
		lead: (name: string) => `Welcome${name ? `, ${name}` : ""}. From now on this page opens your Linux at once.`,
		main: "Open Linux",
		missing: (what: string) => `Not installed: ${what}. You can add it later under "More".`,
		hintDesktop: "The menu at the lower left has all programs. Your files are in the folder \"Home\".",
		hintText: "Type help and press Enter to see what you can do. To install a program, type sudo apt install and its name.",
	},
};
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
