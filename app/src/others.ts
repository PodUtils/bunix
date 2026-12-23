// SPDX-License-Identifier: 0BSD
// The Linux computers of this browser, for the page of a Linux that is off
// and for the menu. Each is known by its cloth, its logo and its name. The
// address of a link says which one the page opens.

import { logo, sample } from "../../design/src/samples.ts";
import type { MachineRecord } from "./machines.ts";
import { systemWords } from "./setup/words.ts";
import { el } from "./ui.ts";
import { words } from "./words.ts";

export const nameOf = (r: MachineRecord): string => r.title || systemWords(r.system, r.system).title;

function line(r: MachineRecord): HTMLLIElement {
	const li = document.createElement("li"), what = document.createElement("div"), name = document.createElement("h3"), full = document.createElement("p"), when = document.createElement("p"), a = document.createElement("a");
	name.append(logo(r.system) ?? "", nameOf(r));
	full.className = "full-name";
	full.textContent = r.name ?? "";
	when.className = "quiet";
	when.textContent = r.setup ? words.unfinished : `${words.lastUsed} ${new Date(r.used).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`;
	what.append(name, full, when);
	a.href = `?m=${r.id}`;
	a.textContent = r.setup ? words.openUnfinished : words.openOther;
	// Out of the line, the link still says which one it opens.
	a.setAttribute("aria-label", `${a.textContent}: ${nameOf(r)}`);
	li.append(sample({ system: r.system, features: r.features ?? [], desktop: !!r.features?.includes("desktop"), name: r.title ?? "" }), what, a);
	return li;
}

/** Fill a list. The part of the page round it is there only when the list has something. */
export function fillOthers(id: "others" | "off-others", all: MachineRecord[]): void {
	el(id).hidden = !all.length;
	el(`${id}-list`).replaceChildren(...all.map(line));
}

/** The page of a Linux that is off says which one it is. */
export function fillOff(r: MachineRecord | null): void {
	el("off-name").replaceChildren(...(r ? [logo(r.system) ?? "", nameOf(r)] : []));
	el("off-full").textContent = r?.name ?? "";
}
