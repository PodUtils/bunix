// SPDX-License-Identifier: 0BSD
// The checks before the start. `judge` is a pure function: it takes the facts
// and gives the problems, each with a plain sentence and the setting that
// repairs it. A problem that stops the start comes first.

import type { Browser } from "./browser.ts";
import { SPEED_INTERPRETER, type Probe } from "./probe.ts";

export interface Facts extends Probe {
	browser: Browser;
	secure: boolean;
	isolated: boolean;
	/** Web Locks and dedicated workers are there. */
	basics: boolean;
	/** Bytes that this site can still store, or null if the browser does not say. */
	free: number | null;
	/** A machine is on the disk already. */
	hasDisk: boolean;
	host: string;
}

export interface Problem {
	id: string;
	stops: boolean;
	text: string;
	/** What to do, one step for each entry. */
	steps: string[];
}

const GiB = 2 ** 30, MB = 1e6;
/** The system, its first changes, and a stopped machine. */
export const NEEDS = 700 * MB;
const LOW = 3 * GiB;

const gb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / MB)} MB`);

const EDGE_STEPS = [
	"Click the lock at the left of the address.",
	"Click \"Enhanced security is active for this site\".",
	"Turn off \"Use enhanced security for this site\". This changes only this site.",
	"If the lock does not show this: open edge://settings/privacy/security, and add this site under \"Enhance your security on the web\" to the sites that never use it.",
	"Click \"Try again\" below. Nothing is lost.",
];
const updateSteps = (b: Browser) => [
	`Open ${b.name === "Edge" ? "edge://settings/help" : b.name === "Brave" ? "brave://settings/help" : "chrome://settings/help"}. The browser then gets its update.`,
	"Start the browser again, and open this page.",
];
const brave = (what: string) => ["Click the lion at the right of the address.", what, "Load this page again."];

export function judge(f: Facts): Problem[] {
	const out: Problem[] = [], { browser: b } = f;
	const stop = (id: string, text: string, steps: string[]) => out.push({ id, stops: true, text, steps });
	const warn = (id: string, text: string, steps: string[]) => out.push({ id, stops: false, text, steps });

	if (!f.secure) stop("secure", "This address starts with http, and the browser gives Linux what it needs only on https.", [`Open https://${f.host}/ instead.`]);
	else if (!f.jspi) {
		if (b.name === "Edge" && b.version >= 137) stop("jspi", "Edge has its enhanced security on for this site. Linux cannot start with it.", EDGE_STEPS);
		else if (b.chromium && b.version < 137) stop("jspi", `This ${b.name} is too old for Linux: it has the version ${b.version}, and Linux needs 137.`, updateSteps(b));
		else if (b.name === "Brave") stop("jspi", "Brave has turned off a part of WebAssembly for this site. Linux needs it.", ["Open brave://settings/content/v8.", `Add ${f.host} to the sites that can use the V8 optimizer.`, "Load this page again."]);
		else stop("jspi", b.chromium ? "This browser has turned off a part of WebAssembly that Linux needs." : `${b.name === "browser" ? "This browser" : b.name} cannot run this Linux yet.`, ["Open this page in Chrome, Edge or Brave on a computer."]);
	} else if (!f.basics) stop("basics", "This browser does not have what Linux needs.", ["Open this page in a new version of Chrome, Edge or Brave."]);
	if (out.length) return out;

	if (f.files) {
		if (b.name === "Brave") stop("files", "Brave does not let this site keep files, so Linux has no disk.", brave("Under \"Block cookies\", select \"Block third-party cookies\"."));
		else stop("files", "The browser does not let this site keep files, so Linux has no disk.", [
			`Open ${b.name === "Edge" ? "edge://settings/content/cookies" : "chrome://settings/content/siteData"}.`, `Allow ${f.host} to save data on this device.`, "If this is a private window, open the page in a normal window.",
		]);
	} else if (!f.hasDisk && f.free !== null && f.free < NEEDS) {
		stop("space", `The browser can give Linux only ${gb(f.free)}. It needs ${gb(NEEDS)} to start.`, ["Make space on the drive of this PC.", "If this is a private window, open the page in a normal window.", "Load this page again."]);
	} else if (f.free !== null && f.free < LOW) warn("low", `The browser has only ${gb(f.free)} left for Linux.`, ["Make space on the drive of this PC before you install large programs."]);
	if (!f.isolated) warn("isolated", "The server of this page does not send the two headers for isolation. Linux can use one processor only.", []);

	if (f.speed < SPEED_INTERPRETER) {
		const text = "The browser runs the programs of this site very slowly now.";
		if (b.name === "Edge") warn("speed", `${text} The enhanced security of Edge does this.`, EDGE_STEPS);
		else warn("speed", `${text} Linux will be slow.`, [`Open ${b.name === "Brave" ? "brave" : "chrome"}://settings/content/v8.`, `Add ${f.host} to the sites that can use the V8 optimizer.`, "Load this page again."]);
	}
	return out;
}

/** Ask the probe worker. A browser that cannot start it has no speed and no files. */
export function probe(url: URL, waitMs = 8000): Promise<Probe> {
	return new Promise((resolve) => {
		const none: Probe = { files: "NoWorker", speed: 0, jspi: typeof WebAssembly === "object" && "Suspending" in WebAssembly };
		let w: Worker | null = null;
		const done = (p: Probe) => {
			clearTimeout(late);
			w?.terminate();
			resolve(p);
		};
		const late = setTimeout(() => done(none), waitMs);
		try {
			w = new Worker(url, { type: "module", name: "probe" });
			w.onmessage = (e: MessageEvent<Probe>) => done(e.data);
			w.onerror = () => done(none);
			w.postMessage(0);
		} catch {
			done(none);
		}
	});
}

export async function freeSpace(): Promise<number | null> {
	const e = await navigator.storage?.estimate?.().catch(() => null);
	return e?.quota === undefined ? null : Math.max(0, e.quota - (e.usage ?? 0));
}
