// SPDX-License-Identifier: 0BSD
// What each page of the wizard shows. Each has one main button. Choices are
// real radio buttons and check boxes, so the keyboard and a screen reader
// work without more code.

import { size } from "../words.ts";
import { addedBytes, GROUPS } from "./catalog.ts";
import { h, select } from "./dom.ts";
import { plain, type Page, type View } from "./frame.ts";
import { KEYBOARDS, languageName, languages, zones, zoneWords } from "./locale.ts";
import { desktopPicture, terminalPicture } from "./pictures.ts";
import { goodName, hostName, memorySizes } from "./recipe.ts";
import { featureWords, list, recipeWords, systemWords, text, time, type CardWords } from "./words.ts";
import type { Wizard } from "./wizard.ts";

const next = (w: Wizard, name = text.next) => ({ text: name, run: () => w.next() });
const back = (w: Wizard) => [plain(text.back, () => w.back(), "setup-back")];
const memory = (mib: number) => (mib % 1024 ? `${mib} MB` : `${mib / 1024} GB`);
const inWords = (w: Wizard, x: { system: string; features: string[] }) => recipeWords(systemWords(x.system, w.release.systems[x.system]!.title).title, x.features);

// --- the first page ----------------------------------------------------------------

function check(name: string, good: boolean, words: string, more: Node[] = []): HTMLElement {
	return h("li", { "data-good": String(good) }, h("span", { className: "check-name" }, name), h("span", {}, h("span", { className: "for-reader" }, `${good ? text.welcome.good : text.welcome.look}: `), words, more));
}

function welcome(w: Wizard): View {
	const t = text.welcome, { pc } = w, usual = w.usual, cost = w.cost(usual), secs = w.seconds(usual), warn = (id: string) => pc.warnings.find((p) => p.id === id);
	const steps = (id: string) => { const p = warn(id); return p?.steps.length ? [h("ol", {}, p.steps.map((s) => h("li", {}, s)))] : []; };
	const space = warn("space") ?? warn("low"), others = pc.warnings.filter((p) => p !== space && p.id !== "memory");
	const good = !warn("memory") && !space && !others.length;
	return {
		title: t.title, lead: t.lead(pc.os),
		body: [
			h("p", { className: "offer", id: "setup-offer" }, t.what(inWords(w, usual), size(cost.parts + cost.packages), secs === null ? null : time(secs))),
			// One line when all is good. It is open when the user must do something.
			h("details", { className: "pc-check", id: "setup-check", open: !good }, h("summary", { "data-good": String(good) }, good ? t.allGood : t.check), h("ul", { className: "checks" },
				check(t.browser, true, t.browserOk(pc.browser)),
				check(t.memory, !warn("memory"), warn("memory")?.text ?? (pc.memoryGiB === null ? t.memoryUnknown : (pc.memoryGiB >= 8 ? t.memoryMore : t.memoryOk)(`${pc.memoryGiB} GB`)), steps("memory")),
				check(t.space, !space, space?.text ?? (pc.free === null ? t.spaceUnknown : t.spaceOk(size(pc.free))), space ? steps(space.id) : []),
				others.map((p) => check(t.look, false, p.text, steps(p.id))),
			)),
			h("p", { className: "test" }, t.test),
		],
		main: { text: t.main, run: () => w.quick() },
		side: [plain(t.own, () => w.next(), "setup-own"), plain(t.open, () => w.owner.openSaved(), "setup-open")],
	};
}

// --- cards ---------------------------------------------------------------------------

interface Card extends CardWords {
	id: string;
	foot?: string;
	picture?: Node;
	recommended?: boolean;
}

/** One of several. The whole card is the label of its radio button. */
function cards(name: string, label: string, all: Card[], value: string, pick: (id: string) => void): HTMLElement {
	return h("fieldset", { className: "cards", "data-name": name }, h("legend", { className: "for-reader" }, label), all.map((c) => h("label", { className: "card-choice" },
		h("input", { type: "radio", name, id: `${name}-${c.id}`, value: c.id, checked: c.id === value, onchange: () => pick(c.id) }),
		c.picture,
		h("span", { className: "card-text" }, h("span", { className: "card-title" }, c.title, c.recommended && h("span", { className: "tag" }, text.recommended)), h("span", { className: "card-line" }, c.line), c.foot && h("span", { className: "card-foot" }, c.foot)),
	)));
}

function system(w: Wizard): View {
	const t = text.system, all = Object.entries(w.release.systems).map(([id, s]): Card => {
		const c = w.cost({ system: id, features: [] }), words = systemWords(id, s.title);
		return { id, title: `${words.title}${s.version ? ` ${s.version}` : ""}`, line: words.line, foot: `${t.size(size(c.parts))}. ${t.origin(words.project)}`, recommended: id === w.release.system };
	});
	const pick = (id: string) => {
		w.set({ system: id });
		w.draw();
	};
	return { title: t.title, lead: t.lead, body: [cards("system", t.title, all, w.recipe.system, pick)], main: next(w), side: back(w) };
}

function use(w: Wizard): View {
	const t = text.use, p = w.system, gib = w.pc.memoryGiB, sizes = (d: boolean) => memory(memorySizes(p, d, gib).usual), desktop = p.features?.desktop;
	const all: Card[] = [
		{ id: "desktop", ...t.desktop, foot: t.more(size(addedBytes(w.release, w.recipe, "desktop")), sizes(true)), picture: desktopPicture(), recommended: !!desktop?.recommended },
		{ id: "terminal", ...t.terminal, foot: t.less(sizes(false)), picture: terminalPicture() },
	];
	return { title: t.title, lead: t.lead, body: [cards("use", t.title, all, w.desktop ? "desktop" : "terminal", (id) => w.feature("desktop", id === "desktop"))], main: next(w), side: back(w) };
}

// --- features ------------------------------------------------------------------------

function features(w: Wizard): View {
	const t = text.features, all = w.system.features ?? {}, chosen = w.recipe.features.filter((id) => id !== "desktop");
	const row = (id: string) => {
		const f = featureWords(id), needs = all[id]!.needs.filter((n) => !w.recipe.features.includes(n)).map((n) => featureWords(n).title);
		return h("label", { className: "feature" },
			h("input", { type: "checkbox", id: `feature-${id}`, checked: chosen.includes(id), onchange: (e: Event) => {
				w.feature(id, (e.target as HTMLInputElement).checked);
				w.draw();
			} }),
			h("span", { className: "card-text" }, h("span", { className: "card-title" }, f.title), h("span", { className: "card-line" }, f.line), needs.length > 0 && h("span", { className: "card-foot" }, t.needs(list(needs)))),
			h("span", { className: "feature-size" }, size(addedBytes(w.release, w.recipe, id))),
		);
	};
	const groups = GROUPS.map((g) => ({ g, ids: Object.keys(all).filter((id) => id !== "desktop" && all[id]!.group === g) })).filter((x) => x.ids.length);
	const bytes = w.cost().parts + w.cost().packages - w.cost({ system: w.recipe.system, features: w.desktop ? ["desktop"] : [] }).parts - w.cost({ system: w.recipe.system, features: w.desktop ? ["desktop"] : [] }).packages;
	return {
		title: t.title, lead: groups.length ? t.lead : t.none,
		body: [...groups.map(({ g, ids }) => h("fieldset", { className: "features" }, h("legend", {}, text.groups[g]), ids.map(row))), h("p", { className: "quiet", "aria-live": "polite" }, t.chosen(chosen.length, size(bytes)))],
		main: next(w), side: back(w),
	};
}

// --- this PC -------------------------------------------------------------------------

function field(id: string, label: string, control: HTMLElement, help?: string): HTMLElement {
	if (help) control.setAttribute("aria-describedby", `${id}-help`);
	return h("div", { className: "field" }, h("label", { for: id }, label), control, help && h("p", { className: "quiet", id: `${id}-help` }, help));
}

function pc(w: Wizard): View {
	const t = text.pc, s = w.recipe.settings, sizes = memorySizes(w.system, w.desktop, w.pc.memoryGiB), z = zones();
	const typed = (id: "name" | "title", help?: (v: string) => string) => {
		const i = h("input", { type: "text", id: `pc-${id}`, value: s[id], maxlength: 64, autocomplete: "off", spellcheck: "false", "aria-invalid": !goodName(s[id]) && "true" });
		i.oninput = () => {
			w.setting({ [id]: i.value });
			if (goodName(i.value)) i.removeAttribute("aria-invalid");
			else i.setAttribute("aria-invalid", "true");
			if (help) document.getElementById(`pc-${id}-help`)!.textContent = help(i.value);
		};
		return i;
	};
	const numbers = (all: number[], usual: number, words: (n: number) => string) => all.map((n) => ({ value: n === usual ? "" : String(n), text: n === usual ? t.usual(words(n)) : words(n) }));
	const number = (k: "memoryMiB" | "diskGiB") => (v: string) => w.setting({ [k]: v ? Number(v) : null });
	const disks = [...new Set([8, 16, w.system.diskGiB, 64, 128])].sort((a, b) => a - b);
	return {
		title: t.title, lead: t.lead,
		body: [
			h("div", { className: "fields" },
				field("pc-name", t.name, typed("name"), t.nameHelp),
				field("pc-title", t.own, typed("title", (v) => t.ownHelp(w.name, hostName(v))), t.ownHelp(w.name, hostName(s.title))),
				field("pc-language", t.language, select("pc-language", languages([s.language, ...w.pc.languages]).map((l) => ({ value: l.tag, text: l.name })), s.language, (v) => w.setting({ language: v })), t.languageHelp),
				field("pc-zone", t.zone, select("pc-zone", z.all.map((x) => ({ value: x, text: zoneWords(x) })), s.zone, (v) => w.setting({ zone: v }))),
				w.desktop && field("pc-keyboard", t.keyboard, select("pc-keyboard", Object.entries(KEYBOARDS).map(([value, name]) => ({ value, text: name })), s.keyboard, (v) => w.setting({ keyboard: v })), t.keyboardHelp),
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
	const t = text.summary, { recipe: x, pages } = w, s = x.settings, cost = w.cost(), secs = w.seconds(), programs = x.features.filter((id) => id !== "desktop").map((id) => featureWords(id).title);
	const row = (name: string, words: string, page?: Page) => h("div", {}, h("dt", {}, name), h("dd", {}, h("span", {}, words), page && pages.includes(page) && h("button", { className: "link", onclick: () => w.change(page), "aria-label": `${text.change}: ${name}` }, text.change)));
	return {
		title: t.title, lead: t.lead,
		body: [
			h("dl", { className: "summary" },
				row(t.name, s.title.trim() ? t.nameText(s.title.trim(), w.name) : w.name),
				row(t.system, systemWords(x.system, w.system.title).title, "system"),
				row(t.use, w.desktop ? text.use.desktop.title : text.use.terminal.title, "use"),
				row(t.features, programs.length ? list(programs) : t.nothing, "features"),
				!!s.name.trim() && row(t.you, s.name.trim(), "pc"),
				row(t.place, `${languageName(s.language)}, ${zoneWords(s.zone)}`, "pc"),
			),
			h("dl", { className: "summary numbers" }, row(t.load, size(cost.parts + cost.packages)), row(t.space, size(cost.space)), row(t.time, secs === null ? `${text.progress.measuring}.` : t.timeText(time(secs)))),
			...(w.pc.saver ? [h("p", { className: "test" }, t.saver)] : []),
		],
		main: next(w, t.main), side: back(w),
	};
}

/** The pages after the decision belong to progress.ts. */
const none = (): View => ({ title: "", body: [] });
export const VIEWS: Record<Page, (w: Wizard) => View> = { welcome, system, use, features, pc, summary, progress: none, ready: none };
