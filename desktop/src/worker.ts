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
import { Outlet } from "./outlet.ts";
import { AGENT_PORT, refuse, VERSION, type DisplayId, type Hello, type Pcm, type ToGuest, type ToOutlet, type ToPage } from "./protocol.ts";

const FIRST_SIZE = { width: 1280, height: 720, dpi: 96 };
/** The display of the whole desktop, and one for each program that has a browser window of its own. */
const DESKTOP = 0, DISPLAYS = 9;

const NO_SOUND: ToPage & { t: "sound" } = { t: "sound", event: "close", pcm: null };
const pcm = (f: SoundFormat): Pcm => ({ rate: f.rate, channels: f.channels, sample: f.format === SOUND_FORMAT_U8 ? "u8" : "s16" });

export class DesktopDevices {
	#port: MessagePort | null = null;
	/** What the page can do. */
	#can = new Set<string>();
	#kernel: KernelInstance | null = null;
	/** The pictures of the desktop, and those for other windows. */
	#outlets = new Map<DisplayId, Outlet>();
	#windows = new Map<DisplayId, MessagePort>();
	/** A port that has not greeted yet. */
	#next: MessagePort | null = null;
	/** The last place of the pointer, 0 to 1. */
	#at: (ToGuest & { t: "move" }) | null = null;
	#scrolled = 0;
	/** The last change of the sound card, for a page that comes later. */
	#sound = NO_SOUND;
	#agent: VsockConnection | null = null;
	#agentWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
	#wantAgent = false;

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
		return { gpu: { displays: DISPLAYS }, display: FIRST_SIZE, sound: sink, onInput: () => this.#input() };
	}

	/** The kernel runs, or runs again. */
	attach(kernel: KernelInstance): void {
		this.#kernel = kernel;
		const gpu = kernel.kernel.gpu;
		if (!gpu) return;
		gpu.onScanout = (n) => this.#outlets.get(n)?.screen();
		gpu.onFlush = (r, n) => this.#outlets.get(n)?.damage(r);
		gpu.onCursor = () => this.#cursor();
		if (this.#port) this.#all();
	}

	/** The pictures of a display go to another window. It may be in another process, and then it cannot read shared memory. */
	#show(display: DisplayId, port: MessagePort): void {
		if (display <= DESKTOP || display >= DISPLAYS) return port.close();
		this.#leave(display);
		this.#windows.set(display, port);
		port.postMessage({ t: "hello", version: VERSION, can: ["screen", "cursor", "displays"], probe: globalThis.crossOriginIsolated ? new SharedArrayBuffer(4) : null } satisfies ToPage);
		port.onmessage = ({ data }: MessageEvent<ToOutlet>) => {
			if (refuse(data)) return this.#leave(display);
			const post = (m: ToPage, transfer: Transferable[] = []) => port.postMessage(m, transfer);
			const o = new Outlet(display, () => this.#kernel?.kernel.gpu, (data as Hello).can.includes("shared"), post);
			this.#outlets.set(display, o);
			port.onmessage = ({ data }: MessageEvent<ToOutlet>) => {
				if (data.t === "all") o.screen();
				else if (data.t === "drawn") o.drawn();
				else if (data.t === "look") o.look(data.on);
			};
			o.screen();
			post({ t: "cursor", cursor: this.#kernel?.kernel.gpu?.cursor ?? null });
		};
	}

	#leave(display: DisplayId): void {
		this.#windows.get(display)?.close();
		this.#windows.delete(display);
		this.#outlets.delete(display);
	}

	/** The page shows the desktop on this port. Another port replaces it. */
	connect(port: MessagePort): void {
		// The last one that asks has it, also when an earlier one greets later.
		this.#next?.close();
		this.#next = port;
		this.#detach();
		const shared = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated;
		port.postMessage({ t: "hello", version: VERSION, can: ["screen", "cursor", "input", "sound", "agent", "displays", ...(shared ? ["shared"] : [])] } satisfies ToPage);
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
		for (const n of [...this.#windows.keys()]) this.#leave(n);
		this.#outlets.clear();
		this.#port?.close();
		this.#port = null;
		this.#can = new Set();
	}

	#post(m: ToPage, transfer: Transferable[] = []): void {
		this.#port?.postMessage(m, transfer);
	}

	#all(): void {
		const o = new Outlet(DESKTOP, () => this.#kernel?.kernel.gpu, this.#can.has("shared"), (m, transfer) => this.#post(m, transfer));
		this.#outlets.set(DESKTOP, o);
		o.screen();
		this.#cursor();
		this.#input();
		if (this.#sound !== NO_SOUND) this.#post(this.#sound);
	}

	#input(): void {
		const e = this.#kernel?.evdev;
		this.#post({ t: "input", keyboard: !!e?.keyboardOpen, pointer: !!e?.tabletOpen });
	}

	#cursor(): void {
		const c = this.#kernel?.kernel.gpu?.cursor ?? null;
		this.#post({ t: "cursor", cursor: c });
		for (const port of this.#windows.values()) port.postMessage({ t: "cursor", cursor: c } satisfies ToPage);
	}

	/** The pointer of Linux goes over all displays: where this place of one of them is there, 0 to 1. */
	#place({ display, x, y }: ToGuest & { t: "move" }): { x: number; y: number } | null {
		const r = this.#kernel?.kernel.gpu?.scanoutPixels(display)?.root, s = r && this.#kernel!.kernel.gpu!.scanoutPixels(display)!;
		return s ? { x: (r.x + x * s.width) / r.width, y: (r.y + y * s.height) / r.height } : null;
	}

	/**
	 * Say again where the pointer is. A new X server has it in the middle until
	 * it moves, and nobody in between passes on a position that did not change.
	 * So go away by less than a pixel and back.
	 */
	#nudge(): void {
		const e = this.#kernel?.evdev, at = this.#at && this.#place(this.#at);
		if (!e || !at) return;
		const { x, y } = at;
		e.moveTo(x < 0.5 ? x + 1 / 16384 : x - 1 / 16384, y);
		e.moveTo(x, y);
	}

	#take(m: ToGuest): void {
		const e = this.#kernel?.evdev;
		switch (m.t) {
			case "size":
				if (m.display !== DESKTOP) return void this.#kernel?.kernel.gpu?.setDisplay(m.display, m);
				return this.#kernel?.updateDisplaySize({ width: m.width, height: m.height, dpi: m.dpi });
			case "off": return void this.#kernel?.kernel.gpu?.setDisplay(m.display, null);
			case "show": return this.#show(m.display, m.port);
			case "key": return void e?.key(m.code, m.down);
			case "move": {
				const at = this.#place(this.#at = m);
				return at ? void e?.moveTo(at.x, at.y) : undefined;
			}
			case "button":
				if (m.down) this.#nudge();
				return void e?.tabletButton(m.code, m.down);
			case "scroll":
				// Once for a turn: each step of it would be two more events for the programs.
				if (performance.now() - this.#scrolled > 500) this.#nudge();
				this.#scrolled = performance.now();
				return void this.#kernel?.kernel.evdev.tabletScroll(m.up, m.right);
			case "all": return this.#outlets.get(DESKTOP)?.screen();
			case "drawn": return this.#outlets.get(DESKTOP)?.drawn();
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
