// SPDX-License-Identifier: 0BSD
import type { SceneState } from "../../app/src/scene.ts";
import { windows as programWindows } from "./programs.ts";
import photos from "../scene/photos/parts.json" with { type: "json" };

type Photo = (typeof photos)["debian-desktop"][number];
export type Layer = Photo & { colour: boolean };
export interface State {
	pose: "choose" | "making" | "ready" | "asleep" | "awake" | "problem";
	theme: "light" | "dark";
	system: string;
	/** The first parts of Linux are here, so the colour of what comes next may be loaded. */
	first: boolean;
	layers: Layer[];
}

const sets: Record<string, Photo[]> = photos;
function pose(s: SceneState): State["pose"] {
	if (s.life === "failed") return "problem";
	if (s.page === "ready") return "ready";
	if (s.life === "making") return "making";
	if (s.life === "none") return "choose";
	if (s.life === "awake") return "awake";
	return "asleep";
}

function downloaded(s: SceneState): number {
	if (["starting", "settings", "features", "checking", "saving", "reopening"].includes(s.step ?? "")) return 1;
	let bytes = 0, have = 0;
	for (const [role, size] of Object.entries(s.share)) {
		if (!(size > 0)) continue;
		bytes += size;
		have += size * Math.max(0, Math.min(1, s.parts[role] ?? 0));
	}
	return bytes ? have / bytes : 0;
}

export function composition(s: SceneState, theme: State["theme"]): State {
	const show = pose(s), system = s.system ?? "debian";
	const features = show === "ready" ? s.done : s.system ? s.features : ["desktop"];
	const desktop = features.includes("desktop") && !!sets[`${system}-desktop`];
	let key = `${system}-${desktop ? "desktop" : "terminal"}`;
	const parts = sets[key] ?? [];
	const by = new Map(parts.map(p => [p.id, p]));
	const selected = programWindows(features, id => by.has(id));
	let base = parts;
	if (desktop) {
		base = parts.filter(p => ["wall", "icons", "dock", "clock"].includes(p.id));
		const front = selected.length ? selected.map(([id]) => id) : ["terminal"];
		const windows = ["files", ...front];
		for (const [i, id] of windows.entries()) {
			const photo = by.get(id)!;
			const t = i / (windows.length - 1);
			base.push({ ...photo, x: Math.round(104 + t * (792 - photo.w - 104)),
				y: Math.round(26 + t * (434 - photo.h - 26)) });
		}
	} else if (!parts.length && system === "debian") {
		// The terminal in this atlas is a session on the same system.
		const terminal = sets["debian-desktop"]!.find(p => p.id === "terminal")!;
		key = "debian-desktop";
		base = [{ ...terminal, x: (800 - terminal.w) / 2, y: (500 - terminal.h) / 2 }];
	}
	const bytes = downloaded(s), count = base.length - selected.length;
	const layers = base.map((photo, i) => {
		const program = selected.find(([id]) => photo.id === id);
		const installed = program ? program[1].some(f => s.done.includes(f)) : bytes >= (i + 1) / count;
		const colour = show === "making" || show === "problem" ? installed : show !== "asleep";
		return { ...photo, colour };
	});
	return { system: key, pose: show, theme, first: bytes >= .2, layers };
}
