// SPDX-License-Identifier: 0BSD
// The design as a page that one can click through: the true pages of setup
// with a made-up release, and an installation that only counts. No Linux
// runs here, and the page says so.
//
//   ?theme=light|dark   ?motion=0   ?system=ID   ?features=a,b   ?name=TEXT
//   ?view=PAGE          a page of setup, or home, machine, steps, problem, off
//   ?life=awake|asleep|making|failed   with view=home or problem
//   ?p=0.42             the installation stands still here; 1 is its end
//   ?enter=0.6          this much of the way into Linux, as a still picture
//   ?flat               as in a browser without WebGL
//   ?software           the moving cloth also without a graphics card, for tests

import type { Release } from "../../app/src/release.ts";
import { scene, type Life } from "../../app/src/scene.ts";
import type { MachineRecord } from "../../app/src/machines.ts";
import { fillOff, fillOthers } from "../../app/src/others.ts";
import { PAGES, type Page } from "../../app/src/setup/frame.ts";
import { Progress } from "../../app/src/setup/progress.ts";
import type { Recipe } from "../../app/src/setup/recipe.ts";
import { Wizard } from "../../app/src/setup/wizard.ts";
import { dialog, el, show, type View } from "../../app/src/ui.ts";
import { words } from "../../app/src/words.ts";
import { clothOf, type ClothOf } from "../src/draft.ts";
import { barHem, logo, tabIcon } from "../src/samples.ts";
import type { Look } from "../src/scene/look.ts";
import { pictures } from "../src/scene/scene.ts";
import { Stage } from "../src/stage.ts";
import { isDark } from "../src/theme.ts";
import { pc, release, showTerminal } from "./made-up.ts";

const q = new URLSearchParams(location.search), root = document.documentElement;
if (q.has("theme")) root.dataset.theme = q.get("theme")!;
if (q.has("motion")) root.dataset.motion = q.get("motion")!;
/** The name of a machine in the files and in the release. */
const full = ({ system, features, desktop }: ClothOf) => `bunix-${system}-${{ debian: "13.8", ubuntu: "26.04", arch: "2026.12", alpine: "3.25" }[system ?? ""]}-${desktop === false || !features?.includes("desktop") ? "terminal" : "desktop"}`;
const names: Record<string, string> = { debian: "Debian", ubuntu: "Ubuntu", arch: "Arch Linux", alpine: "Alpine Linux" };
let stage: Stage | null = null, machine: ClothOf & { system: string } = { system: q.get("system") ?? "debian", features: q.get("features")?.split(",").filter(Boolean) ?? ["desktop", "browser"], name: q.get("name") ?? "Writing desk" };

const tell = (life: Life) => scene.tell({ system: machine.system, features: [...machine.features ?? []], title: machine.name ?? null, life, page: null, trouble: null, part: 1, parts: life === "failed" ? { layer: .4 } : {} });

// --- Linux, as a picture of it --------------------------------------------------------

function look(): void {
	document.documentElement.style.setProperty("--hem", barHem(machine));
	document.querySelector<HTMLLinkElement>("link[rel=icon]")!.href = tabIcon(machine);
	document.title = `${machine.name} - bunix`;
	el("s-mem").textContent = "Memory: 212 MB";
	el("s-disk").textContent = "Drive: 1.9 GB";
	el("s-net").textContent = "Internet: on";
	showTerminal(el("term"), machine);
}
async function openLinux(): Promise<void> {
	tell("awake");
	await stage?.cover();
	look();
	show("machine");
	stage?.away();
}
async function sleep(): Promise<void> {
	tell("asleep");
	home();
	await stage?.back();
}

// --- several machines -----------------------------------------------------------------

function home(): void {
	const others: (ClothOf & { system: string; line: string; does: string })[] = [
		{ system: "ubuntu", features: ["desktop", "browser", "python"], name: "Study room", line: "Saved yesterday at 09:10, 2.1 GB on this PC", does: "Wake Linux" },
		{ system: "alpine", desktop: false, features: ["ssh"], name: "Pocket Linux", line: "Saved Monday at 18:45, 180 MB on this PC", does: "Wake Linux" },
		{ system: "arch", features: ["desktop", "code"], name: "Workshop", line: "Setup stopped at 61 percent, 146 MB on this PC", does: "Continue" },
	];
	const rest = others.filter((o) => o.system !== machine.system);
	el("home-what").textContent = `${names[machine.system]}${machine.features?.includes("desktop") ? " with a desktop" : ""}, ${scene.now.life === "awake" ? "awake" : "asleep"}`;
	el("home-name").replaceChildren(logo(machine.system) ?? "", machine.name ?? "");
	el("home-full").textContent = full(machine);
	el("home-when").textContent = "Saved today at 14:20, 1.9 GB on this PC";
	el("home-wake").textContent = scene.now.life === "awake" ? "Open Linux" : "Wake Linux";
	el("home-list").replaceChildren(...rest.map((o) => {
		const li = document.createElement("li"), t = document.createElement("h2"), p = document.createElement("p"), b = document.createElement("button");
		t.append(logo(o.system) ?? "", o.name ?? "", Object.assign(document.createElement("span"), { className: "full-name", textContent: full(o) }));
		p.textContent = o.line;
		p.className = "quiet";
		b.textContent = o.does;
		b.className = "plain";
		b.onclick = () => { machine = o; tell("asleep"); home(); };
		const i = document.createElement("img");
		i.alt = "";
		li.append(i, t, p, b);
		return li;
	}));
	void pictures(rest.map((o): Look => ({ cloth: clothOf(o), pose: o.does === "Continue" ? "making" : "asleep", part: .61 })), 408, 220, { dark: isDark(), tight: true, software: q.has("software") }).then((all) => [...el("home-list").querySelectorAll("img")].forEach((i, n) => { if (all[n]) i.src = URL.createObjectURL(all[n]); }));
	document.title = "bunix";
	show("home" as View);
}

// --- setup ----------------------------------------------------------------------------

const STEPS = [["loading", .62], ["starting", .74], ["settings", .8], ["features", .92], ["checking", .96], ["saving", 1]] as const;
function install(r: Release, recipe: Recipe, quick: boolean, stopAt: number | null): void {
	const p = new Progress(el("setup"), r, { recipe, quick }, () => location.assign(location.pathname)), all = 2.78e8;
	machine = { system: recipe.system, features: recipe.features, name: recipe.settings.title.trim() || names[recipe.system] };
	p.show();
	const at = (part: number) => {
		const i = Math.max(0, STEPS.findIndex(([, end]) => part < end)), [step] = STEPS[part >= 1 ? 5 : i]!;
		p.state(step);
		if (step === "loading") p.bytes(all * part / .62, all, 3.1e6 * (1 + .25 * Math.sin(part * 60)));
		if (step === "features") p.feature("browser", 1, 1);
		p.total(part, 320 * (1 - part));
		if (part < 1) return;
		p.ready(`bunix-${recipe.system}-desktop`, recipe.features, [], [], () => void openLinux());
		scene.tell({ life: "awake", title: machine.name ?? null });
	};
	if (stopAt !== null) return at(stopAt);
	let part = 0;
	const tick = () => {
		// A line is never even.
		part = Math.min(1, part + .0052 * (.35 + 1.3 * Math.random()));
		at(part);
		if (part < 1) setTimeout(tick, 200);
	};
	at(0);
	setTimeout(tick, 400);
}
function setup(page: Page): void {
	const w = new Wizard(el("setup"), release, pc, { openSaved: () => home(), remember() {}, async install(recipe, quick) { w.close(); install(release, recipe, quick, null); } });
	scene.tell({ life: "none" });
	if (q.has("system")) w.set({ system: machine.system });
	if (q.has("features")) w.set({ features: [...machine.features ?? []] });
	if (q.has("name")) w.setting({ title: machine.name ?? "" });
	show("setup");
	if (page === "progress" || page === "ready") return install(release, w.recipe, false, page === "ready" ? 1 : Number(q.get("p") ?? 0));
	w.go(page);
}

// --- the page -------------------------------------------------------------------------

el("home-wake").onclick = () => void openLinux();
el("home-new").onclick = () => setup("welcome");
el("m-off").onclick = () => void sleep();
el("m-more").onclick = () => { el("more-about").textContent = `${names[machine.system]}, 1 GB of memory at most`; dialog("d-more").showModal(); };
el("again").onclick = () => setup("welcome");
el("demo-theme").onclick = () => { root.dataset.theme = isDark() ? "light" : "dark"; stage?.theme(); };
addEventListener("keydown", (e) => { if (document.body.dataset.view === "home" && scene.now.life === "asleep" && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) void openLinux(); });

const view = q.get("view") ?? "welcome", life = q.get("life") as Life | null;
if (view === "home") { tell(life ?? "asleep"); home(); }
else if (view === "off") {
	const record = (o: typeof machine, id: string, more = {}) => ({ id, system: o.system, name: full(o), title: o.name ?? "", features: o.features ?? [], used: Date.now() - 9e7, ...more }) as unknown as MachineRecord;
	tell("off");
	el("off-text").textContent = words.off;
	fillOff(record(machine, "0"));
	fillOthers("off-others", rest.map((o, i) => record(o, `${i + 1}`, o.does === "Continue" ? { setup: {} } : {})));
	show("off");
} else if (view === "machine") { tell("awake"); look(); show("machine"); }
else if (view === "problem") {
	tell(life ?? "failed");
	el("problem-list").innerHTML = "<p>This browser is too old. Linux needs Chrome, Edge or Brave of 2025 or later.</p><ol><li>Open the settings of the browser and look for an update.</li><li>Start the browser again, and open this page.</li></ol>";
	el("problem-log").textContent = "Chrome 121.0, no JSPI";
	show("problem");
} else setup((PAGES as readonly string[]).includes(view) ? view as Page : "welcome");

const begin = () => {
	if (view === "machine") return;
	stage = new Stage(scene, { ...(q.has("enter") ? { at: Number(q.get("enter")) } : {}), flat: q.has("flat"), software: q.has("software") });
	Object.assign(globalThis, { stage });
};
if (q.get("motion") === "0") begin();
else requestIdleCallback(begin, { timeout: 700 });
