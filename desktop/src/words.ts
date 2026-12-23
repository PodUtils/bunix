// SPDX-License-Identifier: 0BSD
// All text that a user of the desktop sees on the page. Another language is
// another table with the same names.

export const words = {
	steps: { system: "Get the desktop", screen: "Start the screen", windows: "Start the panel and the menu" },
	starts: "The desktop starts",
	fetched: (mb: number) => `${mb} MB fetched. The first start needs the most.`,
	failed: "The desktop did not start. The terminal works as before.",
	ended: "The desktop ended. Your files are on the disk.",
	again: "Start it again",
	otherVersion: "This desktop belongs to another version of the page. Load the page again.",
	upload: (name: string) => `${name} goes to Downloads in Linux.`,
	uploaded: (name: string) => `${name} is in Downloads in Linux.`,
	notUploaded: (name: string) => `${name} did not arrive in Linux. Is there space on its disk?`,
	offer: (name: string, size: string) => `Linux sends you ${name} (${size}).`,
	save: "Save it on this PC",
	no: "No",
	tooLarge: (name: string) => `${name} is too large to come to this PC, or too many files wait for you.`,
	copied: (n: number) => `A program of Linux copied a text of ${n} characters.`,
	take: "Use it on this PC too",
	copyLong: "This text is too long for the clipboard of this PC. In Linux you can paste it.",
	copyOther: "Only text can go to the clipboard of this PC. In Linux you can paste it.",
	notPasted: "Nothing was pasted: the clipboard of this PC has no text for Linux, or Linux did not take it.",
	sound: "Click here to hear the sound of Linux.",
	settings: "Settings of the desktop",
	keyboard: "Keyboard",
	size: "Size of text and pictures",
	sizes: { auto: "As on this PC", small: "Smaller, more space", big: "Larger" },
	mute: "Sound of Linux off",
	full: "Full screen",
	close: "Close",
};
