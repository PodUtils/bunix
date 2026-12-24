// SPDX-License-Identifier: 0BSD
// The desktop's side in the kernel's worker: the picture of the guest's
// virtio-gpu, its pointer, its sound card, the keyboard and the mouse, and
// the stream to the agent in the guest. All of it goes over one MessagePort,
// which the page gives again after each new start of the worker.
//
// The devices must be there at each start of the kernel, also when the user
// never opens the desktop: a snapshot fits only a machine with the same
// devices. They cost nothing until a program opens them.

import type { CreateKernelOptions, KernelInstance } from "unkernel-sdk/core/instance.ts";
import { SOUND_FORMAT_U8, type SoundFormat, type SoundSink } from "unkernel-sdk/core/sound.ts";
import type { VsockConnection } from "unkernel-sdk/core/vsock.ts";
import { AGENT_PORT, DamageRing, refuse, VERSION, WINDOWS_PORT, type Hello, type Pcm, type Rect, type ToGuest, type ToPage } from "./protocol.ts";

const FIRST_SIZE = { width: 1280, height: 720, dpi: 96 };
/** The guest has one display. */
const DISPLAY = 0;

const NO_SOUND: ToPage & { t: "sound" } = { t: "sound", event: "close", pcm: null };
const pcm = (f: SoundFormat): Pcm => ({ rate: f.rate, channels: f.channels, sample: f.format === SOUND_FORMAT_U8 ? "u8" : "s16" });

export class DesktopDevices {
	#port: MessagePort | null = null;
	/** What the page can do. */
	#can = new Set<string>();
	#kernel: KernelInstance | null = null;
	#ring: DamageRing | null = null;
	/** A port that has not greeted yet. */
	#next: MessagePort | null = null;
	/** The last place of the pointer, 0 to 1. */
	#at: { x: number; y: number } | null = null;
	#scrolled = 0;
	/** The last change of the sound card, for a page that comes later. */
	#sound = NO_SOUND;
	#agent: VsockConnection | null = null;
	#agentWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
	#wantAgent = false;
	/** The relay called before the page was there. */
	#windows: VsockConnection | null = null;

	/** What createKernel() needs. */
	options(): Pick<CreateKernelOptions, "gpu" | "display" | "sound" | "onInput"> {
		const sink: SoundSink = {
			onState: ({ format }, event) => {
				this.#sound = { t: "sound", event: event === "prepare" ? "format" : event, pcm: format && pcm(format) };
				this.#post(this.#sound);
			},
			onChunk: ({ data, format }) => {
				if (!this.#port) return;
				const copy = data.slice() as Uint8Array<ArrayBuffer>;
				this.#post({ t: "samples", pcm: pcm(format), data: copy }, [copy.buffer]);
			},
		};
		return { gpu: true, display: FIRST_SIZE, sound: sink, onInput: () => this.#input() };
	}

	/** The kernel runs, or runs again. */
	attach(kernel: KernelInstance): void {
		this.#kernel = kernel;
		const gpu = kernel.kernel.gpu;
		if (!gpu) return;
		gpu.onScanout = () => this.#screen();
		gpu.onFlush = (r) => this.#damage(r);
		gpu.onCursor = () => this.#cursor();
		void this.#listen(kernel);
		if (this.#port) this.#all();
	}

	async #listen(kernel: KernelInstance): Promise<void> {
		for await (const c of kernel.vsock!.listen(WINDOWS_PORT)) {
			this.#windows?.close();
			this.#windows = c;
			this.#giveWindows();
		}
	}

	#giveWindows(): void {
		const c = this.#windows;
		if (!c || !this.#can.has("windows")) return;
		this.#windows = null;
		const m: ToPage = { t: "windows", readable: c.readable, writable: c.writable as WritableStream<Uint8Array> };
		this.#post(m, [m.readable, m.writable] as unknown as Transferable[]);
	}

	/** The page shows the desktop on this port. Another port replaces it. */
	connect(port: MessagePort): void {
		// The last one that asks has it, also when an earlier one greets later.
		this.#next?.close();
		this.#next = port;
		this.#detach();
		const shared = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated;
		port.postMessage({ t: "hello", version: VERSION, can: ["screen", "cursor", "input", "sound", "agent", "windows", ...(shared ? ["shared"] : [])] } satisfies ToPage);
		port.onmessage = ({ data }: MessageEvent<ToGuest>) => {
			if (this.#next !== port) return;
			this.#next = null;
			// The page has read the version and closes the port too.
			if (refuse(data)) return port.close();
			this.#port = port;
			// Nobody holds a key of the last page any more.
			this.#kernel?.evdev?.releaseAll();
			this.#can = new Set((data as Hello).can);
			port.onmessage = ({ data }: MessageEvent<ToGuest>) => this.#take(data);
			this.#all();
		};
	}

	/** Nobody looks: no pixels and no sound are copied. */
	#detach(): void {
		this.#hangUp();
		this.#port?.close();
		this.#port = this.#ring = null;
		this.#can = new Set();
	}

	#post(m: ToPage, transfer: Transferable[] = []): void {
		this.#port?.postMessage(m, transfer);
	}

	#all(): void {
		this.#screen();
		this.#cursor();
		this.#input();
		if (this.#sound !== NO_SOUND) this.#post(this.#sound);
		this.#giveWindows();
	}

	#input(): void {
		const e = this.#kernel?.evdev;
		this.#post({ t: "input", keyboard: !!e?.keyboardOpen, pointer: !!e?.tabletOpen });
	}

	#screen(): void {
		if (!this.#port) return;
		const s = this.#kernel?.kernel.gpu?.scanoutPixels();
		if (!s) return this.#post({ t: "screen", display: DISPLAY, screen: null });
		const { width, height, stride, offset, pixels } = s;
		const shared = this.#can.has("shared") && typeof SharedArrayBuffer !== "undefined" && pixels.buffer instanceof SharedArrayBuffer;
		this.#ring = shared ? new DamageRing() : null;
		this.#post({ t: "screen", display: DISPLAY, screen: { width, height, stride, offset, pixels: shared ? pixels : null, ring: this.#ring?.array ?? null } });
		if (!shared) this.#damage({ x: 0, y: 0, width, height });
	}

	#damage(r: Rect): void {
		if (!this.#port) return;
		if (this.#ring) {
			if (this.#ring.push(r)) this.#post({ t: "wake", display: DISPLAY });
			return;
		}
		const s = this.#kernel?.kernel.gpu?.scanoutPixels();
		if (!s) return;
		const data = new Uint8Array(r.width * r.height * 4);
		for (let y = 0; y < r.height; y++) {
			const at = s.offset + (r.y + y) * s.stride + r.x * 4;
			data.set(s.pixels.subarray(at, at + r.width * 4), y * r.width * 4);
		}
		this.#post({ t: "pixels", display: DISPLAY, ...r, data }, [data.buffer]);
	}

	#cursor(): void {
		const c = this.#kernel?.kernel.gpu?.cursor ?? null;
		this.#post({ t: "cursor", cursor: c });
	}

	/**
	 * Say again where the pointer is. A new X server has it in the middle until
	 * it moves, and nobody in between passes on a position that did not change.
	 * So go away by less than a pixel and back.
	 */
	#nudge(): void {
		const e = this.#kernel?.evdev, { x, y } = this.#at ?? {};
		if (!e || x === undefined || y === undefined) return;
		e.moveTo(x < 0.5 ? x + 1 / 16384 : x - 1 / 16384, y);
		e.moveTo(x, y);
	}

	#take(m: ToGuest): void {
		const e = this.#kernel?.evdev;
		switch (m.t) {
			case "size": return this.#kernel?.updateDisplaySize({ width: m.width, height: m.height, dpi: m.dpi });
			case "key": return void e?.key(m.code, m.down);
			case "move":
				this.#at = m;
				return void e?.moveTo(m.x, m.y);
			case "button":
				if (m.down) this.#nudge();
				return void e?.tabletButton(m.code, m.down);
			case "scroll":
				// Once for a turn: each step of it would be two more events for the programs.
				if (performance.now() - this.#scrolled > 500) this.#nudge();
				this.#scrolled = performance.now();
				return void this.#kernel?.kernel.evdev.tabletScroll(m.up, m.right);
			case "all": return this.#screen();
			case "release": return void e?.releaseAll();
			case "agent":
				if (!m.on) return this.#hangUp();
				if (this.#wantAgent || !this.#port) return;
				this.#wantAgent = true;
				return void this.#dial(this.#port);
			case "bye": return this.#detach();
			case "agent-data": return void this.#agentWriter?.write(m.data).catch(() => {});
		}
	}

	/** Keep a connection to the agent for the page of `port`, as long as that page wants one. Nothing of it goes to another page. */
	async #dial(port: MessagePort): Promise<void> {
		const mine = () => this.#port === port && this.#wantAgent;
		for (let wait = 50; mine() && this.#kernel; ) {
			let c: VsockConnection;
			try {
				c = await this.#kernel.vsock!.connect(AGENT_PORT);
			} catch {
				// The session has not started yet.
				await new Promise((r) => setTimeout(r, wait));
				wait = Math.min(1000, wait * 1.5);
				continue;
			}
			wait = 50;
			if (!mine()) return c.close();
			this.#agent = c;
			const writer = this.#agentWriter = c.writable.getWriter();
			this.#post({ t: "agent", up: true });
			try {
				for (const r = c.readable.getReader(); ;) {
					const { done, value } = await r.read();
					if (done || !mine() || this.#agent !== c) break;
					const data = value.slice();
					this.#post({ t: "agent-data", data }, [data.buffer]);
				}
			} catch {
				// The guest closed it.
			}
			c.close();
			if (this.#agentWriter === writer) this.#agent = this.#agentWriter = null;
			if (!mine()) return;
			this.#post({ t: "agent", up: false });
			await new Promise((r) => setTimeout(r, 50));
		}
	}

	/** The page of now has no connection to the agent any more. */
	#hangUp(): void {
		this.#wantAgent = false;
		this.#agent?.close();
		this.#agent = this.#agentWriter = null;
	}
}
