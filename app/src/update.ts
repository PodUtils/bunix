// SPDX-License-Identifier: 0BSD
// Register the worker and bound the first isolation reload.
// The first navigation through the worker also gets isolation headers.

import { CodedError } from "../../mem/src/codes.ts";
import type { EarlyKeys } from "./keys-early.ts";
import type { Menu } from "./menu.ts";

/** The build of a script of the page: it lives in p/BUILD/. */
export const entryBuild = (script = import.meta.url) => /\/p\/([0-9a-f]{12})\/[^/]+$/.exec(new URL(script).pathname)?.[1];

// Startup asks for site.json before it can register the worker.
const entry = entryBuild(import.meta.url);
if (entry) try {
	const sw = navigator.serviceWorker;
	sw?.addEventListener("message", ({ data, ports }) => {
		if (data === "shell-build") ports[0]?.postMessage(entry);
	});
	sw?.startMessages();
} catch {
	// Storage restrictions can block access to the registration.
}

/** Reloading would discard input collected by the first script on the page. */
const hasInput = () => !!(globalThis as { bunixKeys?: EarlyKeys }).bunixKeys?.list.length;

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
	const own = entryBuild(script);
	// Launcher documents can be several directories below the site.
	const worker = own ? new URL("../../sw.js", script).href : new URL("sw.js", location.href).href;
	// Sites in different directories share session storage in this tab.
	const mismatch = "bunix.build:" + worker, isolate = "bunix.isolate:" + worker;
	if (own && own !== build) {
		// A host in the middle of a deployment can answer with several build IDs.
		try {
			if (!hasInput() && sessionStorage.getItem(mismatch) === null) {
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
		// A host with isolation headers needs another load only to leave a parent worker.
		if (crossOriginIsolated && (!sw.controller || sw.controller.scriptURL === worker)) {
			sessionStorage.removeItem(isolate);
			return false;
		}
		if (sessionStorage.getItem(isolate) === build || hasInput()) return false;
		if (!(await installed(reg)) || hasInput()) return false;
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

/** An old page can have a newer worker at its next navigation. */
async function activeBuild(worker: ServiceWorker): Promise<string | null> {
	const { port1, port2 } = new MessageChannel();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await new Promise((resolve) => {
			port1.onmessage = ({ data }) => resolve(typeof data === "string" && /^[0-9a-f]{12}$/.test(data) ? data : null);
			timer = setTimeout(resolve, 1500, null);
			worker.postMessage("shell-build", [port2]);
		});
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
		port1.close();
		port2.close();
	}
}

async function complete(build: string, base: URL): Promise<boolean> {
	const name = `bunix-site:${encodeURIComponent(base.href)}:${build}`;
	if (!(await caches.has(name))) return false;
	const cache = await caches.open(name);
	const descriptor = await cache.match(new URL("site.json", base).href);
	const site = await descriptor?.json().catch(() => null);
	if (site?.build !== build || !Array.isArray(site.shell) || !site.shell.includes("./")) return false;
	const present = new Set((await cache.keys()).map((request) => request.url));
	return site.shell.every((path: unknown) =>
		typeof path === "string" && present.has(new URL(path, base).href));
}

/** Check the files this document uses and the ones an offline reload will use. */
export async function shellKept(build: string, page: URL): Promise<boolean> {
	const base = new URL("./", page), reg = await navigator.serviceWorker?.getRegistration(base.href);
	const active = reg?.active;
	if (!active || reg.scope !== base.href) return false;
	const waiting = reg.waiting;
	const [current, next] = await Promise.all([activeBuild(active), waiting ? activeBuild(waiting) : null]);
	if (!current || !(await complete(build, base))) return false;
	if (current !== build && !(await complete(current, base))) return false;
	// Closing the last tab can activate this worker without a takeover request.
	if (waiting && (!next || !(await complete(next, base)))) return false;
	return reg.active === active && reg.waiting === waiting;
}
