// SPDX-License-Identifier: 0BSD
// The page of a browser window with a program (the address w/MACHINE/APP/), and
// the page that installs such a window as an app. The service worker gives the
// same small document for both.

import { lockName } from "../machines.ts";
import { LauncherCatalog } from "./catalog.ts";
import { InstallPage, openInstaller } from "./install.ts";
import { changesChannel } from "./owner.ts";
import { ProgramPage } from "./page.ts";
import { VERSION } from "./protocol.ts";
import { windowRoute } from "./routes.ts";

/** Linux can start from nothing on a slow PC in this time. */
const START_MS = 120_000;

/**
 * No page has the machine. This window makes one inside of itself, with no
 * place on the screen: the usual page, which opens the machine as in a tab.
 * Windows that look for the machine at the same time make only one.
 */
export async function begin(base: URL, machine: string, signal: AbortSignal): Promise<void> {
	const signals = new BroadcastChannel(changesChannel(machine));
	const ready = new Promise<void>((done, no) => {
		signals.onmessage = ({ data }) => data?.version === VERSION && data.t === "ready" && done();
		signal.addEventListener("abort", () => no(signal.reason as Error), { once: true });
		setTimeout(() => no(new Error("the machine did not start")), START_MS);
	});
	ready.catch(() => {});
	try {
		await navigator.locks.request(`bunix-window-begin ${machine}`, { ifAvailable: true }, async (lock) => {
			if (lock && !(await navigator.locks.query()).held?.some((l) => l.name === lockName(machine))) {
				document.getElementById("machine")?.remove();
				const page = document.createElement("iframe");
				page.id = "machine";
				page.title = "bunix";
				page.hidden = true;
				page.src = new URL(`?m=${machine}`, base).href;
				document.body.append(page);
			}
			await ready;
		});
	} finally {
		signals.close();
	}
}

export async function openWindowPage(root: HTMLElement, base: URL): Promise<InstallPage | ProgramPage | null> {
	const route = windowRoute(base, location.href);
	if (!route || route.file !== "page") return null;
	if (route.install) {
		const page = new InstallPage(root);
		await page.load(route, base);
		return page;
	}
	const known = await new LauncherCatalog().get(route.machine, route.app).catch(() => null), page: ProgramPage = new ProgramPage(root, {
		base, begin: (machine, signal) => begin(base, machine, signal),
		...(known ? { install: () => void openInstaller(route.machine, base, { id: route.app, name: known.name }, () => Promise.resolve(known.icon)) } : {}),
	});
	await page.start();
	return page;
}
