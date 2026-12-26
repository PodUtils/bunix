// SPDX-License-Identifier: 0BSD
import { offersDesktop, offersFirefox, type Offer } from "../../design/site/offer.ts";
import type { Release } from "./release.ts";
import { scene } from "./scene.ts";
import { checkIds, words } from "./words.ts";

export function faultGuide(id: string): string {
	const known = Object.hasOwn(words.codes, id) || checkIds.some(check => check === id);
	return `faults/${known ? id : "unknown"}`;
}

const topics: Record<string, string> = {
	disk: "faults/disk-failed",
	space: "faults/disk-full",
	silent: "faults/content-offline",
	relay: "internet",
	"relay-down": "internet",
	open: "saving",
	save: "saving",
	keep: "saving",
	cold: "saving",
	again: "saving",
	back: "saving",
	off: "saving",
	restart: "saving",
	leave: "computers",
	home: "computers",
	programs: "programs",
	"programs-wait": "programs",
	desktop: "faults/desktop-start",
	erase: "remove",
	install: "questions",
	notify: "speed",
	memory: "speed",
	recipe: "setup-file",
	base: "saving",
	copy: "saving",
	allow: "windows-files",
	folders: "windows-files",
	storage: "windows-files",
	"not-saved": "windows-files",
	limit: "speed",
};

export function noticeGuide(id: string): string {
	if (id.startsWith("folder-")) return "windows-files";
	return Object.hasOwn(topics, id) ? topics[id]! : "faults/unknown";
}
export const guideUrl = (topic: string): string => `help/${topic}/`;

type Topic = readonly [title: string, text: string, guide: string];

export function welcomeGuide(systems: Offer[]): Topic {
	if (systems.some(offersFirefox)) return words.panel.welcome;
	return systems.some(offersDesktop) ? words.panel.noBrowser : words.panel.textSetup;
}

// Setup reports the choices before installation and the installed programs after it.
function guideForPrograms(features: readonly string[]): string {
	if (!features.includes("desktop")) return "text-only";
	return features.includes("browser") ? "first-steps" : "programs";
}

function currentTopic(release: Release | null): Topic {
	const w = words.panel, body = document.body, view = body.dataset.view;
	const setup = document.getElementById("setup")!;
	if (view === "problem") {
		const id = document.querySelector<HTMLElement>("#problem-list [data-problem]")?.dataset.problem ?? "unknown";
		return [w.problem, w.problemText, faultGuide(id)];
	}
	const ownChoice = view === "setup" && setup.querySelector("#own-file");
	const trouble = view === "setup" && setup.querySelector<HTMLElement>(".trouble:not([hidden])");
	if (trouble) {
		const text = trouble.querySelector("p")?.textContent || trouble.textContent || w.problemText;
		if (ownChoice) return [w.problem, text, "own-linux"];
		if (trouble.id === "setup-no") {
			if (trouble.querySelector('a[href="?home"]')) return [w.problem, text, "computers"];
			if (setup.dataset.page === "summary") return [w.problem, text, "speed"];
			if (setup.dataset.page === "welcome") return [w.problem, text, "questions"];
		}
		const code = body.dataset.sceneTrouble;
		return [w.problem, text, code ? faultGuide(code) : history.state?.file ? "setup-file" : "programs"];
	}
	if (view === "steps" && !document.getElementById("step-silent")!.hidden) {
		return [w.notice, words.silent, noticeGuide("silent")];
	}
	const notice = document.getElementById("notice")!;
	if (!notice.hidden && notice.dataset.topic) {
		return [w.notice, document.getElementById("notice-text")!.textContent || w.problemText, notice.dataset.topic];
	}
	if (view === "setup" && setup.querySelector('[data-step="helper"]')) return w.ownProgress;
	if (!navigator.onLine) return w.offline;
	if (ownChoice) return w.ownChoice;
	if (view === "machine") {
		const net = document.getElementById("s-net")!.dataset.state;
		if (net === "off") return w.offline;
		if (net === "down") return w.relay;
		const desktopGuide = scene.now.done.includes("browser") ? "first-steps" : "programs";
		if (!document.getElementById("desktop")!.hidden) return [w.desktop[0], w.desktop[1], desktopGuide];
		const button = document.getElementById("m-desktop")!;
		if (!button.hidden && button.textContent) {
			return [w.ready[0], w.fromTerminal(button.textContent), desktopGuide];
		}
		return w.terminal;
	}
	if (view === "setup") {
		const page = setup.dataset.page;
		if (page === "welcome" && release) return welcomeGuide(Object.values(release.systems));
		if (page === "summary" && history.state?.file) return w.file;
		if (page === "ready") {
			if (!setup.querySelector(".ready-picture")) return w.programsDone;
			if (!scene.now.done.includes("desktop")) return w.readyText;
			return [w.ready[0], w.ready[1], guideForPrograms(scene.now.done)];
		}
		if (page === "features" && scene.now.life === "awake") return w.programs;
		if (page === "progress" && setup.querySelector("#setup-back")) return w.changingPrograms;
		if (page === "summary" || page === "progress") {
			const [title, text] = w[page];
			return [title, text, guideForPrograms(scene.now.features)];
		}
		switch (page) {
		case "system": case "use": case "features": case "pc": return w[page];
		default: return w.welcome;
		}
	}
	if (view === "home" || view === "off" || view === "other") return w[view];
	return w.steps;
}

export function attachPageHelp(release: () => Release | null): void {
	// A later visit can finish a guide download that failed during setup.
	try { navigator.serviceWorker?.controller?.postMessage("save-guides"); }
	catch { /* The browser can deny worker access. The links still work. */ }
	const panel = document.getElementById("page-help")!, title = document.getElementById("page-help-title")!;
	const text = document.getElementById("page-help-text")!, keys = document.getElementById("page-help-keys")!;
	const guide = panel.querySelector<HTMLAnchorElement>("[data-guide]")!, links = panel.querySelectorAll("a");
	const top = document.getElementById("help-top")!, bar = document.getElementById("help-machine")!;
	const close = panel.querySelector("button")!, w = words.panel;
	const guideNames: Partial<Record<string, string>> = w.guideNames;
	links[1]!.textContent = w.keys;
	links[2]!.textContent = w.all;
	close.textContent = w.close;
	let trigger: HTMLElement | null = null;

	function hide(focus: boolean): void {
		observer.disconnect();
		window.removeEventListener("online", update);
		window.removeEventListener("offline", update);
		panel.hidden = true;
		trigger?.setAttribute("aria-expanded", "false");
		if (focus) trigger?.focus({ preventScroll: true });
		trigger = null;
	}

	function update(): void {
		const machine = document.body.dataset.view === "machine";
		if (trigger !== (machine ? bar : top)) return hide(false);
		const [heading, line, route] = currentTopic(release());
		if (title.textContent !== heading) title.textContent = heading;
		if (text.textContent !== line) text.textContent = line;
		guide.href = guideUrl(route);
		guide.textContent = guideNames[route] ?? w.read;
		keys.textContent = machine ? w.guestKeys : w.pageKeys;
	}

	const observer = new MutationObserver(update);
	function toggle(from: HTMLElement): void {
		if (trigger) return hide(true);
		trigger = from;
		from.closest("header,footer")!.after(panel);
		update();
		from.setAttribute("aria-expanded", "true");
		panel.hidden = false;
		title.focus({ preventScroll: false });
		observer.observe(document.body, { attributes: true, attributeFilter: ["data-view", "data-scene-trouble"] });
		observer.observe(document.getElementById("setup")!, { attributes: true, subtree: true, attributeFilter: ["data-page", "hidden"] });
		observer.observe(document.getElementById("s-net")!, { attributes: true, attributeFilter: ["data-state"] });
		for (const id of ["desktop", "m-desktop", "notice", "step-silent"]) observer.observe(document.getElementById(id)!, { attributes: true, attributeFilter: ["hidden", "data-topic"] });
		window.addEventListener("online", update);
		window.addEventListener("offline", update);
	}
	for (const from of [top, bar]) {
		from.setAttribute("aria-controls", panel.id);
		from.setAttribute("aria-expanded", "false");
		from.setAttribute("aria-keyshortcuts", "Alt+Shift+F1");
		from.onclick = e => {
			if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
			e.preventDefault();
			toggle(from);
		};
	}
	close.onclick = () => hide(true);
	window.addEventListener("keydown", e => {
		const shortcut = e.key === "F1" && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
		if (!(shortcut || (trigger && e.key === "Escape")) || document.querySelector("dialog[open]")) return;
		e.preventDefault();
		e.stopPropagation();
		if (!e.repeat) toggle(document.body.dataset.view === "machine" ? bar : top);
	}, true);
}
