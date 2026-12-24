// SPDX-License-Identifier: 0BSD
// What the module of the desktop gives to the page, so that a program can have
// a browser window of its own (desktop/src/surfaces.ts).

import type { Icon, SurfaceInfo } from "./data.ts";

/** A surface on its way to a browser window. */
export interface ShownSurface {
	/** The port for the module of the viewer (WindowDesktop.module). Each call gives a new one, for another viewer, and the last one ends. */
	port(): MessagePort;
	/** No browser window shows it any more: the program is on the desktop. */
	close(): void;
}

/** A window of a program. Its dialogs and menus belong to it. */
export interface Surface {
	/** Of this window only, also after a save of the machine. A window that comes later has another one. */
	readonly instance: string;
	info(): SurfaceInfo;
	/** "another": the program opened one more window. "full": there is no room for its picture. */
	watch(change: (event: "metadata" | "ended" | "another" | "full", other?: Surface) => void): () => void;
	/** null: so many programs have a window of their own already. */
	show(): ShownSurface | null;
	/** As its button does. The program can ask the user something first, or refuse. */
	requestClose(): void;
}

export interface AppInfo {
	/** The name of the desktop entry. */
	id: string;
	name: string;
	/** The kinds of files that it opens. */
	types: readonly string[];
	icon(): Promise<Icon | null>;
}

export interface WindowDesktop {
	/** The file beside the module of the desktop that shows a surface in a viewer. */
	readonly module: string;
	/** Resolves when the lists are complete. False: this Linux cannot give a program a window of its own. */
	ready(): Promise<boolean>;
	list(): readonly Surface[];
	watch(change: () => void): () => void;
	apps(): Promise<readonly AppInfo[]>;
	/** Start a known program. Its first window, or null. */
	openApp(app: string): Promise<Surface | null>;
	/** The user chose "Open in its own window" in the menu of the desktop. */
	onWish: ((s: Surface) => void) | null;
}
