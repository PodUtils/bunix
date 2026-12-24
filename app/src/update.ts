// SPDX-License-Identifier: 0BSD
// Register the worker and bound the first isolation reload.
// The first navigation through the worker also gets isolation headers.

import { CodedError } from "../../mem/src/codes.ts";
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
		if (own) sw.addEventListener("message", ({ data, ports }) => {
			if (data === "shell-build") ports[0]?.postMessage(own);
		});
		const reg = sw.register(worker, { updateViaCache: "none" });
		void reg.catch(() => {});
		// This page has all that it needs, and the next visit comes through the worker: nobody waits for a second load. But the worker of
		// a parent site can control the first visit to this directory, and then this page needs its own one.
		if (crossOriginIsolated && (!sw.controller || sw.controller.scriptURL === worker)) {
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

/** Check each file in the installed shell before reporting offline readiness. */
export async function shellKept(build: string, page: URL): Promise<boolean> {
	const base = new URL("./", page), name = `bunix-site:${encodeURIComponent(base.href)}:${build}`;
	const reg = await navigator.serviceWorker?.getRegistration(base.href);
	if (!reg?.active || reg.scope !== base.href || !(await caches.has(name))) return false;
	const cache = await caches.open(name);
	const descriptor = await cache.match(new URL("site.json", base).href);
	const site = await descriptor?.json().catch(() => null);
	if (site?.build !== build || !Array.isArray(site.shell) || !site.shell.includes("./")) return false;
	const present = new Set((await cache.keys()).map((request) => request.url));
	return present.has(new URL("installed-at", base).href) && site.shell.every((path: unknown) =>
		typeof path === "string" && present.has(new URL(path, base).href));
}
