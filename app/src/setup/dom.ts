// SPDX-License-Identifier: 0BSD
// Makes elements. All text goes in as text, never as HTML.

type Child = Node | string | null | false | undefined;
type Props = Record<string, unknown>;

/** `on...` and known names are properties; the rest are attributes. False and null leave an attribute out. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
	const e = document.createElement(tag);
	for (const [k, v] of Object.entries(props)) {
		if (v === null || v === undefined || v === false) continue;
		if (k.startsWith("on") || k === "value" || k === "checked" || k === "className") (e as unknown as Props)[k] = v;
		else e.setAttribute(k, v === true ? "" : String(v));
	}
	e.append(...children.flat().filter((c): c is Node | string => c !== null && c !== false && c !== undefined));
	return e;
}

/** An element of SVG, for the small pictures. */
export function svg(tag: string, props: Record<string, string | number> = {}, ...children: Element[]): SVGElement {
	const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
	for (const [k, v] of Object.entries(props)) e.setAttribute(k, String(v));
	e.append(...children);
	return e;
}

export function select(id: string, all: { value: string; text: string }[], value: string, onchange: (v: string) => void): HTMLSelectElement {
	const s = h("select", { id }, all.map((o) => h("option", { value: o.value }, o.text)));
	s.value = value;
	s.onchange = () => onchange(s.value);
	return s;
}
