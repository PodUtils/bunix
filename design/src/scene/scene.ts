// SPDX-License-Identifier: 0BSD
// The cloth on the page: its poses, the ways between them, and when it is
// drawn. It is drawn only while something moves, and never while nobody can
// see it.

import { DYES, ENDS, over, type Cloth, type Dye, type PartId } from "../draft.ts";
import { AWAKE, CAMERA, LENGTH, PICKS, projection, SAMPLES, WIDTH, wind, type Camera } from "./geometry.ts";
import { Loom } from "./gl.ts";

/**
 * What the cloth shows. "preview": the cloth that a person would get;
 * "bare": the warp alone; "making": it grows with `part`; "fault": some rows
 * of the part `at` are missing, and a thread is loose.
 */
export type Pose = "preview" | "bare" | "making" | "awake" | "asleep" | "fault";
export interface Look {
	cloth: Cloth;
	pose: Pose;
	/** How much is woven, 0 to 1. */
	part: number;
	/** The part with the fault. */
	at?: PartId;
}
export interface Options {
	/** Where the cloth lies. Without it: the whole canvas. */
	place?: Element | null;
	dark?: boolean;
	/** No movement, only the ends of it. */
	still?: boolean;
	camera?: Camera;
	/** For pictures: this much of the way into Linux, 0 to 1. */
	at?: number;
}

/** What hangs out when the cloth is rolled up. */
const ASLEEP = 1.64;
/** How long each way takes (ms), and the time between two pictures. */
const WAKE = 1300, SLEEP = 1100, CHANGE = 1200, ENTER = 1500, LEAVE = 1200, WAVE = 1400, FRAME = 1000 / 30;
/** Above this time for a picture (ms), the next one has fewer pixels. */
const SLOW = 24;
const clamp = (x: number) => Math.max(0, Math.min(1, x)), ease = (x: number) => x * x * (3 - 2 * x), mix = (a: number, b: number, x: number) => a + (b - a) * x;
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

interface Pull {
	out: number;
	/** 0: the view of the page; 1: straight from above, the window is full of cloth. */
	above: number;
	folds: number;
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
	#last = -Infinity;
	#raf = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#seen = false;
	#dead = false;
	#arrived: (() => void) | null = null;
	#size = new ResizeObserver(() => this.#next());
	#view = new IntersectionObserver((e) => { this.#seen = e.at(-1)!.isIntersecting; this.#wake(); });

	/** Null: this browser has no WebGL2, or it failed. The still picture stays. */
	static open(canvas: HTMLCanvasElement, o: Options = {}): ClothScene | null {
		const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true, depth: true, stencil: false, powerPreference: "low-power" });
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
		const old = this.#look, whole = look.cloth.picks / PICKS, { pose } = look;
		this.#look = { ...look, part: clamp(look.part) };
		this.#shadow = true;
		if (old?.cloth === look.cloth && old.pose === pose) return this.#next();
		const bare = pose === "making" || pose === "bare", swap = !!this.#shown && this.#shown !== look.cloth;
		this.#go({ out: pose === "asleep" ? ASLEEP : bare ? whole : Math.min(whole, AWAKE), above: this.#o.at ?? 0, folds: bare ? 0 : 1 }, old ? (swap ? CHANGE : pose === "asleep" ? SLEEP : WAKE) : 0, swap);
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
		clearTimeout(this.#timer);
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
		clearTimeout(this.#timer);
		this.#raf = 0;
		this.#timer = undefined;
	};

	#next(): void {
		if (this.#dead || !this.#seen || document.hidden || this.#raf || this.#timer !== undefined || !this.#look) return;
		this.#raf = requestAnimationFrame((t) => {
			this.#raf = 0;
			const wait = FRAME - (t - this.#last);
			if (wait < 1) return this.#draw(t);
			this.#timer = setTimeout(() => { this.#timer = undefined; this.#next(); }, wait);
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
			setTimeout(() => this.#arrive(), ms + 1500);
			this.#go(to, ms);
		});
	}
	#arrive(): void {
		this.#arrived?.();
		this.#arrived = null;
	}

	/** Give the crossings to the graphics card: the dye on top, and if the same thread is on top before and after it. */
	#thread(c: Cloth): void {
		const dye = Object.fromEntries(Object.entries(DYES).map(([k, v]) => [k, rgb(v[this.#o.dark ? 1 : 0])])) as Record<Dye, number[]>;
		const pixels = new Uint8Array(c.ends * c.picks * 4), warp = new Uint8Array(c.ends * 4);
		const top = (e: number, p: number) => { const q = Math.max(0, Math.min(c.picks - 1, p)); return over(c.rows[q]!.weave, Math.max(0, Math.min(c.ends - 1, e)), q); };
		for (let e = 0; e < c.ends; e++) {
			warp.set([...dye[c.warp[e]!], 255], 4 * e);
			for (let p = 0; p < c.picks; p++) {
				const up = top(e, p), before = up ? top(e, p - 1) : !top(e - 1, p), after = up ? top(e, p + 1) : !top(e + 1, p);
				pixels.set([...dye[up ? c.warp[e]! : c.rows[p]!.dye], Number(up) + 2 * Number(before) + 4 * Number(after)], 4 * (e + p * c.ends));
			}
		}
		this.#loom.thread(c.ends, c.picks, pixels, warp);
		this.#shown = c;
		this.#shadow = true;
	}

	#draw(time: number): void {
		const began = performance.now(), look = this.#look!, q = this.#ms ? clamp((time - this.#start) / this.#ms) : 1, k = ease(q), { from, to } = { from: this.#from, to: this.#to };
		this.#last = time;
		const out = this.#swap && q < 1 ? (q < .5 ? mix(from.out, ASLEEP, ease(2 * q)) : mix(ASLEEP, to.out, ease(2 * q - 1))) : mix(from.out, to.out, k);
		const now = { out: this.#o.at === undefined ? out : mix(out, LENGTH - .15, this.#o.at), above: mix(from.above, to.above, k), folds: mix(from.folds, to.folds, k) };
		if (now.out !== this.#now.out || now.folds !== this.#now.folds) this.#shadow = true;
		this.#now = now;
		if (this.#shown !== look.cloth && (!this.#shown || !this.#swap || q >= .5)) this.#thread(look.cloth);
		const c = this.#shown!, wave = clamp((time - this.#touch.at) / WAVE), moves = q < 1 || wave < 1, ratio = Math.min(2, devicePixelRatio || 1) * (moves ? this.#quality : 1);
		if (wave < 1) this.#shadow = true;

		const { canvas } = this, box = canvas.getBoundingClientRect(), w = Math.max(1, Math.round(box.width * ratio)), h = Math.max(1, Math.round(box.height * ratio));
		if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
		const t = this.#table, m = SAMPLES * 4, bare = look.pose === "making" || look.pose === "bare", bad = look.pose === "fault" ? c.parts.find((p) => p.id === look.at && p.picks) ?? c.parts.find((p) => p.id === "base") : null;
		const roll = wind(t, now.out);
		t.set([
			now.out, roll, now.folds, look.pose === "making" ? look.part : look.pose === "bare" ? 0 : 1,
			c.ends, c.picks, Number(bare), bad ? (bad.from + .55 * bad.picks) / c.picks : -1,
			this.#touch.x, this.#touch.z, Number(!!this.#o.dark), wave,
		], m);
		projection(t, m + 12, box, this.#o.place?.getBoundingClientRect() ?? box, this.#o.camera ?? CAMERA, now.above, WIDTH * c.ends / ENDS);
		this.#loom.draw(t, w, h, this.#shadow);
		this.#shadow = false;
		this.frames++;
		canvas.dataset.drawn = "";
		if (moves) {
			// The time of the graphics card counts too.
			if (this.#quality > .5) {
				this.#loom.gl.finish();
				if (performance.now() - began > SLOW) this.#quality = Math.max(.5, this.#quality - .25);
			}
			return this.#next();
		}
		this.#swap = false;
		this.#arrive();
	}
}
