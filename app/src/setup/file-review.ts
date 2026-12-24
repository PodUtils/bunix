// SPDX-License-Identifier: 0BSD
// A file is only a proposal until the user has seen the resolved choices
// and pressed Install. Put shell lines ahead of any long package list.

import type { Release } from "../release.ts";
import { machineName } from "./catalog.ts";
import { h } from "./dom.ts";
import { plain, type View } from "./frame.ts";
import { KEYBOARDS, linuxLocale } from "./locale.ts";
import { hostName, memorySizes } from "./recipe.ts";
import type { FileRecipe } from "./setup-file.ts";
import { featureWords, text } from "./words.ts";

export const fileWords = {
	use: "Use a setup file",
	help: "Choose a .bunix.json file or drop it on this page. You can review it before installing.",
	title: "Review this setup file",
	install: "Install from this file",
	packages: "Additional packages",
	commands: "Shell commands",
	repeat: "These commands run in order as your Linux user. If setup is interrupted, the unfinished command can run twice. Only install if you trust what every line does.",
	sizes: "Packages and commands from a file can use additional disk space and download data. Their size and running time depend on what they do.",
	one: "Choose one .bunix.json file.",
	large: "This setup file exceeds 1 MiB.",
};

export function reviewFile(r: Release, x: FileRecipe, memoryGiB: number | null, install: () => void, back: () => void): View {
	const p = r.systems[x.system]!, s = x.settings, desktop = x.features.includes("desktop"), sets = Object.hasOwn(p.agent.limits, "settings");
	const full = machineName(r, x), row = (label: string, value: string) => h("div", {}, h("dt", {}, label), h("dd", { style: "overflow-wrap:anywhere" }, value));
	const locale = p.english || s.language.startsWith("en") ? "C.UTF-8" : linuxLocale(s.language);
	const keys = `${KEYBOARDS[s.keyboard] ?? s.keyboard} (${s.keyboard})`;
	// Keep the whole list visible and selectable, with one text node even for large files.
	const lines = x.commands.map((v, i) => `${i + 1}. ${v || "(empty line)"}`).join("\n");
	return {
		title: fileWords.title,
		lead: "Setup will create a Linux computer with these choices.",
		body: [
			h("h2", {}, fileWords.commands),
			...(x.commands.length ? [
				h("p", {}, fileWords.repeat),
				h("pre", { dir: "ltr", style: "white-space:pre-wrap;overflow-wrap:anywhere;max-height:none;overflow:visible" }, h("code", {}, lines)),
			] : [h("p", {}, "None")]),
			h("h2", {}, "Linux and settings"),
			h("dl", { className: "summary" },
				row(text.summary.system, `${p.title} (${x.system})`), row(text.summary.name, s.title.trim() || full),
				row(text.summary.use, desktop ? text.use.desktop.title : text.use.terminal.title),
				row(text.summary.features, x.features.map((id) => `${featureWords(id).title} (${id})`).join(", ") || text.summary.nothing),
				row(text.pc.memory, `${s.memoryMiB ?? memorySizes(p, x.features, memoryGiB).usual} MiB`),
				row(text.pc.disk, `${s.diskGiB ?? p.diskGiB} GiB`),
				sets && row("Linux host name", hostName(s.title)),
				row(text.pc.name, s.name.trim() || "(empty)"), row(text.pc.language, sets ? `${s.language} (${locale})` : s.language),
				row(text.pc.zone, s.zone), row(text.pc.keyboard, desktop ? keys : `${keys} (desktop only)`),
			),
			...(!sets ? [h("p", { className: "quiet" }, "This system keeps its existing user name, language, keyboard and time zone. Setup can still set the machine's display name and limits.")] : []),
			h("h2", {}, fileWords.packages),
			h("p", { style: "overflow-wrap:anywhere" }, x.packages.length ? h("code", {}, x.packages.join(", ")) : "None"),
			...(x.commands.length || x.packages.length ? [h("p", { className: "quiet" }, fileWords.sizes)] : []),
		],
		main: { text: fileWords.install, run: install },
		side: [plain(text.back, back, "setup-back")],
	};
}
