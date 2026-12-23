// SPDX-License-Identifier: 0BSD
// The service worker of the page: it keeps the small files, so that the page
// opens without a network, and it can add the two headers for isolation
// where the host cannot send them.

import { CodedError } from "../../mem/src/codes.ts";
import { LOCKS } from "./machines.ts";
import type { Site } from "./site.ts";
import type { Menu } from "./menu.ts";

const KEY = "bunix.isolate", OTHER = "bunix.build";
/** The build of this script: it is in p/BUILD/. */
const OWN = /\/p\/([0-9a-f]+)\//.exec(import.meta.url)?.[1];

/** True: the installed worker can answer. False: a file of the site is missing, and it never will. */
async function installed(reg: ServiceWorkerRegistration, ms = 15_000): Promise<boolean> {
	const w = reg.installing;
	let late: ReturnType<typeof setTimeout>;
	return Promise.race([
		navigator.serviceWorker.ready.then(() => true),
		new Promise<boolean>((r) => w?.addEventListener("statechange", () => { if (w.state === "redundant") r(false); })),
		new Promise<boolean>((r) => { late = setTimeout(r, ms, false); }),
	]).finally(() => clearTimeout(late));
}

/** Install the service worker. True: the page loads again, so do nothing more. `build`: that of site.json. */
export async function updatePage(build: string): Promise<boolean> {
	// A deployment, or a new worker, came between this script and site.json. A page never works with the files of another build.
	if (OWN && OWN !== build) {
		if (sessionStorage.getItem(OTHER) === build) throw new CodedError("protocol", `the page is build ${OWN}, and the site is ${build}`);
		sessionStorage.setItem(OTHER, build);
		await navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
		location.reload();
		return true;
	}
	if (!("serviceWorker" in navigator) || !isSecureContext) return false;
	try {
		const reg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
		if (crossOriginIsolated) {
			sessionStorage.removeItem(KEY);
			// A new version is ready, and no machine runs yet in this tab.
			if (reg.waiting && navigator.serviceWorker.controller) return await change(reg.waiting);
			return false;
		}
		// Load again one time only: the answer then comes from the service worker, with the headers.
		if (sessionStorage.getItem(KEY) === build) return false;
		sessionStorage.setItem(KEY, build);
		if (!(await installed(reg))) return false;
		if (!navigator.serviceWorker.controller) await new Promise<void>((r) => {
			navigator.serviceWorker.addEventListener("controllerchange", () => r(), { once: true });
			setTimeout(r, 3000);
		});
		location.reload();
		return true;
	} catch {
		return false;
	}
}

/** Let the waiting version take over, if no other tab has the machine. */
async function change(w: ServiceWorker): Promise<boolean> {
	const free = await navigator.locks.query().then((q) => !q.held?.some((l) => l.name?.startsWith(LOCKS)));
	if (!free) return false;
	const changed = new Promise<boolean>((r) => {
		navigator.serviceWorker.addEventListener("controllerchange", () => r(true), { once: true });
		setTimeout(() => r(false), 5000);
	});
	w.postMessage("take-over");
	if (await changed) location.reload();
	return changed;
}

export function watchInstall(menu: Menu, done: () => unknown): void {
	addEventListener("beforeinstallprompt", (e) => {
		e.preventDefault();
		menu.setInstall(e as never);
	});
	addEventListener("appinstalled", () => {
		menu.setInstall(null);
		void done();
	});
}

/**
 * The page itself is in this browser, as its service worker keeps it (sw.ts,
 * NAME). A worker that is active proves nothing: its cache can be gone.
 */
export async function shellKept({ build, shell }: Site, page: URL): Promise<boolean> {
	const name = `bunix-shell-${build}`;
	if (!(await navigator.serviceWorker?.getRegistration())?.active || !(await caches.has(name))) return false;
	const c = await caches.open(name);
	// The last one is written when all files are there. But a single file can be gone later.
	const has = await Promise.all([...shell, "installed-at"].map((f) => c.match(new URL(f, page).href)));
	return has.every((r) => r);
}
