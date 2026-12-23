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
	"Click the lock to the left of the address.",
	"Click \"Enhanced security is active for this site\".",
	"Turn off \"Use enhanced security for this site\". This only affects this site.",
	"If you don't see that, open edge://settings/privacy/security. Under \"Enhance your security on the web\", add this site to the ones that never use it.",
	"Choose \"Try again\" below. You won't lose anything.",
];
const updateSteps = (b: Browser) => [
	`Open ${b.name === "Edge" ? "edge://settings/help" : b.name === "Brave" ? "brave://settings/help" : "chrome://settings/help"}. The browser updates itself there.`,
	"Restart the browser, then open this page again.",
];
const brave = (what: string) => ["Click the lion to the right of the address.", what, "Reload this page."];

export function judge(f: Facts): Problem[] {
	const out: Problem[] = [], { browser: b } = f;
	const stop = (id: string, text: string, steps: string[]) => out.push({ id, stops: true, text, steps });
	const warn = (id: string, text: string, steps: string[]) => out.push({ id, stops: false, text, steps });

	if (!f.secure) stop("secure", "This address starts with http. Browsers only allow what Linux needs on addresses that start with https.", [`Open https://${f.host}/ instead.`]);
	else if (!f.jspi) {
		if (b.name === "Edge" && b.version >= 137) stop("jspi", "Edge is using enhanced security for this site, and Linux can't start with it on.", EDGE_STEPS);
		else if (b.chromium && b.version < 137) stop("jspi", `This version of ${b.name} is too old to run Linux. You have version ${b.version}, and Linux needs version 137 or newer.`, updateSteps(b));
		else if (b.name === "Brave") stop("jspi", "Brave has turned off a browser feature that Linux needs on this site.", ["Open brave://settings/content/v8.", `Add ${f.host} to the sites that are allowed to use the V8 optimizer.`, "Reload this page."]);
		else stop("jspi", b.chromium ? "This browser has turned off a feature that Linux needs." : `${b.name === "browser" ? "This browser" : b.name} can't run Linux yet.`, ["Open this page in Chrome, Edge or Brave on a computer."]);
	} else if (!f.basics) stop("basics", "This browser doesn't have everything Linux needs.", ["Open this page in an up-to-date version of Chrome, Edge or Brave."]);
	if (out.length) return out;

	if (f.files) {
		if (b.name === "Brave") stop("files", "Brave isn't letting this site save files, so Linux has nowhere to keep yours.", brave("Under \"Block cookies\", select \"Block third-party cookies\"."));
		else stop("files", "This browser isn't letting this site save files, so Linux has nowhere to keep yours.", [
			`Open ${b.name === "Edge" ? "edge://settings/content/cookies" : "chrome://settings/content/siteData"}.`, `Allow ${f.host} to save data on this device.`, "If this is a private window, open the page in a normal one.",
		]);
	} else if (!f.hasDisk && f.free !== null && f.free < NEEDS) {
		stop("space", `Linux needs ${gb(NEEDS)} to start, and this browser can only give it ${gb(f.free)}.`, ["Free up space on the drive of this PC.", "If this is a private window, open the page in a normal one.", "Reload this page."]);
	} else if (f.free !== null && f.free < LOW) warn("low", `This browser only has ${gb(f.free)} left for Linux.`, ["Free up space on the drive of this PC before you install large programs."]);
	if (!f.isolated) warn("isolated", "The server of this site leaves out two settings (the isolation headers), so Linux can only use one processor.", []);

	if (f.speed < SPEED_INTERPRETER) {
		const text = "This browser is running this site very slowly right now.";
		if (b.name === "Edge") warn("speed", `${text} That's because of Edge's enhanced security.`, EDGE_STEPS);
		else warn("speed", `${text} Linux will be slow.`, [`Open ${b.name === "Brave" ? "brave" : "chrome"}://settings/content/v8.`, `Add ${f.host} to the sites that are allowed to use the V8 optimizer.`, "Reload this page."]);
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
