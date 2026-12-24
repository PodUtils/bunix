// SPDX-License-Identifier: 0BSD
// What each page of the wizard shows. Each has one main button. Choices are
// real radio buttons and check boxes, so the keyboard and a screen reader
// work without more code.

import { logo, shots } from "../../../design/src/samples.ts";
import type { Feature } from "../release.ts";
import { MUCH } from "../checks.ts";
import { size } from "../words.ts";
import { addedBytes, closure, GROUPS, without } from "./catalog.ts";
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

/** `is`: "ok", "unknown" (the browser does not say it), or "look" (the user should do something). The sign and the spoken word come from it. */
function check(name: string, is: "ok" | "unknown" | "look", words: string, more: Node[] = []): HTMLElement {
	return h("li", { "data-is": is }, h("span", { className: "check-name" }, name), h("span", {}, h("span", { className: "for-reader" }, `${text.welcome.is[is]}: `), words, more));
}

function welcome(w: Wizard): View {
	const t = text.welcome, { pc } = w, usual = w.usual, cost = w.cost(usual), secs = w.seconds(usual), warn = (id: string) => pc.warnings.find((p) => p.id === id);
	const steps = (id: string) => { const p = warn(id); return p?.steps.length ? [h("ol", {}, p.steps.map((s) => h("li", {}, s)))] : []; };
	const space = warn("space") ?? warn("low"), others = pc.warnings.filter((p) => p !== space && p.id !== "memory");
	const good = !warn("memory") && !space && !others.length;
	return {
		title: pc.another ? text.home.addTitle : t.title, lead: pc.another ? text.home.addLead : t.lead(pc.os),
		body: [
			h("p", { className: "offer", id: "setup-offer" }, t.what(inWords(w, usual), size(cost.parts + cost.packages), size(cost.needs), secs === null ? null : time(secs))),
		],
		main: { text: t.main, run: () => w.quick() },
		side: [...(pc.another ? [plain(text.home.back, () => location.assign("?home"), "setup-home")] : []), plain(t.own, () => w.next(), "setup-own"), plain(t.open, () => w.owner.openSaved(), "setup-open")],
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
	const t = text.use, p = w.system, gib = w.pc.memoryGiB, sizes = (d: boolean) => memory(w.recipe.settings.memoryMiB ?? memorySizes(p, d ? [...w.recipe.features, "desktop"] : without(p.features ?? {}, w.recipe.features, "desktop"), gib).usual), desktop = p.features?.desktop;
	const all: Card[] = [
		{ id: "desktop", ...t.desktop, foot: t.more(size(addedBytes(w.release, w.recipe, "desktop", w.pc.here)), sizes(true)), picture: desktopPicture(), recommended: !!desktop?.recommended },
		{ id: "terminal", ...t.terminal, foot: t.less(sizes(false)), picture: terminalPicture() },
	];
	return { title: t.title, lead: t.lead, body: [cards("use", t.title, all, w.desktop ? "desktop" : "terminal", (id) => w.feature("desktop", id === "desktop"))], main: next(w), side: back(w) };
}

// --- features ------------------------------------------------------------------------

export interface FeatureChoice {
	all: Record<string, Feature>;
	/** The features that are ticked now. */
	chosen: () => string[];
	/** The user ticks one, or takes the tick away. chosen() has the result, with all that it needs or that needs it. */
	pick: (id: string, on: boolean) => void;
	/** What one of them adds to the choice, in bytes. */
	bytes: (id: string) => number;
}

/** The programs to tick, in their groups. `update`: after each change. */
export function featureList({ all, chosen, pick, bytes }: FeatureChoice, update: () => void = () => {}): HTMLElement[] {
	const t = text.features, ids = Object.keys(all).filter((id) => id !== "desktop"), names = (x: string[]) => list(x.map((id) => featureWords(id).title));
	const said = h("p", { className: "changed", role: "status" }), rows: Record<string, { box: HTMLInputElement; size: HTMLElement; needs: HTMLElement }> = {};
	/** Only what is different changes, so a screen reader keeps its place and hears one sentence. */
	const draw = () => {
		for (const [id, r] of Object.entries(rows)) {
			const more = closure(all, [id]).filter((n) => n !== id && !chosen().includes(n));
			r.box.checked = chosen().includes(id);
			r.size.textContent = size(bytes(id));
			r.needs.textContent = more.length ? t.needs(names(more)) : "";
		}
		update();
	};
	const row = (id: string) => {
		const f = featureWords(id), at = `feature-${id}`;
		const box = h("input", { type: "checkbox", id: at, "aria-labelledby": `${at}-name`, "aria-describedby": `${at}-line ${at}-needs ${at}-size`, onchange: () => {
			const before = chosen();
			pick(id, box.checked);
			const after = chosen(), added = after.filter((x) => x !== id && !before.includes(x)), gone = before.filter((x) => x !== id && !after.includes(x));
			draw();
			said.textContent = added.length ? t.added(names(added)) : gone.length ? t.gone(names(gone)) : "";
		} });
		const r = rows[id] = { box, size: h("span", { id: `${at}-size` }), needs: h("span", { className: "card-foot", id: `${at}-needs` }) };
		return h("label", { className: "feature" }, box,
			h("span", { className: "card-text" }, h("span", { className: "card-title", id: `${at}-name` }, f.title), h("span", { className: "card-line", id: `${at}-line` }, f.line), r.needs), h("span", { className: "feature-size" }, r.size));
	};
	const groups = GROUPS.map((g) => ({ g, ids: ids.filter((id) => all[id]!.group === g) })).filter((x) => x.ids.length).map(({ g, ids: mine }) => h("fieldset", { className: "features" }, h("legend", {}, text.groups[g]), mine.map(row)));
	draw();
	return groups.length ? [...groups, said] : [];
}

function features(w: Wizard): View {
	const t = text.features, total = h("p", { className: "quiet" }), sum = (features: string[]) => { const c = w.cost({ system: w.recipe.system, features }); return c.parts + c.packages; };
	const boxes = featureList({ all: w.system.features ?? {}, chosen: () => w.recipe.features, pick: (id, on) => w.feature(id, on), bytes: (id) => addedBytes(w.release, w.recipe, id, w.pc.here) }, () => {
		const { features: now } = w.recipe;
		total.textContent = t.chosen(now.filter((id) => id !== "desktop").length, size(sum(now) - sum(now.includes("desktop") ? ["desktop"] : [])));
	});
	return { title: t.title, lead: boxes.length ? t.lead : t.none, body: [...boxes, total], main: next(w), side: back(w) };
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
	const t = text.summary, { recipe: x, pages } = w, s = x.settings, cost = w.cost(), secs = w.seconds(), programs = x.features.filter((id) => id !== "desktop").map((id) => featureWords(id).title);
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
			...(w.pc.saver ? [h("p", { className: "test" }, t.saver)] : []),
		],
		main: next(w, t.main), side: back(w),
	};
}

/** The pages after the decision belong to progress.ts. */
const none = (): View => ({ title: "", body: [] });
export const VIEWS: Record<Page, (w: Wizard) => View> = { welcome, system, use, features, pc, summary, progress: none, ready: none };
