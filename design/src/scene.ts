// SPDX-License-Identifier: 0BSD
import { travel } from "./journey.ts";
import { keepEarly, SHARP } from "./keep.ts";
import type { Layer, State } from "./composition.ts";
import { exchange, type Exchange } from "./motion.ts";

interface Tile {
	layer: Layer
	bed: HTMLElement
	body: HTMLElement
	far: HTMLElement
	path: string
	motion?: Exchange
}

interface Stack {
	key: string
	node: HTMLElement
	tiles: Tile[]
}

interface Asset {
	image: HTMLImageElement
	status: "loading" | "ready" | "failed"
}

/** Everything else is a program that can be missing. */
const standard = (id: string) => /^(wall|icons|dock|clock|files|terminal|text)/.test(id);
const launcher = (id: string) => /^(dock|icons)/.exec(id)?.[0];
/** ms: a picture that is not true any more goes after this time, also when the next one is not here. */
const STALE = 150, WAIT = 600;

function element(name: string) {
	const node = document.createElement("div");
	node.className = name;
	return node;
}

export function mount(sheet: HTMLElement, options: { base: string; reduced: boolean }) {
	const slot = sheet.querySelector<HTMLElement>("#place");
	if (!slot) return null;
	const desk = element("rr-desk");
	const stage = element("rr-stage");
	desk.append(stage);
	sheet.append(desk);
	sheet.classList.add("rr-mounted");
	const sharp = matchMedia(SHARP);
	const assets = new Map<string, Asset>();
	let state: State | null = null;
	let key = "";
	let layout = "", shown = "";
	let stale: ReturnType<typeof setTimeout> | undefined;
	let current: Stack | null = null;
	let previous: Stack | null = null;
	let movingStack: Exchange | undefined;
	let disposed = false;
	let flight: ReturnType<typeof travel> | null = null;
	let width = 1, height = 1, left = 0, top = 0;
	let heading: HTMLElement | null = null;
	let dirtyFrame = 0;

	function address(l: Layer, colour: boolean) {
		const shared = /-(terminal|simple)$/.test(key) || standard(l.id) && l.id !== "wall";
		const name = shared ? "core" : encodeURIComponent(l.id);
		const density = sharp.matches ? 2 : 1;
		return `${options.base}${encodeURIComponent(key)}/${state!.theme}/${name}.${colour ? density : density === 2 ? "r2" : "r"}.webp`;
	}

	function load(path: string) {
		const existing = assets.get(path);
		if (existing) return existing;
		const image = new Image();
		const item: Asset = { image, status: "loading" };
		assets.set(path, item);
		image.decoding = "async";
		// Nothing here may take the line from the parts of Linux.
		image.fetchPriority = "low";
		image.src = path;
		keepEarly(path);
		void image.decode().then(() => settle("ready"), () => settle("failed"));
		function settle(status: Asset["status"]) {
			if (disposed || assets.get(path) !== item) return;
			item.status = status;
			update();
		}
		return item;
	}

	function face(path: string) {
		const node = element("rr-face");
		node.dataset.path = path;
		node.style.backgroundImage = `url("${path}")`;
		return node;
	}

	function position(stack: Stack) {
		const wall = stack.tiles.find(t => t.layer.id === "wall")?.layer;
		const sx = width / (wall?.w || 800);
		const sy = height / (wall?.h || 500);
		const ratio = window.devicePixelRatio || 1;
		const snap = (n: number) => Math.round(n * ratio) / ratio;
		for (const { layer: l, bed } of stack.tiles) {
			const x = snap(l.x * sx), y = snap(l.y * sy);
			Object.assign(bed.style, {
				left: `${x}px`, top: `${y}px`,
				width: `${snap((l.x + l.w) * sx) - x}px`,
				height: `${snap((l.y + l.h) * sy) - y}px`
			});
		}
	}

	function build(layers: Layer[], paths: string[]): Stack {
		const node = element("rr-stack");
		node.dataset.set = key;
		const tiles = layers.map((layer, i) => {
			const bed = element("rr-bed");
			const body = element("rr-body");
			const near = element("rr-shadow rr-near"), far = element("rr-shadow rr-far");
			bed.dataset.id = layer.id;
			bed.dataset.shape = layer.id === "wall" || layer.id.startsWith("text") ? "flat"
				: layer.id.startsWith("icons") ? "sparse" : /^(dock|clock)/.test(layer.id) ? "round" : "plate";
			body.append(face(paths[i]!));
			bed.append(near, far, body);
			node.append(bed);
			return { layer, bed, body, far, path: paths[i]! };
		});
		const stack = { key: shown, tiles, node };
		position(stack);
		return stack;
	}

	function stopTiles(stack: Stack | null) {
		for (const tile of stack?.tiles ?? []) tile.motion?.cancel();
	}

	function paint(layers: Layer[], paths: string[]) {
		shown = JSON.stringify([key, state!.theme, layers.map(place)]);
		const animate = !options.reduced && !document.hidden && !flight;
		if (current?.key !== shown) {
			movingStack?.cancel();
			const old = current;
			stopTiles(old);
			const next = build(layers, paths);
			current = next;
			if (animate && old?.tiles.length && next.tiles.length) {
				previous = old;
				movingStack = exchange(stage, old.node, next.node, null, width / 800, kept => {
					current = kept === next.node ? next : old;
					previous = null;
					movingStack = undefined;
				});
			} else {
				stage.replaceChildren(next.node);
			}
			desk.classList.toggle("rr-loaded", next.tiles.length > 0);
			return;
		}
		for (const [i, tile] of current.tiles.entries()) {
			const path = paths[i]!, layer = layers[i]!;
			if (tile.layer.id !== layer.id) {
				tile.motion?.cancel();
				Object.assign(tile, { layer, path });
				tile.bed.dataset.id = layer.id;
				tile.body.replaceChildren(face(path));
				if (animate && !movingStack) tile.bed.animate([{ opacity: .4 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
				position(current);
				continue;
			}
			if (tile.path === path) continue;
			tile.motion?.cancel();
			if (tile.path === path) continue;
			const old = tile.body.firstElementChild as HTMLElement;
			const next = face(path);
			tile.path = path;
			if (!animate || movingStack) {
				tile.body.replaceChildren(next);
			} else {
				tile.motion = exchange(tile.body, old, next, tile.far, width / 800, kept => {
					tile.path = kept.dataset.path!;
					tile.motion = undefined;
				});
			}
		}
	}

	/** The dock gets a sign more when a program is there. It is the same dock, so the windows keep their own movement. */
	const place = (l: Layer) => launcher(l.id) ? [launcher(l.id)] : [l.id, l.x, l.y, l.w, l.h];

	/** Back to the relief in the page itself. It needs no file. */
	function clear() {
		movingStack?.cancel();
		stopTiles(current);
		current = previous = null;
		stage.replaceChildren();
		desk.classList.remove("rr-loaded");
	}

	/** `late`: do not wait any longer for the pictures that are not here. */
	function update(late = false) {
		if (!state || disposed) return;
		clearTimeout(stale);
		const layers: Layer[] = [];
		let waits = false;
		const keep = new Set<string>();
		const paths: string[] = [];
		for (const l of state.layers) {
			const colour = l.colour;
			const dry = address(l, false), wet = address(l, true);
			const target = colour ? wet : dry;
			keep.add(target);
			const asset = load(target);
			if (state.pose === "making") {
				keep.add(wet);
				keep.add(dry);
				load(dry);
				if (state.first) load(wet);
			}
			const add = (path: string) => { layers.push(l); paths.push(path); };
			if (asset.status === "ready") add(target);
			// A relief says that the program is not installed.
			else if (asset.status === "failed" && colour && !standard(l.id) && state.pose !== "choose") continue;
			else if (colour && (asset.status === "failed" || assets.has(dry))) {
				keep.add(dry);
				const status = load(dry).status;
				if (status === "ready") add(dry);
				else waits ||= status === "loading";
			} else waits ||= asset.status === "loading";
		}
		const wall = !state.layers.length || layers[0]?.id === "wall";
		if (!flight && (!waits || late)) {
			if (wall) paint(layers, paths);
			else clear();
		}
		// The last picture stays for a moment, so that nothing flickers when the next one is quick.
		if (!flight && waits && !late) stale = setTimeout(update, current ? STALE : WAIT, true);
		for (const [path, item] of assets) {
			if (keep.has(path)) continue;
			assets.delete(path);
			item.image.removeAttribute("src");
		}
	}

	function set(s: State) {
		if (disposed) return;
		state = s;
		key = s.system;
		sheet.dataset.preview = key;
		sheet.dataset.rrTheme = s.theme;
		sheet.classList.toggle("rr-empty", !s.layers.length);
		const nextLayout = JSON.stringify([key, s.theme, s.layers.map(l => [l.id, l.x, l.y, l.w, l.h])]);
		if (nextLayout !== layout) requestLayout();
		layout = nextLayout;
		update();
	}

	const again = () => update();
	function online() {
		for (const [path, item] of assets) if (item.status === "failed") assets.delete(path);
		update();
	}

	function resize() {
		if (disposed || !slot) return;
		const b = sheet.getBoundingClientRect(), r = slot.getBoundingClientRect();
		const ratio = window.devicePixelRatio || 1;
		const snap = (n: number) => Math.round(n * ratio) / ratio;
		width = Math.max(1, snap(Math.min(r.width, r.height * 1.6)));
		height = Math.max(1, snap(width / 1.6));
		left = snap(r.left - b.left + (r.width - width) / 2);
		const title = heading?.getBoundingClientRect();
		const beside = matchMedia("(min-width: 60rem)").matches;
		const gap = parseFloat(getComputedStyle(document.documentElement).fontSize) * .6;
		const y = title ? (beside ? title.top : title.bottom + gap) - b.top : r.top - b.top;
		top = snap(beside ? Math.max(0, Math.min(y, b.height - height - 12)) : y);
		if (flight) {
			const bar = document.getElementById("bar")?.getBoundingClientRect().height ?? 0;
			flight.layout({ x: left, y: top, w: width, h: height }, b.width, Math.max(1, b.height - bar));
			return;
		}
		Object.assign(desk.style, { width: `${width}px`, height: `${height}px`, left: `${left}px`, top: `${top}px`, clipPath: "" });
		desk.style.setProperty("--rr-unit", `${width / 800}px`);
		if (current) position(current);
		if (previous) position(previous);
	}

	function align() {
		dirtyFrame = 0;
		if (disposed) return;
		const titles = document.querySelectorAll<HTMLElement>("main section h1");
		const visible = Array.from(titles).find(h => h.getClientRects().length > 0) ?? null;
		if (visible !== heading) {
			if (heading) observer.unobserve(heading);
			heading = visible;
			if (heading) observer.observe(heading);
		}
		resize();
	}

	function requestLayout() {
		if (!disposed && !dirtyFrame) dirtyFrame = requestAnimationFrame(align);
	}

	async function journey(enter: boolean) {
		if (disposed) return;
		flight?.cancel();
		flight = null;
		if (!enter && state && state.pose !== "asleep") set({ ...state, pose: "asleep", layers: state.layers.map(l => ({ ...l, colour: false })) });
		movingStack?.cancel();
		stopTiles(current);
		if (!current?.tiles.length) return;
		const trip = flight = travel(desk, current.tiles, enter, options.reduced || document.hidden);
		resize();
		await trip.finished();
		if (flight === trip && !enter) {
			flight = null;
			for (const { bed } of current.tiles) bed.style.transform = "";
			resize();
			update();
		}
	}

	const observer = new ResizeObserver(requestLayout);
	observer.observe(slot);
	const changes = new MutationObserver(requestLayout);
	changes.observe(document.body, { attributes: true, attributeFilter: ["data-view", "data-scene-page"] });
	const setup = document.querySelector("#setup");
	if (setup) changes.observe(setup, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-page", "hidden"] });
	window.addEventListener("online", online);
	sharp.addEventListener("change", again);
	align();
	return {
		set, resize: align,
		enter: () => journey(true), leave: () => journey(false),
		/** The end of the way into Linux, now. */
		hurry: () => flight?.cancel(),
		dispose() {
			if (disposed) return;
			disposed = true;
			window.removeEventListener("online", online);
			sharp.removeEventListener("change", again);
			clearTimeout(stale);
			observer.disconnect();
			changes.disconnect();
			cancelAnimationFrame(dirtyFrame);
			flight?.cancel();
			flight = null;
			stopTiles(current);
			stopTiles(previous);
			movingStack?.cancel();
			for (const item of assets.values()) item.image.removeAttribute("src");
			assets.clear();
			desk.remove();
			sheet.classList.remove("rr-mounted", "rr-empty");
			delete sheet.dataset.preview;
			delete sheet.dataset.rrTheme;
			current = null;
			previous = null;
			state = null;
		}
	};
}
