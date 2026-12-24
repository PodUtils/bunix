// SPDX-License-Identifier: 0BSD
// "Open a program in its own window" in the menu "More": the windows that are
// open now, and the programs that can start, each also for the Start menu.

import type { App } from "../main.ts";
import { surfaceInfo, type Icon } from "./data.ts";
import type { AppInfo, WindowDesktop } from "./desktop.ts";
import { openInstaller } from "./install.ts";
import { openSurface } from "./product.ts";
import { words } from "./words.ts";

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] => {
	const e = document.createElement(tag);
	if (text) e.textContent = text;
	return e;
};

function picture(i: Icon | null): HTMLCanvasElement {
	const c = make("canvas");
	c.width = i?.width ?? 1;
	c.height = i?.height ?? 1;
	Object.assign(c.style, { width: "32px", height: "32px", objectFit: "contain", flex: "none" });
	if (i) c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(i.rgba), i.width, i.height), 0, 0);
	return c;
}

export async function chooseProgram(app: App): Promise<void> {
	const owner = app.windows;
	if (!owner) return;
	const dialog = make("dialog"), status = make("p", words.loading), list = make("div"), done = make("button", words.done);
	dialog.id = "d-windows";
	dialog.setAttribute("aria-label", words.choose);
	status.setAttribute("role", "status");
	Object.assign(list.style, { maxHeight: "55vh", overflowY: "auto" });
	done.onclick = () => dialog.close();
	dialog.append(make("h2", words.choose), make("p", words.chooseText), list, status, done);
	document.body.append(dialog);
	dialog.addEventListener("close", () => dialog.remove(), { once: true });
	dialog.showModal();
	const row = (icon: Icon | null, name: string, open: () => boolean, install?: () => void) => {
		const li = make("div"), b = make("button", name);
		Object.assign(li.style, { display: "flex", alignItems: "center", gap: ".6rem", margin: ".35rem 0" });
		Object.assign(b.style, { flex: "1", textAlign: "left" });
		b.onclick = () => { if (open()) dialog.close(); };
		const p = picture(icon);
		li.append(p, b);
		if (install) {
			const i = make("button", words.install);
			i.setAttribute("aria-label", `${words.install}: ${name}`);
			i.onclick = install;
			li.append(i);
		}
		return { li, icon: (now: Icon | null) => p.replaceWith(picture(now)) };
	};
	const desktop: WindowDesktop | null = await owner.host.o.desktop().catch((e: Error) => (app.note(`windows: ${e.message}`), null));
	if (!dialog.isConnected) return;
	if (!desktop) return void (status.textContent = words.errors.desktop);
	const apps = await desktop.apps();
	if (!dialog.isConnected) return;
	const surfaces = desktop.list().filter((s) => !owner.host.shows(s));
	if (surfaces.length) list.append(make("h3", words.running), ...surfaces.map((s) => {
		const info = surfaceInfo(s.info());
		return row(info?.icon ?? null, info?.title || info?.app || words.app, () => openSurface(owner, s)).li;
	}));
	const icons = new Map<string, Promise<Icon | null>>(), icon = (a: AppInfo) => icons.get(a.id) ?? icons.set(a.id, a.icon()).get(a.id)!;
	if (apps.length) list.append(make("h3", words.programs));
	for (const a of apps) {
		const r = row(null, a.name, () => {
			const got = owner.start(a.id);
			if ("window" in got) return true;
			status.textContent = words[got.error];
			return false;
		}, () => {
			// The window for the installation opens now, in this click. Its icon can come a moment later.
			let known: Icon | null = null;
			void icon(a).then((i) => (known = i));
			void openInstaller(owner.host.o.machine, app.page, a, () => icon(a).then((i) => i ?? known)).then((r) => {
				if (r === "blocked") status.textContent = words.blocked;
				else if (r === "failed") status.textContent = words.shortcutFailed;
			});
		});
		list.append(r.li);
		void icon(a).then(r.icon);
	}
	status.textContent = apps.length || surfaces.length ? "" : words.none;
}
