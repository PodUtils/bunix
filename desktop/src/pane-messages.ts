// SPDX-License-Identifier: 0BSD
// What a pane (pane.ts) and the DesktopView say to each other. All of it is
// plain data: a pane can be in another process of the browser, behind a
// MessagePort.

import { HID_KINDS, type Hid } from "./hid.ts";
import type { Input } from "./line.ts";
import type { ToPage } from "./protocol.ts";

export type FromPane =
	/** Into the line of all input. `use`: the user does something, and does not only move over the screen. */
	| { t: "input"; m: Input; use: boolean }
	/** The user pressed the keys for "paste", of which `code` is the last. "pasted" comes, if the browser has something. */
	| { t: "paste-key"; code: number }
	| { t: "pasted"; text: string | null; files: File[] }
	/** The user pressed the keys for "copy". It comes after its key. */
	| { t: "copies" }
	/** The text of "copied" is in the clipboard of the PC, or the browser did not allow it. */
	| { t: "wrote"; ok: boolean }
	/** Dropped on the pane. */
	| { t: "files"; files: File[] }
	/** The size of the element in pixels of the guest, and pixels for each inch at the usual size. */
	| { t: "size"; width: number; height: number; dpi: number }
	/** The user has this pane before them now. */
	| { t: "focus" }
	/** What is on the screen now, for a guest that did not hear of the last page, or of its end. */
	| { t: "now"; all: Hid[] }
	/** The user has a finger or a pen: programs need the device. */
	| { t: "device"; kind: Hid["t"] }
	/** The whole picture again, and: the last "pixels" are drawn (both without shared memory). */
	| { t: "all" | "drawn" }
	| { t: "settings" }
	| { t: "log"; text: string };

export type ToPane =
	| Extract<ToPage, { t: "screen" | "wake" | "pixels" | "cursor" }>
	/** `known`: the guest has an agent. `up`: it answers now. `devices`: the bits of HID_BITS that programs have. */
	| { t: "agent"; known: boolean; up: boolean; devices: number }
	/** The devices of the agent went away: X let go of all fingers and of the pen. */
	| { t: "forget" }
	/** A program copied this for the user: put it into the clipboard of the PC. */
	| { t: "copied"; text: string };

export const HID_BITS = Object.fromEntries(HID_KINDS.map((k, i) => [k, 1 << i])) as Record<Hid["t"], number>;
