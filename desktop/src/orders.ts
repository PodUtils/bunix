// SPDX-License-Identifier: 0BSD
// The frames that the page sends to the agent of the guest (agent.ts, guest/agent.c).

export type Order =
	/** The version of the page. */
	| "H"
	/** Text for the clipboard of the guest; answered with "k". */
	| "C"
	/** "WIDTH HEIGHT DPI" */
	| "S"
	/** "LAYOUT VARIANT" of xkeyboard-config */
	| "K"
	/** The name of a file that comes, then "D" frames (each answered with "a"), then "E". Answered with "p" PATH or "x" WHY. */
	| "F" | "D" | "E"
	/** Touch and pen (Hid), or "d" and the kinds of devices that the page needs. */
	| "I"
	/** Windows and displays (programs.ts). */
	| "W"
	/** Have X and the window manager taken all input? "P" also asks the program that got a click or a paste. Answered with "y", and "p" in it if a program answered. "E": the user goes on elsewhere (escape()). */
	| "Y"
	/** The answer to a file of the guest after its "e": taken, or not. "N" can come before the end too. */
	| "T" | "N";
