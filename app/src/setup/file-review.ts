// SPDX-License-Identifier: 0BSD
// A file is only a proposal until the user has seen the resolved choices
// and pressed Install. Keep the shell lines visible in their original order.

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
	const items = (values: string[]) => h("ol", {}, values.map((v) => h("li", {}, h("code", { dir: "ltr", style: "white-space:pre-wrap;overflow-wrap:anywhere" }, v || "(empty line)"))));
	return {
		title: fileWords.title,
		lead: "Setup will create a Linux computer with these choices.",
		body: [
			h("dl", { className: "summary" },
				row(text.summary.system, `${p.title} (${x.system})`), row(text.summary.name, s.title || full),
				row(text.summary.use, desktop ? text.use.desktop.title : text.use.terminal.title),
				row(text.summary.features, x.features.map((id) => `${featureWords(id).title} (${id})`).join(", ") || text.summary.nothing),
				row(text.pc.memory, `${s.memoryMiB ?? memorySizes(p, desktop, memoryGiB).usual} MiB`),
				row(text.pc.disk, `${s.diskGiB ?? p.diskGiB} GiB`),
				sets && row("Linux host name", hostName(s.title)), sets && row(text.pc.name, s.name || "(empty)"),
				sets && row(text.pc.language, p.english || s.language.startsWith("en") ? "C.UTF-8" : linuxLocale(s.language)),
				sets && row(text.pc.zone, s.zone), sets && desktop && row(text.pc.keyboard, `${KEYBOARDS[s.keyboard] ?? s.keyboard} (${s.keyboard})`),
			),
			h("h2", {}, fileWords.packages), x.packages.length ? items(x.packages) : h("p", {}, "None"),
			h("h2", {}, fileWords.commands), ...(x.commands.length ? [h("p", {}, fileWords.repeat), items(x.commands)] : [h("p", {}, "None")]),
			...(x.commands.length || x.packages.length ? [h("p", { className: "quiet" }, fileWords.sizes)] : []),
		],
		main: { text: fileWords.install, run: install },
		side: [plain(text.back, back, "setup-back")],
	};
}
