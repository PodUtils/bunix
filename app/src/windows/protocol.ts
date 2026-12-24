// SPDX-License-Identifier: 0BSD
// The messages between the page that has the machine and a browser window that
// shows one program. The picture and the input have a port of their own, which
// comes with "surface": it belongs to the module of the desktop.

import { key, type SurfaceInfo } from "./data.ts";

export const VERSION = 1;
/** One window of a program, or a program that shall start. */
export type Target = { t: "surface"; id: string; instance: string } | { t: "app"; app: string };
export type Reason = "version" | "target" | "ownership" | "limit" | "transport" | "timeout" | "unavailable" | "desktop";

export type ToHost =
	| { t: "hello"; version: number; machine: string; target: Target; lifetime: string }
	| { t: "visible"; on: boolean }
	/** The window goes away, or is loaded again. */
	| { t: "detach" }
	/** The program goes on, on the desktop. */
	| { t: "to-desktop" }
	| { t: "close-program" };

export type ToView =
	/** Linux starts the desktop or the program: that can take a while. */
	| { t: "starting" }
	/** With one port, for the module at this address. */
	| { t: "surface"; version: number; info: SurfaceInfo; instance: string; module: string; lifetime: string }
	| { t: "on-desktop"; target: Target & { t: "surface" } }
	| { t: "metadata"; info: SurfaceInfo }
	/** The program opened one more window. */
	| { t: "another"; info: SurfaceInfo; target: Target }
	| { t: "dialog-ended"; instance: string }
	| { t: "paused" | "ended" }
	| { t: "error"; why: Reason };

export function target(value: unknown): value is Target {
	if (!value || typeof value !== "object") return false;
	const m = value as Partial<Target>;
	return m.t === "app" ? key(m.app) : m.t === "surface" && key(m.id) && key(m.instance);
}

export function sameTarget(a: Target, b: unknown): boolean {
	if (!target(b)) return false;
	return a.t === "app" ? b.t === "app" && a.app === b.app : b.t === "surface" && a.id === b.id && a.instance === b.instance;
}
