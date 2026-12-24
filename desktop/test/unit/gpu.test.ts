// SPDX-License-Identifier: 0BSD
// The 2D GPU of the patched SDK (sdk/patches/0002): what a snapshot keeps, and
// which part of the screen a flush names. OUT is the directory with sdk/.

import assert from "node:assert/strict";
import { test } from "node:test";

type Rect = { x: number; y: number; width: number; height: number };
const { VirtioGpu, GPU_CMD } = await import(`${process.env.OUT ?? new URL("../../../app/.work", import.meta.url).pathname}/sdk/js/core/virtio-gpu.ts`);
const HDR = 24, W = 8, H = 4, SCREEN = 0x1000, POINTER = 0x2000;

/** A device with a queue that gives it one command at a time. */
function device(memory = new WebAssembly.Memory({ initial: 1 })) {
	const flushes: Rect[] = [], cursors: unknown[] = [], want = { width: 1280, height: 720, dpi: 96 };
	const gpu = new VirtioGpu({ memory: () => memory, display: { wantedSize: () => ({ ...want }), setScanout() {} }, onFlush: (r: Rect) => flushes.push(r) });
	gpu.onCursor = (c: unknown) => cursors.push(c);
	const send = (index: number, type: number, ...words: number[]) => {
		const b = new Uint8Array(HDR + words.length * 4), dv = new DataView(b.buffer);
		dv.setUint32(0, type, true);
		words.forEach((w, i) => dv.setUint32(HDR + i * 4, w, true));
		let left = true;
		gpu.notify({ index, pop: () => (left ? ((left = false), { readable: [], writable: [], inLen: 4096, outLen: b.length }) : null), read: () => b, write: () => HDR, push() {} });
	};
	return { gpu, memory, flushes, cursors, want, ctrl: (type: number, ...w: number[]) => send(0, type, ...w), cursor: (...w: number[]) => send(1, GPU_CMD.UPDATE_CURSOR, ...w) };
}

const fill = (m: WebAssembly.Memory, at: number, v: number, words = W * H) => new Uint32Array(m.buffer, at, words).fill(v);

function withScreen(rect: Rect) {
	const d = device();
	fill(d.memory, SCREEN, 0x111111);
	fill(d.memory, POINTER, 0x80ff0000);
	for (const [id, at] of [[1, SCREEN], [2, POINTER]] as const) {
		d.ctrl(GPU_CMD.RESOURCE_CREATE_2D, id, 1, W, H);
		d.ctrl(GPU_CMD.RESOURCE_ATTACH_BACKING, id, 1, at, 0, W * H * 4, 0);
	}
	d.ctrl(GPU_CMD.SET_SCANOUT, rect.x, rect.y, rect.width, rect.height, 0, 1);
	assert.equal(d.gpu.stats.errors, 0);
	return d;
}

test("a restored device has the picture, and the pointer with its hot spot, before the guest runs", () => {
	const a = withScreen({ x: 0, y: 0, width: W, height: H });
	a.cursor(0, 0, 0, 0, 2, 3, 1, 0);
	assert.equal(a.cursors.length, 1);
	const state = JSON.parse(JSON.stringify(a.gpu.saveState())), b = device(a.memory);
	b.gpu.restoreState(state);
	assert.deepEqual({ ...b.gpu.cursor, pixels: [...b.gpu.cursor.pixels] }, { ...a.gpu.cursor, pixels: [...a.gpu.cursor.pixels] });
	assert.deepEqual([b.gpu.cursor.hotX, b.gpu.cursor.hotY, b.gpu.cursor.pixels[3]], [3, 1, 0x80]);
	assert.deepEqual([...b.gpu.scanoutPixels().pixels], [...a.gpu.scanoutPixels().pixels]);
});

test("a hidden pointer stays hidden, and a snapshot from before this field is good", () => {
	const a = withScreen({ x: 0, y: 0, width: W, height: H });
	a.cursor(0, 0, 0, 0, 2, 3, 1, 0);
	a.cursor(0, 0, 0, 0, 0, 0, 0, 0);
	const state = a.gpu.saveState(), b = device(a.memory);
	b.gpu.restoreState(state);
	assert.equal(b.gpu.cursor, null);
	delete state.cursor;
	b.gpu.restoreState(state);
	assert.equal(b.gpu.cursor, null);
});

test("a flush names the part of the screen, also when the screen is a part of the resource", () => {
	const d = withScreen({ x: 2, y: 1, width: 4, height: 2 });
	const flush = (x: number, y: number, w: number, h: number) => {
		d.flushes.length = 0;
		d.ctrl(GPU_CMD.RESOURCE_FLUSH, x, y, w, h, 1, 0);
		return d.flushes;
	};
	assert.deepEqual(flush(2, 1, 1, 1), [{ x: 0, y: 0, width: 1, height: 1 }]);
	assert.deepEqual(flush(5, 0, 3, 4), [{ x: 3, y: 0, width: 1, height: 2 }]);
	assert.deepEqual(flush(0, 0, 2, 4), []);
	assert.deepEqual(flush(0, 0, W, H), [{ x: 0, y: 0, width: 4, height: 2 }]);
});

test("sizes that a guest names have a limit", () => {
	const d = device(), show = (id: number, w: number, h: number) => {
		d.ctrl(GPU_CMD.RESOURCE_CREATE_2D, id, 1, w, h);
		const before = d.gpu.stats.errors;
		d.ctrl(GPU_CMD.SET_SCANOUT, 0, 0, w, h, 0, id);
		return d.gpu.stats.errors === before;
	};
	assert.equal(show(1, 3840, 2160), true);
	assert.equal(show(2, 30_000, 30_000), false);
	assert.deepEqual([d.gpu.scanoutPixels().width, d.gpu.scanoutPixels().height], [3840, 2160], "the last good picture stays");
	let shown = 1;
	for (let id = 3; id < 40; id++) if (show(id, 3840, 2160)) shown++;
	assert.equal(shown, 8, "all pictures together");
	d.ctrl(GPU_CMD.RESOURCE_CREATE_2D, 90, 1, 4000, 4000);
	d.ctrl(GPU_CMD.RESOURCE_ATTACH_BACKING, 90, 1, SCREEN, 0, 4096, 0);
	d.cursor(0, 0, 0, 0, 90, 0, 0, 0);
	assert.equal(d.gpu.cursor, null);
});

test("a size that changes while Linux reads the last one is told again", () => {
	const d = device();
	let irqs = 0;
	d.gpu.configNotifier = () => irqs++;
	const events = () => new DataView(d.gpu.config().buffer).getUint32(0, true);
	/** What the driver does for an event (virtio_gpu_config_changed_work_func). */
	const driver = (between = () => {}) => {
		if (!(events() & 1)) return;
		d.ctrl(GPU_CMD.GET_EDID, 0, 0);
		between();
		d.ctrl(GPU_CMD.GET_DISPLAY_INFO);
		d.gpu.configWrite(4, Uint8Array.of(1, 0, 0, 0));
	};
	const size = (width: number) => {
		d.want.width = width;
		d.gpu.displayChanged();
	};
	// As after a restore, when the driver knows no size of this device.
	d.gpu.displayChanged(true);
	driver(() => size(1366));
	assert.equal(events(), 1, "the modes are from the old EDID");
	driver();
	assert.equal(events(), 0);
	assert.equal(irqs, 3, "the restore, the change, and once more after the driver had cleared the event");
	size(1400);
	driver(() => size(1500));
	driver(() => size(1600));
	driver();
	assert.equal(events(), 0);
	assert.equal(d.gpu.displaySize.width, 1600);
});

test("a snapshot keeps the size that the guest knows", () => {
	const d = device();
	d.want.width = 1500;
	d.ctrl(GPU_CMD.GET_DISPLAY_INFO);
	assert.equal(d.gpu.saveState().size.width, 1500);
});

test("a display for each program: its size, its part of the picture, its pointer, and all of it after a restore", () => {
	const memory = new WebAssembly.Memory({ initial: 1 }), flushes: [number, Rect][] = [], shown: number[] = [];
	const make = () => new VirtioGpu({ memory: () => memory, displays: 3, display: { wantedSize: () => ({ width: 1280, height: 720 }), setScanout() {} }, onFlush: (r: Rect, n: number) => flushes.push([n, r]) });
	const gpu = make();
	gpu.onScanout = (n: number) => shown.push(n);
	let answer = new Uint8Array();
	const send = (index: number, type: number, ...words: number[]) => {
		const b = new Uint8Array(HDR + words.length * 4), dv = new DataView(b.buffer);
		dv.setUint32(0, type, true);
		words.forEach((w, i) => dv.setUint32(HDR + i * 4, w, true));
		let left = true;
		gpu.notify({ index, pop: () => (left ? ((left = false), { readable: [], writable: [], inLen: 4096, outLen: b.length }) : null), read: () => b, write: (_: unknown, out: Uint8Array) => ((answer = out.slice()), out.length), push() {} });
		return new DataView(answer.buffer);
	};
	const info = () => {
		const dv = send(0, GPU_CMD.GET_DISPLAY_INFO);
		return [0, 1, 2, 3].map((n) => [dv.getUint32(HDR + 24 * n + 8, true), dv.getUint32(HDR + 24 * n + 12, true), dv.getUint32(HDR + 24 * n + 16, true)]);
	};
	assert.equal(new DataView(gpu.config().buffer).getUint32(8, true), 3, "the guest makes an output for each");
	assert.deepEqual(info(), [[1280, 720, 1], [0, 0, 0], [0, 0, 0], [0, 0, 0]]);
	assert.equal(gpu.setDisplay(2, { width: 900, height: 600, dpi: 96 }), true, "the guest hears of it");
	assert.deepEqual(info()[2], [900, 600, 1]);
	assert.equal(gpu.setDisplay(2, { width: 900, height: 600, dpi: 96 }), false);
	assert.equal(gpu.setDisplay(3, { width: 900, height: 600, dpi: 96 }), false, "there is no such display");
	// One picture for all: the desktop has its left half, and the program its right one.
	new Uint32Array(memory.buffer, SCREEN, W * H).forEach((_, i, a) => (a[i] = i));
	fill(memory, POINTER, 0x80ff0000);
	for (const [id, at] of [[1, SCREEN], [2, POINTER]] as const) {
		send(0, GPU_CMD.RESOURCE_CREATE_2D, id, 1, W, H);
		send(0, GPU_CMD.RESOURCE_ATTACH_BACKING, id, 1, at, 0, W * H * 4, 0);
	}
	send(0, GPU_CMD.SET_SCANOUT, 0, 0, 4, 4, 0, 1);
	send(0, GPU_CMD.SET_SCANOUT, 4, 1, 4, 2, 2, 1);
	send(0, GPU_CMD.SET_SCANOUT, 0, 0, 4, 4, 3, 1);
	assert.equal(gpu.stats.errors, 1, "a display that is not there");
	assert.deepEqual(shown, [0, 2]);
	assert.deepEqual(gpu.scanoutPixels(2).root, { x: 4, y: 1, width: W, height: H });
	assert.equal(new Uint32Array(gpu.scanoutPixels(2).pixels.buffer)[gpu.scanoutPixels(2).offset / 4], W + 4, "its first pixel");
	send(0, GPU_CMD.RESOURCE_FLUSH, 3, 1, 2, 1, 1, 0);
	assert.deepEqual(flushes, [[0, { x: 3, y: 1, width: 1, height: 1 }], [2, { x: 0, y: 0, width: 1, height: 1 }]]);
	// The pointer goes from one display to the other. Linux hides the old one before or after it shows the new one.
	const pointer = (display: number, id: number) => send(1, GPU_CMD.UPDATE_CURSOR, display, 0, 0, 0, id, 0, 0, 0);
	pointer(0, 2);
	pointer(2, 2);
	pointer(0, 0);
	assert.ok(gpu.cursor, "the pointer of the other display is still there");
	pointer(2, 0);
	assert.equal(gpu.cursor, null);
	const state = JSON.parse(JSON.stringify(gpu.saveState())), again = make();
	again.restoreState(state);
	assert.deepEqual([again.scanoutPixels(2).width, again.scanoutPixels(2).height, again.scanoutPixels(1)], [4, 2, null]);
	assert.deepEqual([...again.scanoutPixels(2).pixels], [...gpu.scanoutPixels(2).pixels]);
	send(0, GPU_CMD.RESOURCE_UNREF, 1, 0);
	assert.equal(gpu.scanoutPixels(2), null);
	assert.deepEqual(shown, [0, 2, 0, 2]);
});
