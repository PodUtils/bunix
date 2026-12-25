// SPDX-License-Identifier: 0BSD
// What each page of the wizard shows. Each has one main button. Choices are
// real radio buttons and check boxes, so the keyboard and a screen reader
// work without more code.

import { logo, shots } from "../../../design/src/samples.ts";
import { MUCH } from "../checks.ts";
import { size } from "../words.ts";
import { addedBytes } from "./catalog.ts";
import { chooser } from "./choose.ts";
import { choose, singles } from "./choices.ts";
import { h, select } from "./dom.ts";
import { plain, type Page, type View } from "./frame.ts";
import { changes } from "./here.ts";
import { KEYBOARDS, languageName, languages, zones, zoneWords } from "./locale.ts";
import { desktopPicture, terminalPicture } from "./pictures.ts";
import { goodName, hostName, memorySizes, recommended } from "./recipe.ts";
import { featureWords, list, recipeWords, systemWords, text, time, type CardWords } from "./words.ts";
import type { Wizard } from "./wizard.ts";

const next = (w: Wizard, name = text.next) => ({ text: name, run: () => w.next() });
const back = (w: Wizard) => [plain(text.back, () => w.back(), "setup-back")];
const memory = (mib: number) => (mib % 1024 ? `${mib} MB` : `${mib / 1024} GB`);
/** This system has a desktop, and a Linux without it never gets it: the user must know that before the last click. */
const onlyNow = (w: Wizard, system = w.recipe.system) => { const d = w.release.systems[system]!.features?.desktop; return !!d && !changes(d); };
const inWords = (w: Wizard, x: { system: string; features: string[] }) => recipeWords(systemWords(x.system, w.release.systems[x.system]!.title).title, x.features);

// --- the first page ----------------------------------------------------------------

/** `is`: "ok", "unknown" (the browser does not say it), or "look" (the user should do something). The sign and the spoken word come from it. */
function check(name: string, is: "ok" | "unknown" | "look", words: string, more: Node[] = []): HTMLElement {
	return h("li", { "data-is": is }, h("span", { className: "check-name" }, name), h("span", {}, h("span", { className: "for-reader" }, `${text.welcome.is[is]}: `), words, more));
}

function welcome(w: Wizard): View {
	const t = text.welcome, { pc } = w, usual = w.usual, cost = w.cost(usual), secs = w.seconds(usual), warn = (id: string) => pc.warnings.find((p) => p.id === id);
	const steps = (id: string) => { const p = warn(id); return p?.steps.length ? [h("ol", {}, p.steps.map((s) => h("li", {}, s)))] : []; };
	const space = warn("space") ?? warn("low"), others = pc.warnings.filter((p) => p !== space && p.id !== "memory");
	const good = !warn("memory") && !space && !others.length, { light } = w, less = light && w.cost(light), sooner = light && w.seconds(light);
	return {
		title: pc.another ? text.home.addTitle : t.title, lead: pc.another ? text.home.addLead : t.lead(pc.os),
		body: [
			h("p", { className: "offer", id: "setup-offer" }, t.what(inWords(w, usual), size(cost.parts + cost.packages), size(cost.needs), secs === null ? null : time(secs))),
			...(!usual.features.includes("desktop") && onlyNow(w, usual.system) ? [h("p", { className: "quiet", id: "setup-no-desktop" }, t.noDesktop)] : []),
		],
		main: { text: t.main, run: () => w.quick() },
		side: [...(pc.another ? [plain(text.home.back, () => location.assign("?home"), "setup-home")] : []),
			...(light && less ? [plain(t.text(size(less.parts + less.packages), sooner === null ? null : time(sooner)), () => w.quick(light), "setup-text")] : []),
			...(light && less && onlyNow(w, light.system) ? [h("p", { className: "quiet", id: "setup-text-note" }, t.textNote)] : []), plain(t.own, () => w.next(), "setup-own"), plain(t.open, () => w.owner.openSaved(), "setup-open"), ...(w.owner.openFolder ? [plain(t.folder, w.owner.openFolder, "setup-folder")] : [])],
		after: [
			// One line when all is good. It is open when the user must do something.
			h("details", { className: "pc-check", id: "setup-check", open: !good }, h("summary", { "data-is": good ? "ok" : "look" }, good ? t.allGood : t.check), h("ul", { className: "checks" },
				check(t.browser, "ok", t.browserOk(pc.browser)),
				check(t.memory, warn("memory") ? "look" : pc.memoryGiB === null ? "unknown" : "ok", warn("memory")?.text ?? (pc.memoryGiB === null ? t.memoryUnknown : (pc.memoryGiB >= 8 ? t.memoryMore : t.memoryOk)(`${pc.memoryGiB} GB`)), steps("memory")),
				check(t.space, space ? "look" : pc.free === null ? "unknown" : "ok", space?.text ?? (pc.free === null ? t.spaceUnknown : pc.free >= MUCH ? t.spaceMuch : t.spaceOk(size(pc.free))), space ? steps(space.id) : []),
				others.map((p) => check(t.is.look, "look", p.text, steps(p.id))),
			)),
			h("p", { className: "test", id: "setup-net", hidden: !pc.net }, pc.net),
			h("p", { className: "test" }, t.test),
		],
	};
}

// --- cards ---------------------------------------------------------------------------

interface Card extends CardWords {
	id: string;
	foot?: string;
	picture?: Node;
	/** Before the title. */
	logo?: Node | null;
	recommended?: boolean;
}

/** One of several. The whole card is the label of its radio button. */
function cards(name: string, label: string, all: Card[], value: string, pick: (id: string) => void): HTMLElement {
	return h("fieldset", { className: "cards", "data-name": name }, h("legend", { className: "for-reader" }, label), all.map((c) => {
		const id = `${name}-${c.id}`;
		return h("label", { className: "card-choice" },
			h("input", { type: "radio", name, id, value: c.id, checked: c.id === value, onchange: () => pick(c.id), "aria-labelledby": `${id}-name`, "aria-describedby": `${id}-line ${id}-foot` }),
			c.picture,
			h("span", { className: "card-text" },
				h("span", { className: "card-title", id: `${id}-name` }, c.logo, c.title, c.recommended && h("span", { className: "tag" }, text.recommended)),
				h("span", { className: "card-line", id: `${id}-line` }, c.line), h("span", { className: "card-foot", id: `${id}-foot` }, c.foot ?? ""),
			),
		);
	}));
}

function system(w: Wizard): View {
	const t = text.system, shot = shots(Object.keys(w.release.systems)), all = Object.entries(w.release.systems).map(([id, s]): Card => {
		const c = w.cost({ system: id, features: [] }), words = systemWords(id, s.title);
		return { id, title: `${words.title}${s.version ? ` ${s.version}` : ""}`, line: words.line, foot: t.origin(size(c.parts), words.project), ...(shot ? { picture: shot(id) } : {}), logo: logo(id), recommended: id === w.release.system };
	});
	const pick = (id: string) => {
		w.set({ system: id });
		w.draw();
	};
	return { title: t.title, lead: t.lead, body: [cards("system", t.title, all, w.recipe.system, pick), h("p", { className: "test" }, t.notMade)], main: next(w), side: back(w) };
}

function use(w: Wizard): View {
	const t = text.use, p = w.system, gib = w.pc.memoryGiB, sizes = (d: boolean) => memory(w.recipe.settings.memoryMiB ?? memorySizes(p, d ? [...w.recipe.features, "desktop"] : choose(p.features ?? {}, w.recipe.features, "desktop", false), gib).usual);
	const suggestDesktop = recommended({ ...w.release, system: w.recipe.system }, w.pc.settings, gib).features.includes("desktop");
	const all: Card[] = [
		{ id: "desktop", ...t.desktop, foot: t.more(size(addedBytes(w.release, w.recipe, "desktop", w.pc.here)), sizes(true)), picture: desktopPicture(), recommended: suggestDesktop },
		{ id: "terminal", ...t.terminal, line: onlyNow(w) ? `${t.terminal.line} ${t.notLater}` : t.terminal.line, foot: t.less(size(w.cost({ system: w.recipe.system, features: choose(p.features ?? {}, w.recipe.features, "desktop", false) }).parts), sizes(false)), picture: terminalPicture(), recommended: !suggestDesktop },
	];
	return { title: t.title, lead: t.lead, body: [cards("use", t.title, all, w.desktop ? "desktop" : "terminal", (id) => w.feature("desktop", id === "desktop"))], main: next(w), side: back(w) };
}

// --- features ------------------------------------------------------------------------

/** The value of a setting, for the page with everything. Null: this Linux does not have it. */
function settingWords(w: Wizard, id: string): string | null {
	const s = w.recipe.settings, p = w.system;
	if (id === "pc-title") return s.title.trim() || w.name;
	if (id === "pc-memory") return memory(s.memoryMiB ?? memorySizes(p, w.recipe.features, w.pc.memoryGiB).usual);
	if (id === "pc-disk") return `${s.diskGiB ?? p.diskGiB} GB`;
	if (!w.sets) return null;
	if (id === "pc-name") return s.name.trim() || text.features.notSet;
	if (id === "pc-zone") return zoneWords(s.zone);
	if (id === "pc-language") return p.english ? null : languageName(s.language);
	return id === "pc-keyboard" && w.desktop ? KEYBOARDS[s.keyboard as keyof typeof KEYBOARDS] ?? s.keyboard : null;
}

function features(w: Wizard): View {
	const t = text.features, total = h("p", { className: "quiet" }), { system, recipe, look } = w, all = system.features ?? {};
	const sum = (ids: string[]) => { const c = w.cost({ system: recipe.system, features: ids }); return c.parts + c.packages; };
	const boxes = chooser({
		all, chosen: () => w.recipe.features, pick: (id, on) => w.feature(id, on), bytes: (id) => addedBytes(w.release, w.recipe, id, w.pc.here), look, again: () => w.draw(),
		...("install" in system.agent.limits && !w.pc.net ? { named: { all: () => w.recipe.packages ?? [], set: (packages) => w.set({ packages }), remove: t.remove[recipe.system] } } : {}),
		setting: { value: (id) => settingWords(w, id), go: (id) => w.field(id) },
		why: w.pc.net ? t.noLine : t.notWith(systemWords(recipe.system, system.title).title), system: systemWords(recipe.system, system.title).title,
	}, () => {
		const { features: now, packages = [] } = w.recipe;
		total.textContent = t.chosen(singles(all, now).filter((id) => id !== "desktop").length + packages.length, size(sum(now) - sum(now.includes("desktop") ? ["desktop"] : []))) + (packages.length ? ` ${t.namedSize}` : "");
	});
	return { title: t.title, lead: !boxes.length ? t.none : look.everything ? t.allLead : t.lead, body: boxes, main: next(w), side: [...back(w), total] };
}

// --- this PC -------------------------------------------------------------------------

function field(id: string, label: string, control: HTMLElement, help?: string): HTMLElement {
	if (help) control.setAttribute("aria-describedby", `${id}-help`);
	return h("div", { className: "field" }, h("label", { for: id }, label), control, help && h("p", { className: "quiet", id: `${id}-help` }, help));
}

function pc(w: Wizard): View {
	const t = text.pc, s = w.recipe.settings, sizes = memorySizes(w.system, w.recipe.features, w.pc.memoryGiB), z = zones();
	const typed = (id: "name" | "title", help: (v: string) => string) => {
		const i = h("input", { type: "text", id: `pc-${id}`, value: s[id], maxlength: 64, autocomplete: "off", spellcheck: "false", "aria-invalid": !goodName(s[id]) && "true" });
		i.oninput = () => {
			const good = goodName(i.value);
			w.setting({ [id]: i.value });
			if (good) i.removeAttribute("aria-invalid");
			else i.setAttribute("aria-invalid", "true");
			// The reason stands where the help was, and a screen reader hears it with the field.
			document.getElementById(`pc-${id}-help`)!.textContent = good ? help(i.value) : t.badName;
		};
		return i;
	};
	const numbers = (all: number[], usual: number, words: (n: number) => string) => all.map((n) => ({ value: n === usual ? "" : String(n), text: n === usual ? t.usual(words(n)) : words(n) }));
	const number = (k: "memoryMiB" | "diskGiB") => (v: string) => w.setting({ [k]: v ? Number(v) : null });
	const own = (v: string) => (w.sets ? t.ownHelp(w.name, hostName(v)) : t.ownOnly(w.name));
	const disks = [...new Set([8, 16, w.system.diskGiB, 64, 128])].sort((a, b) => a - b);
	return {
		title: t.title, lead: t.lead,
		body: [
			h("div", { className: "fields" },
				w.sets && field("pc-name", t.name, typed("name", () => t.nameHelp), t.nameHelp),
				field("pc-title", t.own, typed("title", own), own(s.title)),
				w.sets && !w.system.english && field("pc-language", t.language, select("pc-language", languages([s.language, ...w.pc.languages]).map((l) => ({ value: l.tag, text: l.name })), s.language, (v) => w.setting({ language: v })), t.languageHelp),
				w.sets && field("pc-zone", t.zone, select("pc-zone", z.all.map((x) => ({ value: x, text: zoneWords(x) })), s.zone, (v) => w.setting({ zone: v }))),
				w.sets && w.desktop && field("pc-keyboard", t.keyboard, select("pc-keyboard", Object.entries(KEYBOARDS).map(([value, name]) => ({ value, text: name })), s.keyboard, (v) => w.setting({ keyboard: v })), t.keyboardHelp),
			),
			h("details", { id: "pc-more" }, h("summary", {}, t.more), h("div", { className: "fields" },
				field("pc-memory", t.memory, select("pc-memory", numbers(sizes.all, sizes.usual, memory), s.memoryMiB && s.memoryMiB !== sizes.usual ? String(s.memoryMiB) : "", number("memoryMiB")), t.memoryHelp),
				field("pc-disk", t.disk, select("pc-disk", numbers(disks, w.system.diskGiB, (n) => `${n} GB`), s.diskGiB && s.diskGiB !== w.system.diskGiB ? String(s.diskGiB) : "", number("diskGiB")), t.diskHelp),
			)),
		],
		main: next(w), side: back(w),
	};
}

// --- summary -------------------------------------------------------------------------

function summary(w: Wizard): View {
	const t = text.summary, { recipe: x, pages } = w, s = x.settings, cost = w.cost(), secs = w.seconds(), programs = [...x.features.filter((id) => id !== "desktop").map((id) => featureWords(id).title), ...x.packages ?? []];
	const row = (name: string, words: string, page?: Page, id?: string, full = "", sign: Node | null = null) => h("div", {}, h("dt", {}, name), h("dd", {}, h("span", { id }, sign, words, full && h("span", { className: "full-name" }, full)), page && pages.includes(page) && h("button", { className: "link", onclick: () => w.change(page), "aria-label": `${text.change}: ${name}` }, text.change)));
	return {
		title: t.title, lead: t.lead,
		body: [
			h("dl", { className: "summary" },
				row(t.name, s.title.trim() || w.name, "pc", undefined, s.title.trim() ? w.name : ""),
				row(t.system, systemWords(x.system, w.system.title).title, "system", undefined, "", logo(x.system)),
				row(t.use, w.desktop ? text.use.desktop.title : text.use.terminal.title, "use"),
				row(t.features, programs.length ? list(programs) : t.nothing, "features"),
				!!s.name.trim() && row(t.you, s.name.trim(), "pc"),
				w.sets && row(t.place, w.system.english ? zoneWords(s.zone) : `${languageName(s.language)}, ${zoneWords(s.zone)}`, "pc"),
			),
			h("dl", { className: "summary numbers" }, row(t.load, t.about(size(cost.parts + cost.packages))), row(t.space, t.about(size(cost.needs))), row(t.time, secs !== null ? t.timeText(time(secs)) : w.tried ? t.timeUnknown : `${text.progress.measuring}.`, undefined, "setup-time")),
			...(!w.desktop && onlyNow(w) ? [h("p", { className: "quiet", id: "setup-no-desktop" }, t.noDesktop)] : []),
			...(x.packages?.length ? [h("p", { className: "quiet" }, t.namedCosts)] : []),
			...(w.pc.saver ? [h("p", { className: "test" }, t.saver)] : []),
		],
		main: next(w, t.main), side: back(w),
	};
}

/** The pages after the decision belong to progress.ts. */
const none = (): View => ({ title: "", body: [] });
export const VIEWS: Record<Page, (w: Wizard) => View> = { welcome, system, use, features, pc, summary, progress: none, ready: none };
