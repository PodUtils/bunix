// SPDX-License-Identifier: 0BSD
// Draws the changed parts of the guest's picture on a canvas: with WebGL2
// when the browser has it on a real GPU, else with a 2D canvas. A lost WebGL
// context changes to a new canvas, so the owner gives a place for it.

import type { Rect, Screen } from "./protocol.ts";

export interface Painter {
	readonly kind: "webgl2" | "2d";
	readonly canvas: HTMLCanvasElement;
	/** Another picture, or the same one after a loss: draw all of it. */
	screen(s: Screen): void;
	/** Draw one part from `pixels` at the byte `offset`, with `stride` bytes for each row. */
	draw(r: Rect, pixels: Uint8Array, offset: number, stride: number): void;
	close(): void;
}

const VERTEX = `#version 300 es
out vec2 at;
void main() {
	vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1);
	at = vec2(p.x, 1.0 - p.y);
	gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
/** The bytes are B, G, R, X, and the texture is RGBA. */
const FRAGMENT = `#version 300 es
precision mediump float;
uniform sampler2D picture;
in vec2 at;
out vec4 colour;
void main() { colour = vec4(texture(picture, at).bgr, 1.0); }`;

/** Renderers that compute on the CPU. The 2D canvas needs less work there. */
const SOFTWARE = /swiftshader|llvmpipe|software|basic render/i;

class GlPainter implements Painter {
	readonly kind = "webgl2";
	readonly canvas: HTMLCanvasElement;
	#gl: WebGL2RenderingContext;
	#width = 0;
	#height = 0;

	constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
		this.canvas = canvas;
		this.#gl = gl;
		const program = gl.createProgram()!;
		for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
			const s = gl.createShader(type)!;
			gl.shaderSource(s, text);
			gl.compileShader(s);
			gl.attachShader(program, s);
		}
		gl.linkProgram(program);
		gl.useProgram(program);
		gl.bindVertexArray(gl.createVertexArray());
		gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
		for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
		gl.enable(gl.SCISSOR_TEST);
	}

	screen(s: Screen): void {
		const gl = this.#gl;
		this.canvas.width = this.#width = s.width;
		this.canvas.height = this.#height = s.height;
		gl.viewport(0, 0, s.width, s.height);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, s.width, s.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
	}

	draw(r: Rect, pixels: Uint8Array, offset: number, stride: number): void {
		const gl = this.#gl;
		gl.pixelStorei(gl.UNPACK_ROW_LENGTH, stride / 4);
		gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x, r.y, r.width, r.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels, offset);
		gl.scissor(r.x, this.#height - r.y - r.height, r.width, r.height);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
	}

	close(): void {
		this.#gl.getExtension("WEBGL_lose_context")?.loseContext();
	}
}

class PlainPainter implements Painter {
	readonly kind = "2d";
	readonly canvas: HTMLCanvasElement;
	#ctx: CanvasRenderingContext2D;

	constructor(canvas: HTMLCanvasElement) {
		this.canvas = canvas;
		this.#ctx = canvas.getContext("2d", { alpha: false, desynchronized: true })!;
	}

	screen(s: Screen): void {
		this.canvas.width = s.width;
		this.canvas.height = s.height;
	}

	draw(r: Rect, pixels: Uint8Array, offset: number, stride: number): void {
		const image = this.#ctx.createImageData(r.width, r.height), out = new Uint32Array(image.data.buffer);
		const whole = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength >> 2);
		for (let y = 0, o = 0; y < r.height; y++) {
			for (let i = (offset + y * stride) >> 2, end = i + r.width; i < end; i++, o++) {
				const p = whole[i]!;
				out[o] = 0xff000000 | (p & 0xff00) | ((p & 0xff) << 16) | ((p >>> 16) & 0xff);
			}
		}
		this.#ctx.putImageData(image, r.x, r.y);
	}

	close(): void {}
}

/**
 * A painter with a new canvas. `lost` is called when its context is gone: the
 * owner then makes another painter, and after two losses a plain one.
 */
export function makePainter(want: "auto" | "webgl2" | "2d", lost: () => void): Painter {
	const canvas = document.createElement("canvas");
	if (want !== "2d") {
		// A software renderer is refused here when the browser says so.
		const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, desynchronized: true, failIfMajorPerformanceCaveat: want === "auto" });
		if (gl) {
			const info = gl.getExtension("WEBGL_debug_renderer_info");
			const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
			if (want === "webgl2" || !SOFTWARE.test(name)) {
				canvas.addEventListener("webglcontextlost", lost, { once: true });
				return new GlPainter(canvas, gl);
			}
			return new PlainPainter(document.createElement("canvas"));
		}
	}
	return new PlainPainter(want === "2d" ? canvas : document.createElement("canvas"));
}

/** Fewer drawing calls: parts that touch become one, when that adds little. */
export function merge(rects: Rect[]): Rect[] {
	const out: Rect[] = [];
	for (const r of rects) {
		const l = out.at(-1);
		if (l) {
			const x = Math.min(l.x, r.x), y = Math.min(l.y, r.y), w = Math.max(l.x + l.width, r.x + r.width) - x, h = Math.max(l.y + l.height, r.y + r.height) - y;
			if (w * h <= 1.3 * (l.width * l.height + r.width * r.height)) {
				out[out.length - 1] = { x, y, width: w, height: h };
				continue;
			}
		}
		out.push(r);
	}
	return out;
}
