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
import type { SoundSink, SoundState } from "unkernel-sdk/core/sound.ts";
import type { VsockConnection } from "unkernel-sdk/core/vsock.ts";
import { AGENT_PORT, WINDOWS_PORT, DamageRing, type Rect, type ToGuest, type ToPage } from "./protocol.ts";

const FIRST_SIZE = { width: 1280, height: 720, dpi: 96 };

export class DesktopDevices {
	#port: MessagePort | null = null;
	#kernel: KernelInstance | null = null;
	#ring: DamageRing | null = null;
	#sound: SoundState = { open: false, playing: false, format: null };
	#agent: VsockConnection | null = null;
	#agentWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
	#wantAgent = false;
	#dialing = false;
	/** The relay called before the page was there. */
	#windows: VsockConnection | null = null;

	/** What createKernel() needs. */
	options(): Pick<CreateKernelOptions, "gpu" | "display" | "sound" | "onInput"> {
		const sink: SoundSink = {
			onState: (state, event) => {
				this.#sound = state;
				this.#post({ t: "sound", state, event });
			},
			onChunk: ({ data, format }) => {
				const copy = data.slice() as Uint8Array<ArrayBuffer>;
				this.#post({ t: "chunk", data: copy, format, state: this.#sound }, [copy.buffer]);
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
		if (!c || !this.#port) return;
		this.#windows = null;
		const m: ToPage = { t: "windows", readable: c.readable, writable: c.writable as WritableStream<Uint8Array> };
		this.#post(m, [m.readable, m.writable] as unknown as Transferable[]);
	}

	/** The page shows the desktop on this port. Another port replaces it. */
	connect(port: MessagePort): void {
		this.#port?.close();
		this.#port = port;
		port.onmessage = ({ data }: MessageEvent<ToGuest>) => this.#take(data);
		this.#all();
	}

	#post(m: ToPage, transfer: Transferable[] = []): void {
		this.#port?.postMessage(m, transfer);
	}

	#all(): void {
		this.#screen();
		this.#cursor();
		this.#input();
		this.#giveWindows();
	}

	#input(): void {
		const e = this.#kernel?.evdev;
		this.#post({ t: "input", keyboard: !!e?.keyboardOpen, pointer: !!e?.tabletOpen });
	}

	#screen(): void {
		if (!this.#port) return;
		const s = this.#kernel?.kernel.gpu?.scanoutPixels();
		if (!s) return this.#post({ t: "screen", screen: null });
		const { width, height, stride, offset, pixels } = s;
		const shared = typeof SharedArrayBuffer !== "undefined" && pixels.buffer instanceof SharedArrayBuffer;
		this.#ring = shared ? new DamageRing() : null;
		this.#post({ t: "screen", screen: { width, height, stride, offset, pixels: shared ? pixels : null, ring: this.#ring?.array ?? null } });
		if (!shared) this.#damage({ x: 0, y: 0, width, height });
	}

	#damage(r: Rect): void {
		if (!this.#port) return;
		if (this.#ring) {
			if (this.#ring.push(r)) this.#post({ t: "wake" });
			return;
		}
		const s = this.#kernel?.kernel.gpu?.scanoutPixels();
		if (!s) return;
		const data = new Uint8Array(r.width * r.height * 4);
		for (let y = 0; y < r.height; y++) {
			const at = s.offset + (r.y + y) * s.stride + r.x * 4;
			data.set(s.pixels.subarray(at, at + r.width * 4), y * r.width * 4);
		}
		this.#post({ t: "pixels", ...r, data }, [data.buffer]);
	}

	#cursor(): void {
		const c = this.#kernel?.kernel.gpu?.cursor ?? null;
		this.#post({ t: "cursor", cursor: c });
	}

	#take(m: ToGuest): void {
		const e = this.#kernel?.evdev;
		switch (m.t) {
			case "size": return this.#kernel?.updateDisplaySize({ width: m.width, height: m.height, dpi: m.dpi });
			case "key": return void e?.key(m.code, m.down);
			case "move": return void e?.moveTo(m.x, m.y);
			case "button": return void e?.tabletButton(m.code, m.down);
			case "wheel": return void e?.tabletWheel(m.clicks);
			case "release": return void e?.releaseAll();
			case "agent":
				this.#wantAgent = m.on;
				if (m.on) void this.#dial();
				else this.#agent?.close();
				return;
			case "agent-data": return void this.#agentWriter?.write(m.data).catch(() => {});
		}
	}

	async #dial(): Promise<void> {
		if (this.#dialing || this.#agent) return;
		this.#dialing = true;
		try {
			for (let wait = 50; this.#wantAgent && this.#kernel && !this.#agent; wait = Math.min(1000, wait * 1.5)) {
				try {
					this.#agent = await this.#kernel.vsock!.connect(AGENT_PORT);
				} catch {
					// The session has not started yet.
					await new Promise((r) => setTimeout(r, wait));
				}
			}
		} finally {
			this.#dialing = false;
		}
		const c = this.#agent;
		if (!c) return;
		this.#agentWriter = c.writable.getWriter();
		this.#post({ t: "agent", up: true });
		try {
			for (const r = c.readable.getReader(); ;) {
				const { done, value } = await r.read();
				if (done) break;
				const data = value.slice();
				this.#post({ t: "agent-data", data }, [data.buffer]);
			}
		} catch {
			// The guest closed it.
		}
		this.#agent = this.#agentWriter = null;
		this.#post({ t: "agent", up: false });
		if (this.#wantAgent) setTimeout(() => void this.#dial(), 200);
	}
}
