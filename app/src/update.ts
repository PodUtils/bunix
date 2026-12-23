// SPDX-License-Identifier: 0BSD
// The service worker keeps the page offline. On hosts without isolation
// headers, its first navigation adds them.

import { CodedError } from "../../mem/src/codes.ts";
import { LOCKS } from "./machines.ts";
import type { Menu } from "./menu.ts";

const KEY = "bunix.isolate", OTHER = "bunix.build";
/** The build of this script: it is in p/BUILD/. */
const OWN = /\/p\/([0-9a-f]+)\//.exec(import.meta.url)?.[1];

/** A navigation can use an active worker even if this document has no controller. */
function installed(reg: ServiceWorkerRegistration, ms = 15_000): Promise<boolean> {
	const w = reg.active ?? reg.waiting ?? reg.installing;
	if (!w) return Promise.resolve(false);
	return new Promise((resolve) => {
		const finish = (ok: boolean) => {
			clearTimeout(late);
			w.removeEventListener("statechange", check);
			resolve(ok);
		};
		const check = () => {
			if (w.state === "activated") finish(true);
			else if (w.state === "redundant") finish(false);
		};
		const late = setTimeout(finish, ms, false);
		if (w.state === "activated") {
			clearTimeout(late);
			resolve(true);
			return;
		}
		w.addEventListener("statechange", check);
		check();
	});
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
		if (sessionStorage.getItem(KEY) === build || !(await installed(reg))) return false;
		// Count the reload only once it can use the worker. A failed install can be retried.
		sessionStorage.setItem(KEY, build);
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
