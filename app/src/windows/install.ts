// SPDX-License-Identifier: 0BSD
import type { Icon } from "./data.ts";
import { LauncherCatalog, launcher, type CatalogReader } from "./catalog.ts";
import { windowURL, type WindowRoute } from "./routes.ts";
import { words } from "./words.ts";

export type InstallResult = "opened" | "blocked" | "closed" | "failed";
type Writer = Pick<LauncherCatalog, "remember">;

function stillBlank(child: Window): boolean {
	try { return !child.closed && child.location.href === "about:blank"; } catch { return false; }
}

/** Call inside the user's click. The catalog commit precedes the first manifest fetch. */
export async function openInstaller(machine: string, base: URL, app: { id: string; name: string }, icon: () => Promise<Icon | null>,
	store: Writer = new LauncherCatalog(), win: Window = window): Promise<InstallResult> {
	const record = launcher(machine, app.id, app.name, null), address = windowURL(base, machine, app.id);
	address.hash = "install";
	const child = win.open("about:blank", "_blank");
	if (!child) return "blocked";
	try {
		child.opener = null;
		child.document.title = words.caption(record.name);
		child.document.body.textContent = words.preparing;
		await store.remember(machine, app.id, record.name, await icon().catch(() => null));
		if (!stillBlank(child)) return "closed";
		child.location.replace(address.href);
		return "opened";
	} catch {
		if (stillBlank(child)) child.document.body.textContent = words.shortcutFailed;
		return "failed";
	}
}

interface InstallPrompt extends Event {
	prompt(): Promise<unknown>;
	userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** This launcher route only installs a shortcut. It never opens a machine. */
export class InstallPage {
	readonly #off = new AbortController();
	readonly #box: HTMLElement;
	readonly #name: HTMLElement;
	readonly #icon: HTMLImageElement;
	readonly #button: HTMLButtonElement;
	readonly #status: HTMLElement;
	#prompt: InstallPrompt | null = null;
	#known = false;
	#installed = false;
	#asking = false;

	constructor(root: HTMLElement) {
		const doc = root.ownerDocument, win = doc.defaultView!, signal = this.#off.signal;
		const box = this.#box = doc.createElement("main");
		this.#icon = doc.createElement("img");
		this.#icon.alt = "";
		this.#icon.width = this.#icon.height = 96;
		this.#name = doc.createElement("h1");
		this.#button = doc.createElement("button");
		this.#button.type = "button";
		this.#button.textContent = words.install;
		this.#button.hidden = true;
		this.#icon.hidden = true;
		this.#status = doc.createElement("p");
		this.#status.setAttribute("role", "status");
		this.#status.textContent = words.preparing;
		box.append(this.#icon, this.#name, this.#button, this.#status);
		root.append(box);
		win.addEventListener("beforeinstallprompt", (e) => {
			e.preventDefault();
			this.#prompt = e as InstallPrompt;
			this.#show();
		}, { signal });
		win.addEventListener("appinstalled", () => {
			this.#installed = true;
			this.#prompt = null;
			this.#show();
		}, { signal });
		this.#button.onclick = () => void this.#ask();
	}

	async load(route: WindowRoute, base: URL, store: CatalogReader = new LauncherCatalog()): Promise<void> {
		if (!route.install || route.file !== "page") throw new TypeError("invalid install route");
		const record = await store.get(route.machine, route.app).catch(() => null);
		if (this.#off.signal.aborted) return;
		if (!record) {
			this.#status.textContent = words.shortcutMissing;
			return;
		}
		this.#known = true;
		const name = words.caption(record.name);
		this.#box.ownerDocument.title = this.#name.textContent = name;
		this.#icon.src = new URL("icon-192.png", windowURL(base, route.machine, route.app)).href;
		this.#icon.hidden = false;
		this.#show();
	}

	#show(): void {
		if (!this.#known || this.#off.signal.aborted) return;
		this.#button.hidden = !this.#prompt || this.#installed || this.#asking;
		this.#status.textContent = this.#installed ? words.installed : this.#prompt || this.#asking ? "" : words.installMenu;
	}

	async #ask(): Promise<void> {
		const prompt = this.#prompt;
		if (!prompt || this.#asking || !this.#known) return;
		this.#prompt = null;
		this.#asking = true;
		this.#show();
		try {
			await prompt.prompt();
			await prompt.userChoice;
		} catch {
			// The browser can withdraw the offer. Keep its menu available.
		} finally {
			this.#asking = false;
			this.#show();
		}
	}

	close(): void {
		this.#off.abort();
		this.#prompt = null;
		this.#box.remove();
	}
}
