// SPDX-License-Identifier: 0BSD
import type { Layer } from "./composition.ts";

interface Box { x: number; y: number; w: number; h: number }
interface Tile { bed: HTMLElement; layer: Layer }

function destination(l: Layer, w: number, h: number): Box {
	const scale = (l.id === "wall" ? Math.max : Math.min)(w / 800, h / 500);
	const width = l.w * scale, height = l.h * scale;
	let x = l.x * scale, y = l.y * scale;
	if (l.id === "wall") {
		x = (w - width) / 2;
		y = (h - height) / 2;
	} else if (l.id.startsWith("dock") || l.id === "clock") {
		x = l.id.startsWith("dock") ? (w - width) / 2 : w - (800 - l.x) * scale;
		y = h - (500 - l.y) * scale;
	} else if (!l.id.startsWith("icons") && !l.id.startsWith("text")) {
		x += (w - 800 * scale) * l.x / Math.max(1, 800 - l.w);
		y += (h - 500 * scale) * l.y / Math.max(1, 500 - l.h);
	}
	return { x, y, w: width, h: height };
}

export function travel(desk: HTMLElement, tiles: Tile[], enter: boolean, still: boolean) {
	const animations: Animation[] = [];
	let settled = still;
	function apply(i: number, node: HTMLElement, small: Keyframe, large: Keyframe) {
		const frames = enter ? [small, large] : [large, small];
		Object.assign(node.style, frames[1]);
		if (settled) return;
		const effect = animations[i]?.effect;
		if (effect instanceof KeyframeEffect) effect.setKeyframes(frames);
		else animations[i] = node.animate(frames, {
			duration: enter ? 1100 : 1000, easing: "cubic-bezier(.34,0,.16,1)"
		});
	}
	return {
		layout(preview: Box, w: number, h: number) {
			Object.assign(desk.style, { left: "0", top: "0", width: `${w}px`, height: `${h}px` });
			const unit = Math.min(w / 800, h / 500);
			desk.style.setProperty("--rr-unit", `${unit}px`);
			const inset = [preview.y, w - preview.x - preview.w, h - preview.y - preview.h, preview.x];
			apply(0, desk, { clipPath: `inset(${inset.map(n => `${n}px`).join(" ")})` }, { clipPath: "inset(0px)" });
			for (const [i, { layer, bed }] of tiles.entries()) {
				const b = destination(layer, w, h);
				Object.assign(bed.style, {
					left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px`, transformOrigin: "0 0"
				});
				const scale = preview.w / 800;
				const x = preview.x + layer.x * scale - b.x, y = preview.y + layer.y * scale - b.y;
				apply(i + 1, bed, { transform: `translate(${x}px,${y}px) scale(${layer.w * scale / b.w})` }, { transform: "none" });
			}
		},
		async finished() {
			await Promise.all(animations.map(a => a.finished.catch(() => {})));
			settled = true;
			for (const a of animations.splice(0)) a.cancel();
		},
		cancel() {
			settled = true;
			for (const a of animations.splice(0)) a.cancel();
		}
	};
}
