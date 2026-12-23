// SPDX-License-Identifier: 0BSD
// Let the browser keep the active build until its last tab closes.
// The first navigation through the worker also gets isolation headers.

import { shellCache } from "./releases.ts";
import { CodedError } from "../../mem/src/codes.ts";
import type { Site } from "./site.ts";
import type { Menu } from "./menu.ts";

/** The bundled entry script lives in p/BUILD/. */
const ENTRY = /\/p\/([0-9a-f]{12})\/[^/]+$/;

/** Include registration in the deadline. A late install can serve the next visit. */
function installed(registration: Promise<ServiceWorkerRegistration>): Promise<boolean> {
	return new Promise((resolve) => {
		let worker: ServiceWorker | null = null, done = false;
		const finish = (ok: boolean) => {
			done = true;
			clearTimeout(late);
			worker?.removeEventListener("statechange", check);
			resolve(ok);
		};
		const check = () => {
			if (worker?.state === "activated") finish(true);
			else if (worker?.state === "redundant") finish(false);
		};
		const late = setTimeout(finish, 8000, false);
		void registration.then((reg) => {
			if (done) return;
			const w = reg.active ?? reg.waiting ?? reg.installing;
			if (!w || w.state === "redundant") return finish(false);
			if (w.state === "activated") return finish(true);
			worker = w;
			w.addEventListener("statechange", check);
		}, () => finish(false));
	});
}

/** True if startup should stop for a reload. `build` comes from site.json. */
export async function updatePage(build: string, script = import.meta.url): Promise<boolean> {
	const own = ENTRY.exec(new URL(script).pathname)?.[1];
	// Launcher documents can be several directories below the site.
	const worker = own ? new URL("../../sw.js", script).href : new URL("sw.js", location.href).href;
	// Sites in different directories share session storage in this tab.
	const mismatch = "bunix.build:" + worker, isolate = "bunix.isolate:" + worker;
	if (own && own !== build) {
		// A host in the middle of a deployment can answer with several build IDs.
		try {
			if (sessionStorage.getItem(mismatch) === null) {
				sessionStorage.setItem(mismatch, "1");
				location.reload();
				return true;
			}
		} catch {}
		throw new CodedError("protocol", `the page is build ${own}, and the site is ${build}`);
	}
	try { sessionStorage.removeItem(mismatch); } catch {}
	if (!("serviceWorker" in navigator) || !isSecureContext) return false;
	try {
		const sw = navigator.serviceWorker;
		const reg = sw.register(worker, { updateViaCache: "none" });
		void reg.catch(() => {});
		// A parent site's worker can control the first visit to this directory.
		if (crossOriginIsolated && sw.controller?.scriptURL === worker) {
			sessionStorage.removeItem(isolate);
			return false;
		}
		if (sessionStorage.getItem(isolate) === build) return false;
		if (!(await installed(reg))) return false;
		// No machine has started. A fresh navigation can use the active worker.
		sessionStorage.setItem(isolate, build);
		location.reload();
		return true;
	} catch {
		return false;
	}
}

// Chromium can offer installation before the site settings have arrived.
let early: Menu["install"] | undefined;
let installChanged = (offer: Menu["install"]) => { early = offer; };

if (typeof window !== "undefined") {
	window.addEventListener("beforeinstallprompt", (e) => {
		e.preventDefault();
		installChanged(e as NonNullable<Menu["install"]>);
	});
	window.addEventListener("appinstalled", () => installChanged(null));
}

export function watchInstall(menu: Pick<Menu, "setInstall">, done: () => unknown): void {
	installChanged = (offer) => {
		menu.setInstall(offer);
		if (offer === null) void done();
	};
	if (early !== undefined) {
		installChanged(early);
		early = undefined;
	}
}

/**
 * The page itself is in this browser, as its service worker keeps it (sw.ts,
 * NAME). A worker that is active proves nothing: its cache can be gone.
 */
export async function shellKept({ build, shell }: Site, page: URL): Promise<boolean> {
	const r = await navigator.serviceWorker?.getRegistration(), name = r && shellCache(r.scope) + build;
	if (!r?.active || !name || !(await caches.has(name))) return false;
	const c = await caches.open(name);
	// The last one is written when the worker takes over, with all files. But a single file can be gone later.
	const has = await Promise.all([...shell, "installed-at"].map((f) => c.match(new URL(f, page).href)));
	return has.every((h) => h);
}
