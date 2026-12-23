// SPDX-License-Identifier: 0BSD
// The cloth on the page: its poses, the ways between them, and when it is
// drawn. It is drawn only while something moves, and never while nobody can
// see it.

import { DYES, ENDS, over, type Cloth, type Dye } from "../draft.ts";
import { AWAKE, CAMERA, LENGTH, PICKS, projection, ROLLED, SAMPLES, WIDTH, wind, type Box, type Camera } from "./geometry.ts";
import { LOGOS } from "../logos.ts";
import { Loom } from "./gl.ts";
import { ASLEEP, LABEL, labelOf, type Look } from "./look.ts";

export interface Options {
	/** Where the cloth lies. Without it: the whole canvas. */
	place?: Element | null;
	dark?: boolean;
	/** No movement, only the ends of it. */
	still?: boolean;
	camera?: Camera;
	/** For pictures: this much of the way into Linux, 0 to 1. */
	at?: number;
	/** For pictures: a rolled cloth fills the picture too. */
	tight?: boolean;
	/** Draw also without a graphics card. Only for tests: it takes the CPU that Linux needs. */
	software?: boolean;
}

/** How long each way takes (ms). */
const WAKE = 1300, SLEEP = 1100, CHANGE = 1200, ENTER = 1500, LEAVE = 1200, WAVE = 1400;
/**
 * A PC that is late with the pictures gets half of them, and then fewer
 * pixels too. The times (ms) between two pictures say it: gl.finish() does
 * not wait in Chrome.
 */
const LATE = 24, HALF = 1000 / 30, SLOW = 48;
/** The most pixels of a picture: with four samples for each and the depth, 1.5 million take about 50 MB on the graphics card. */
const PIXELS = 1.5e6;
const clamp = (x: number) => Math.max(0, Math.min(1, x)), ease = (x: number) => x * x * (3 - 2 * x), mix = (a: number, b: number, x: number) => a + (b - a) * x;
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

interface Pull {
	out: number;
	/** 0: the view of the page; 1: straight from above, the window is full of cloth. */
	above: number;
	folds: number;
}

/** Give the crossings to the graphics card: the dye on top, and if the same thread is on top before and after it. */
function thread(loom: Loom, c: Cloth, dark: boolean): void {
	const dye = Object.fromEntries(Object.entries(DYES).map(([k, v]) => [k, rgb(v[dark ? 1 : 0])])) as Record<Dye, number[]>;
	const pixels = new Uint8Array(c.ends * c.picks * 4), warp = new Uint8Array(c.ends * 4);
	const top = (e: number, p: number) => { const q = Math.max(0, Math.min(c.picks - 1, p)); return over(c.rows[q]!.weave, Math.max(0, Math.min(c.ends - 1, e)), q); };
	for (let e = 0; e < c.ends; e++) {
		warp.set([...dye[c.warp[e]!], 255], 4 * e);
		for (let p = 0; p < c.picks; p++) {
			const up = top(e, p), before = up ? top(e, p - 1) : !top(e - 1, p), after = up ? top(e, p + 1) : !top(e + 1, p);
			pixels.set([...dye[up ? c.warp[e]! : c.rows[p]!.dye], Number(up) + 2 * Number(before) + 4 * Number(after)], 4 * (e + p * c.ends));
		}
	}
	loom.thread(c.ends, c.picks, pixels, warp);
	if (!LOGOS[c.system]) return;
	const g = Object.assign(document.createElement("canvas"), { width: 256, height: 256 }).getContext("2d", { willReadFrequently: true })!;
	// With a margin, because the edge of a texture goes on outside of it.
	g.translate(28, 28);
	g.scale(200 / 24, 200 / 24);
	g.fillStyle = "#fff";
	g.fill(new Path2D(LOGOS[c.system]!));
	loom.label(g.canvas);
}

/** Where the cloth is when it rests. */
function rest({ cloth, pose }: Look, above = 0): Pull {
	const whole = cloth.picks / PICKS, bare = pose === "making" || pose === "bare";
	return { out: pose === "asleep" ? ASLEEP : bare ? whole : Math.min(whole, AWAKE), above, folds: bare ? 0 : 1 };
}

/** All that the shaders need, in one table: the path of the cloth, and the state (shaders.ts). */
function fill(t: Float32Array, { cloth: c, pose, part, at }: Look, { out, above, folds }: Pull, o: Options, box: Box, place: Box, [x, z, wave]: readonly [number, number, number] = [.5, .5, 1]): void {
	const m = SAMPLES * 4, bad = pose === "fault" ? c.parts.find((p) => p.id === at && p.picks) ?? c.parts.find((p) => p.id === "base")! : null, roll = wind(t, out);
	t.set([
		out, roll, folds, pose === "making" ? part : pose === "bare" ? 0 : 1,
		c.ends, c.picks, Number(pose === "making" || pose === "bare"), bad ? (bad.from + .55 * bad.picks) / c.picks : -1,
		x, z, Number(!!o.dark), wave,
	], m);
	t.set([...labelOf(c), LABEL, LOGOS[c.system] && pose !== "making" && pose !== "bare" ? 1 : 0], m + 28);
	projection(t, m + 12, box, place, o.camera ?? CAMERA, above, WIDTH * c.ends / ENDS, o.tight && pose === "asleep" ? ROLLED : undefined);
}

/** Null: no WebGL2, or one that the CPU would have to draw. */
const context = (canvas: HTMLCanvasElement, software = false) => canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true, depth: true, stencil: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: !software });

/** Still pictures of cloths, all with one context that goes away after them. `margin`: free space around the cloth, for its shadow. Empty: no WebGL2 here. */
export async function pictures(looks: Look[], w: number, h: number, o: Options = {}, margin = .06, type = "image/webp", place: Box = { left: w * margin, top: h * margin, width: w * (1 - 2 * margin), height: h * (1 - 2 * margin) }): Promise<Blob[]> {
	const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h }), gl = context(canvas, o.software), out: Blob[] = [], t = new Float32Array(SAMPLES * 8);
	if (!gl) return out;
	const loom = new Loom(gl), box = { left: 0, top: 0, width: w, height: h };
	try {
		for (const look of looks) {
			thread(loom, look.cloth, !!o.dark);
			fill(t, look, { ...rest(look, o.at), ...(o.at ? { out: LENGTH - .15 } : {}) }, o, box, place);
			loom.draw(t, w, h, true);
			const b = await new Promise<Blob | null>((r) => canvas.toBlob(r, type, .86));
			if (b) out.push(b);
		}
	} finally {
		loom.end();
	}
	return out;
}

export class ClothScene {
	readonly canvas: HTMLCanvasElement;
	/** Pictures drawn so far. */
	frames = 0;
	#loom: Loom;
	#o: Options;
	#look: Look | null = null;
	#shown: Cloth | null = null;
	#table = new Float32Array(SAMPLES * 8);
	#now: Pull = { out: AWAKE, above: 0, folds: 1 };
	#from: Pull = this.#now;
	#to: Pull = this.#now;
	#start = 0;
	#ms = 0;
	/** The way goes over the rolled cloth, because the cloth changes there. */
	#swap = false;
	#touch = { x: .5, z: .6, at: -Infinity };
	#shadow = true;
	#quality = 1;
	#moves = false;
	#last = -Infinity;
	#raf = 0;
	/** The least time between two pictures. */
	#gap = 0;
	#seen = false;
	#dead = false;
	#arrived: (() => void) | null = null;
	#limit: ReturnType<typeof setTimeout> | undefined;
	#size = new ResizeObserver(() => this.#next());
	#view = new IntersectionObserver((e) => { this.#seen = e.at(-1)!.isIntersecting; this.#wake(); });

	/** Null: this browser has no WebGL2, or it failed. The still picture stays. */
	static open(canvas: HTMLCanvasElement, o: Options = {}): ClothScene | null {
		const gl = context(canvas, o.software);
		try {
			return gl && new ClothScene(canvas, new Loom(gl), o);
		} catch (e) {
			console.warn("the cloth is a still picture:", e);
			return null;
		}
	}

	private constructor(canvas: HTMLCanvasElement, loom: Loom, o: Options) {
		this.canvas = canvas;
		this.#loom = loom;
		this.#o = o;
		canvas.addEventListener("webglcontextlost", this.#lost);
		document.addEventListener("visibilitychange", this.#wake);
		this.#size.observe(canvas);
		if (o.place) this.#size.observe(o.place);
		this.#view.observe(canvas);
	}

	/** Show this. The way there is a movement, but the first picture is there at once. */
	set(look: Look): void {
		const old = this.#look, { pose } = look;
		this.#look = { ...look, part: clamp(look.part) };
		this.#shadow = true;
		if (old?.cloth === look.cloth && old.pose === pose) return this.#next();
		const swap = !!this.#shown && this.#shown !== look.cloth;
		this.#go(rest(look, this.#o.at), old ? (swap ? CHANGE : pose === "asleep" ? SLEEP : WAKE) : 0, swap);
	}

	/** The cloth comes down over the whole window. The caller then shows Linux on it. */
	enter(): Promise<void> {
		return this.#travel({ out: LENGTH - .15, above: 1, folds: 1 }, ENTER);
	}
	/** The way back: the cloth is rolled up. */
	leave(): Promise<void> {
		if (this.#look) this.#look = { ...this.#look, pose: "asleep" };
		return this.#travel({ out: ASLEEP, above: 0, folds: 1 }, LEAVE);
	}
	/** Begin at the end of enter(), for a machine that goes to sleep. */
	cover(): void {
		this.#go({ out: LENGTH - .15, above: 1, folds: 1 }, 0);
	}

	/** One wave goes through the cloth from this point: 0 to 1 across, and along what lies on the page. */
	touch(x: number, z: number): void {
		if (this.#o.still || this.#dead) return;
		this.#touch = { x: clamp(x), z: clamp(z), at: performance.now() };
		this.#next();
	}

	/** Another place or another theme. */
	change(o: Partial<Options>): void {
		if (o.place !== undefined && o.place !== this.#o.place) {
			if (this.#o.place) this.#size.unobserve(this.#o.place);
			if (o.place) this.#size.observe(o.place);
		}
		if (o.dark !== undefined && o.dark !== this.#o.dark) this.#shown = null;
		this.#o = { ...this.#o, ...o };
		this.#shadow = true;
		this.#next();
	}

	/** Give back all of it, also the context. */
	end(): void {
		if (this.#dead) return;
		this.#dead = true;
		cancelAnimationFrame(this.#raf);
		this.#size.disconnect();
		this.#view.disconnect();
		document.removeEventListener("visibilitychange", this.#wake);
		this.canvas.removeEventListener("webglcontextlost", this.#lost);
		this.#loom.end();
		this.#arrive();
	}

	readonly #lost = (): void => {
		this.end();
		this.canvas.dispatchEvent(new Event("lost"));
	};
	readonly #wake = (): void => {
		if (this.#seen && !document.hidden) return this.#next();
		cancelAnimationFrame(this.#raf);
		this.#raf = 0;
	};

	#next(): void {
		if (this.#dead || !this.#seen || document.hidden || this.#raf || !this.#look) return;
		this.#raf = requestAnimationFrame((t) => {
			this.#raf = 0;
			// A few ms too early is in time: the next chance is one picture of the screen later.
			if (t - this.#last < this.#gap - 4) return this.#next();
			this.#draw(t);
		});
	}

	#go(to: Pull, ms: number, swap = false): void {
		this.#from = this.#now;
		this.#to = to;
		this.#swap = swap;
		this.#start = performance.now();
		this.#ms = this.#o.still ? 0 : ms;
		this.#next();
	}
	#travel(to: Pull, ms: number): Promise<void> {
		this.#arrive();
		return new Promise((done) => {
			if (this.#dead || !this.#look) return done();
			this.#arrived = done;
			// In a tab that nobody sees there are no pictures, and the caller must not wait for them.
			this.#limit = setTimeout(() => this.#arrive(), ms + 1500);
			this.#go(to, ms);
		});
	}
	#arrive(): void {
		clearTimeout(this.#limit);
		this.#arrived?.();
		this.#arrived = null;
	}

	#draw(time: number): void {
		const pace = time - this.#last, look = this.#look!, q = this.#ms ? clamp((time - this.#start) / this.#ms) : 1, k = ease(q), { from, to } = { from: this.#from, to: this.#to };
		this.#last = time;
		const out = this.#swap && q < 1 ? (q < .5 ? mix(from.out, ASLEEP, ease(2 * q)) : mix(ASLEEP, to.out, ease(2 * q - 1))) : mix(from.out, to.out, k);
		const now = { out: this.#o.at === undefined ? out : mix(out, LENGTH - .15, this.#o.at), above: mix(from.above, to.above, k), folds: mix(from.folds, to.folds, k) };
		if (now.out !== this.#now.out || now.folds !== this.#now.folds) this.#shadow = true;
		this.#now = now;
		if (this.#shown !== look.cloth && (!this.#shown || !this.#swap || q >= .5)) {
			thread(this.#loom, look.cloth, !!this.#o.dark);
			this.#shown = look.cloth;
			this.#shadow = true;
		}
		const c = this.#shown!, wave = clamp((time - this.#touch.at) / WAVE), moves = q < 1 || wave < 1, { canvas } = this, box = canvas.getBoundingClientRect(), ratio = Math.min(2, devicePixelRatio || 1, Math.sqrt(PIXELS / Math.max(1, box.width * box.height))) * (moves ? this.#quality : 1);
		if (wave < 1) this.#shadow = true;

		const w = Math.max(1, Math.round(box.width * ratio)), h = Math.max(1, Math.round(box.height * ratio));
		if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
		fill(this.#table, { ...look, cloth: c }, now, this.#o, box, this.#o.place?.getBoundingClientRect() ?? box, [this.#touch.x, this.#touch.z, wave]);
		this.#loom.draw(this.#table, w, h, this.#shadow);
		this.#shadow = false;
		this.frames++;
		canvas.dataset.drawn = "";
		if (moves) {
			// The first picture of a way has no pace.
			if (this.#moves && pace > LATE && pace < 1000) {
				if (!this.#gap) this.#gap = HALF;
				else if (pace > SLOW) this.#quality = Math.max(.5, this.#quality - .125);
			}
			this.#moves = true;
			return this.#next();
		}
		this.#moves = false;
		this.#swap = false;
		this.#arrive();
	}
}
