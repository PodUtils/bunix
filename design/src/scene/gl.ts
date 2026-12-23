// SPDX-License-Identifier: 0BSD
// What the scene takes from WebGL2, and how it gives all of it back.

import { makeMesh, SAMPLES } from "./geometry.ts";
import { floorInk, material, shadowInk, vertex } from "./shaders.ts";

const SHADOW = 1024;
/** The units of the textures: the path and the state, the crossings, the shadow, the warp, the logo. */
const UNITS = { pathMap: 0, draft: 1, heightMap: 2, endsMap: 3, logoMap: 4 };

export class Loom {
	readonly gl: WebGL2RenderingContext;
	#free: (() => void)[] = [];
	#cloth!: WebGLProgram;
	#depth!: WebGLProgram;
	#floor!: WebGLProgram;
	#target!: WebGLFramebuffer;
	#solid = 0;

	constructor(gl: WebGL2RenderingContext) {
		this.gl = gl;
		try {
			this.#build();
		} catch (e) {
			this.end();
			throw e;
		}
	}

	#own<T>(x: T | null, drop: (x: T) => void): T {
		if (!x) throw new Error("WebGL has no memory");
		this.#free.push(() => drop(x));
		return x;
	}

	#program(fragment: string, shadow = false): WebGLProgram {
		const { gl } = this, p = this.#own(gl.createProgram(), (x) => gl.deleteProgram(x));
		for (const [kind, source] of [[gl.VERTEX_SHADER, vertex(shadow)], [gl.FRAGMENT_SHADER, fragment]] as const) {
			const s = this.#own(gl.createShader(kind), (x) => gl.deleteShader(x));
			gl.shaderSource(s, source);
			gl.compileShader(s);
			gl.attachShader(p, s);
		}
		gl.linkProgram(p);
		return p;
	}

	#texture(unit: number, min: number, mag: number): WebGLTexture {
		const { gl } = this, t = this.#own(gl.createTexture(), (x) => gl.deleteTexture(x));
		gl.activeTexture(gl.TEXTURE0 + unit);
		gl.bindTexture(gl.TEXTURE_2D, t);
		for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, min], [gl.TEXTURE_MAG_FILTER, mag], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
		return t;
	}

	#build(): void {
		const { gl } = this, mesh = makeMesh();
		this.#cloth = this.#program(material);
		this.#depth = this.#program(shadowInk, true);
		this.#floor = this.#program(floorInk);
		// All three are compiled at the same time, so the wait is here.
		for (const p of [this.#cloth, this.#depth, this.#floor]) {
			if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${gl.getProgramInfoLog(p)} ${(gl.getAttachedShaders(p) ?? []).map((s) => gl.getShaderInfoLog(s)).join(" ")}`);
			gl.useProgram(p);
			for (const [name, unit] of Object.entries(UNITS)) gl.uniform1i(gl.getUniformLocation(p, name), unit);
		}
		this.#solid = mesh.solid;
		gl.bindVertexArray(this.#own(gl.createVertexArray(), (x) => gl.deleteVertexArray(x)));
		gl.bindBuffer(gl.ARRAY_BUFFER, this.#own(gl.createBuffer(), (x) => gl.deleteBuffer(x)));
		gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.#own(gl.createBuffer(), (x) => gl.deleteBuffer(x)));
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);

		this.#texture(UNITS.pathMap, gl.NEAREST, gl.NEAREST);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, SAMPLES, 2, 0, gl.RGBA, gl.FLOAT, null);
		this.#texture(UNITS.draft, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
		this.#texture(UNITS.endsMap, gl.LINEAR, gl.LINEAR);
		this.#texture(UNITS.logoMap, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(1));
		const shadow = this.#texture(UNITS.heightMap, gl.LINEAR, gl.LINEAR), depth = this.#own(gl.createRenderbuffer(), (x) => gl.deleteRenderbuffer(x));
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, SHADOW, SHADOW, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		this.#target = this.#own(gl.createFramebuffer(), (x) => gl.deleteFramebuffer(x));
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.#target);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, shadow, 0);
		gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
		gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, SHADOW, SHADOW);
		gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
		if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("no target for the shadow");
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.enable(gl.DEPTH_TEST);
		gl.clearColor(0, 0, 0, 0);
	}

	/** `pixels`: the dye of the upper thread of each crossing, and in alpha which thread it is and how it goes on. */
	thread(ends: number, picks: number, pixels: Uint8Array, warp: Uint8Array): void {
		const { gl } = this;
		gl.activeTexture(gl.TEXTURE0 + UNITS.endsMap);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, ends, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, warp);
		gl.activeTexture(gl.TEXTURE0 + UNITS.draft);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, ends, picks, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
		gl.generateMipmap(gl.TEXTURE_2D);
	}

	/** The picture on the label: white on black. */
	label(picture: HTMLCanvasElement): void {
		const { gl } = this;
		gl.activeTexture(gl.TEXTURE0 + UNITS.logoMap);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, picture);
		gl.generateMipmap(gl.TEXTURE_2D);
	}

	draw(table: Float32Array, w: number, h: number, shadow: boolean): void {
		const { gl } = this, all = gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT;
		gl.activeTexture(gl.TEXTURE0 + UNITS.pathMap);
		gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SAMPLES, 2, gl.RGBA, gl.FLOAT, table);
		if (shadow) {
			gl.bindFramebuffer(gl.FRAMEBUFFER, this.#target);
			gl.viewport(0, 0, SHADOW, SHADOW);
			gl.clear(all);
			gl.useProgram(this.#depth);
			gl.drawElements(gl.TRIANGLES, this.#solid, gl.UNSIGNED_SHORT, 0);
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		}
		gl.viewport(0, 0, w, h);
		gl.clear(all);
		gl.useProgram(this.#floor);
		gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, this.#solid * 2);
		gl.useProgram(this.#cloth);
		gl.drawElements(gl.TRIANGLES, this.#solid, gl.UNSIGNED_SHORT, 0);
	}

	/** Give back all memory, and the context itself. */
	end(): void {
		while (this.#free.length) this.#free.pop()!();
		this.gl.getExtension("WEBGL_lose_context")?.loseContext();
	}
}
