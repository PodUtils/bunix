// SPDX-License-Identifier: 0BSD
// The list of everything that can be chosen, for the wizard and for "Add or
// remove programs". First the usual choices; "Show everything" has each single
// thing, a search, and a field for any other program of the system.

import type { Feature } from "../release.ts";
import { size } from "../words.ts";
import { closure, entry, featureOf, finds, notHere, rowsOf, singles, type Row } from "./choices.ts";
import { h, select } from "./dom.ts";
import { plain } from "./frame.ts";
import { packageName } from "./recipe.ts";
import { featureWords, groupWords, list, text } from "./words.ts";

/** What the user sees of the list. It stays when the page is drawn again. */
export interface Look {
	everything: boolean;
	find: string;
}
export interface Choice {
	all: Record<string, Feature>;
	/** What is chosen now. */
	chosen: () => string[];
	/** The user ticks one, or takes the tick away. chosen() has the result, with all that it needs or that needs it. */
	pick: (id: string, on: boolean) => void;
	/** What one of them adds to the choice, in bytes. */
	bytes: (id: string) => number;
	look: Look;
	/** Draw the page again. */
	again: () => void;
	/** Other programs of the system, by their names. Not there: this page cannot take them. */
	named?: { all: () => string[]; set: (names: string[]) => void; /** The command that removes one later. */ remove?: string };
	/** The value of a setting in words, or null: it is not there. go() opens its field. Not there: this page has no settings. */
	setting?: { value: (id: string) => string | null; go: (id: string) => void };
	/** What is chosen and cannot be taken away. */
	stays?: string[];
	/** All that this system has, also what this Linux cannot get. Not there: `all`. */
	known?: Record<string, Feature>;
	/** Why some of the catalogue is not here. */
	why: string;
	system: string;
}

const t = text.features, names = (x: string[]) => list(x.map((id) => featureWords(id).title));

/** `update`: after each change. */
export function chooser(c: Choice, update: () => void = () => {}): HTMLElement[] {
	const { all, chosen, bytes, look } = c, rows: { id: string; words: string[]; li: HTMLElement; draw: () => void }[] = [];
	const said = h("p", { className: "changed", role: "status" }), has = (id: string) => singles(all, chosen()).includes(id) || chosen().includes(id);
	/** Only what is different changes, so a screen reader keeps its place and hears one sentence. */
	const more: (() => void)[] = [], draw = () => {
		for (const r of rows) r.draw();
		for (const f of more) f();
		update();
	};
	const pick = (id: string, on: boolean, own: string[]) => {
		const before = singles(all, chosen());
		c.pick(id, on);
		const after = singles(all, chosen()), added = after.filter((x) => !own.includes(x) && !before.includes(x)), gone = before.filter((x) => !own.includes(x) && !after.includes(x));
		draw();
		said.textContent = [added.length ? t.added(names(added)) : "", gone.length ? t.gone(names(gone)) : ""].filter(Boolean).join(" ");
	};
	const tick = ({ id }: Row): HTMLElement => {
		const f = featureWords(id), at = `feature-${id}`, bits = h("span", { id: `${at}-size` }), needs = h("span", { className: "card-foot", id: `${at}-needs` });
		const box = h("input", { type: "checkbox", id: at, "aria-labelledby": `${at}-name`, "aria-describedby": `${at}-line ${at}-needs ${at}-size`, onchange: () => pick(id, box.checked, [id, ...entry(id)?.of ?? []]) });
		const li = h("label", { className: "feature" }, box,
			h("span", { className: "card-text" }, h("span", { className: "card-title", id: `${at}-name` }, f.title), h("span", { className: "card-line", id: `${at}-line` }, f.line), needs), h("span", { className: "feature-size" }, bits));
		box.disabled = !!c.stays?.includes(id);
		rows.push({ id, words: all[id]!.packages, li, draw: () => {
			const more = closure(all, [id]).filter((n) => n !== id && !has(n));
			box.checked = has(id);
			// A bundle with some of its things.
			box.indeterminate = !box.checked && !!entry(id)?.of?.some(has);
			bits.textContent = box.disabled ? "" : size(bytes(id));
			needs.textContent = box.disabled ? t.stays : more.length ? t.needs(names(more)) : "";
		} });
		return li;
	};
	/** One of several: "" is what Linux has by itself. */
	const one = ({ id, one: ways }: Required<Row>): HTMLElement => {
		const f = featureWords(id), at = `feature-${id}`, ids = Object.keys(ways).filter(Boolean), now = () => ids.find(has) ?? "";
		const box = select(at, Object.entries(ways).map(([value, title]) => ({ value, text: title })), now(), (v) => (v ? pick(v, true, ids) : pick(now(), false, ids)));
		box.setAttribute("aria-describedby", `${at}-line`);
		const li = h("div", { className: "feature one" }, h("span", { className: "card-text" }, h("label", { className: "card-title", for: at }, f.title), h("span", { className: "card-line", id: `${at}-line` }, f.line)), box);
		rows.push({ id, words: [], li, draw: () => (box.value = now()) });
		return li;
	};
	const setting = ({ id }: Row): HTMLElement => {
		const f = featureWords(id), at = `feature-${id}`, li = h("div", { className: "feature one" },
			h("span", { className: "card-text" }, h("span", { className: "card-title", id: `${at}-name` }, f.title), h("span", { className: "card-line" }, f.line)),
			h("span", { className: "row" }, h("span", {}, c.setting!.value(id)), h("button", { className: "plain", id: at, "aria-describedby": `${at}-name`, onclick: () => c.setting!.go(id) }, text.change)));
		rows.push({ id, words: [], li, draw() {} });
		return li;
	};
	// A site can have only programs that the usual page does not know. Then there is one page.
	const usual = rowsOf(all, false).some((g) => g.rows.some((r) => r.id !== "desktop"));
	if (!usual) look.everything = true;
	const groups = rowsOf(all, look.everything, (id) => !!c.setting && c.setting.value(id) !== null).map((g) => ({ ...g, rows: g.rows.filter((r) => r.id !== "desktop" || look.everything) })).filter((g) => g.rows.length)
		.map(({ group, rows: mine }) => h("fieldset", { className: "features" }, h("legend", {}, groupWords(group)), mine.map((r) => (r.one ? one(r as Required<Row>) : entry(r.id)?.at ? setting(r) : tick(r)))));
	if (!groups.length) return [];
	draw();
	const turn = h("p", { className: "row" }, plain(look.everything ? t.less : t.everything, () => {
		look.everything = !look.everything;
		c.again();
	}, "features-all"), !look.everything && h("span", { className: "quiet" }, t.everythingHelp));
	return look.everything ? [...(usual ? [turn] : []), search(look, rows, groups), ...groups, said, ...(c.named ? [byName(c.named, c.system, draw, {
		tick: (name) => {
			const id = featureOf(all, name);
			if (id) pick(id, true, [id]);
			return id;
		}, has, changed: (f) => more.push(f),
	})] : []), ...missing(c)] : [...groups, said, turn];
}

/** The search hides what does not fit, and the groups that have nothing left. */
function search(look: Look, rows: { id: string; words: string[]; li: HTMLElement }[], groups: HTMLElement[]): HTMLElement {
	const found = h("p", { className: "quiet", role: "status", id: "features-found" }, t.findHelp), i = h("input", { type: "search", id: "features-find", value: look.find, autocomplete: "off", spellcheck: "false", "aria-describedby": "features-found" });
	const go = () => {
		look.find = i.value;
		const search = i.value.trim();
		let n = 0;
		for (const r of rows) if (!(r.li.hidden = !!search && !finds(r.id, search, r.words))) n++;
		for (const g of groups) g.hidden = ![...g.querySelectorAll<HTMLElement>(".feature")].some((x) => !x.hidden);
		found.textContent = search ? t.found(n) : t.findHelp;
	};
	i.oninput = go;
	if (look.find) go();
	return h("div", { className: "field" }, h("label", { for: "features-find" }, t.find), i, found);
}

/** Programs that the catalogue does not have. The package manager knows their names. */
function byName(named: NonNullable<Choice["named"]>, system: string, update: () => void, list: { tick: (name: string) => string | null; has: (id: string) => boolean; changed: (f: () => void) => void }): HTMLElement {
	const usual = t.nameHelp(system, named.remove), said = h("span", {}, usual), ticked = h("span", {}), help = h("p", { className: "quiet", id: "features-name-help", role: "status" }, said, ticked), all = h("ul", { className: "named" });
	const i = h("input", { type: "text", id: "features-name", autocomplete: "off", spellcheck: "false", autocapitalize: "off", "aria-describedby": "features-name-help" });
	/** The names that ticked a box. What is said about them goes with the tick. */
	let known: (readonly [string, string])[] = [];
	list.changed(() => {
		known = known.filter(([, id]) => list.has(id));
		ticked.textContent = known.map(([n, id]) => ` ${t.known(n, featureWords(id).title)}`).join("");
	});
	const draw = () => {
		all.replaceChildren(...named.all().map((n) => h("li", {}, n, " ", h("button", { className: "plain", "aria-label": t.take(n), onclick: () => {
			named.set(named.all().filter((x) => x !== n));
			draw();
			i.focus();
		} }, "×"))));
		update();
	};
	const add = () => {
		const asked = i.value.trim().split(/[\s,]+/).filter(Boolean), good = asked.length > 0 && asked.every(packageName);
		said.textContent = good || !asked.length ? usual : t.badName;
		if (asked.length && !good) i.setAttribute("aria-invalid", "true");
		else i.removeAttribute("aria-invalid");
		if (good) {
			// What has a box in the list gets its tick there, and no second name.
			known = asked.flatMap((n) => { const id = list.tick(n); return id ? [[n, id] as const] : []; });
			named.set([...new Set([...named.all(), ...asked.filter((n) => !known.some(([k]) => k === n))])]);
			i.value = "";
			draw();
		}
		i.focus();
	};
	i.onkeydown = (e: KeyboardEvent) => {
		if (e.key !== "Enter" || e.repeat) return;
		e.preventDefault();
		add();
	};
	draw();
	return h("div", { className: "field" }, h("label", { for: "features-name" }, t.name), h("div", { className: "row" }, i, h("button", { className: "plain", id: "features-add", onclick: add }, t.add)), help, all);
}

/** What this system cannot do is said, and not hidden. */
function missing({ all, known, why }: Choice): HTMLElement[] {
	const ids = notHere(known ?? all);
	return ids.length ? [h("details", { id: "features-missing" }, h("summary", {}, t.notHere(ids.length)), h("p", { className: "quiet" }, `${why} ${names(ids)}.`))] : [];
}
