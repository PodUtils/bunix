// SPDX-License-Identifier: 0BSD
// The page's side of the desktop agent (guest/agent.c): the clipboard, files
// in both directions, the size of the screen and the keyboard layout.
//
// A frame is: length of the rest (u32, little endian), type (1 byte), number
// of the request (u32), data. Lower-case types come from the guest. The guest
// greets first with its version and what it can do; the page answers with its
// version, and sends nothing before that. Each side ends the connection to
// another version, and does nothing for it. In the greeting, "holds" is a state
// and not an ability: the guest's clipboard has a text of an earlier page.

import { escapeFrame, HID_KINDS, hidFrame, type Hid } from "./hid.ts";
import type { InputCheck } from "./line.ts";

export const AGENT_VERSION = 3;
/** The longest frame that a side takes, without its length field. */
export const MAX_FRAME = 16 << 20;
const HEAD = 9;

export type Order =
	/** The version of the page. */
	| "H"
	/** Text for the clipboard of the guest; answered with "k". */
	| "C"
	/** "WIDTH HEIGHT DPI" */
	| "S"
	/** "LAYOUT VARIANT" of xkeyboard-config */
	| "K"
	/** The name of a file that comes, then "D" frames (each answered with "a"), then "E". Answered with "p" PATH or "x" WHY. */
	| "F" | "D" | "E"
	/** Touch and pen (Hid), or "d" and the kinds of devices that the page needs. */
	| "I"
	/** Have X and the window manager taken all input? "P" also asks the program that got a click or a paste. Answered with "y", and "p" in it if a program answered. "E": the user goes on elsewhere (escape()). */
	| "Y"
	/** The answer to a file of the guest after its "e": taken, or not. "N" can come before the end too. */
	| "T" | "N";

const text = new TextDecoder(), bytes = new TextEncoder();
/** Data of a file on its way without an answer, in frames. */
const WINDOW = 8;
const PART = 64 * 1024;
const CLIP_MS = 2000;
/** Tell the user when input has waited this long for X. Keep waiting for the acknowledgement. */
const SYNC_MS = 3000;
/** A copy of the guest that comes this soon after the user copied or clicked is a copy of the user. A slow guest needs its time. */
const COPY_MS = 3000;
/** So long can a large text of a slow guest be on its way after that. */
const TEXT_MS = 120_000;
/** Bytes of one file of the guest, and of all that wait for the user together. */
const MAX_FILE = 1 << 30, MAX_OFFERED = 1 << 30;
/** Files of the guest that wait for the user. */
const MAX_OFFERS = 20;
/** Bytes, and parts, that become a blob, which the browser can put on the disk. */
const BLOB = 8 << 20, PARTS = 32;

interface Upload {
	/** Data frames without an answer, and who waits for one. */
	inFlight: number;
	room: (() => void) | null;
	resolve: (path: string) => void;
	reject: (e: Error) => void;
}

/** A file of the guest that the user can take. It holds memory until save() or drop(). */
export interface Offered {
	name: string;
	size: number;
	save(): void;
	drop(): void;
}

export interface AgentOptions {
	write: (d: Uint8Array) => void;
	/** The guest sent something that this side must not read: end the connection. */
	drop?: (why: string) => void;
	/** A file from the guest is complete. Nothing is saved before the user says so. */
	onFile?: (f: Offered) => void;
	/** A file of the guest is too large, or too many wait. */
	onRefused?: (name: string) => void;
	/** A program copied this many characters, and it is not clear that the user did it: acceptCopy() takes them. */
	onCopy?: (characters: number) => void;
	/** The user copied something that cannot come to the PC: "long", or no text at all. */
	onNoCopy?: (why: "long" | "other") => void;
	/** Save a file. Default: the download list of the browser. */
	save?: (name: string, data: Blob) => void;
	/** The guest has not yet acknowledged earlier input. */
	onInputWaiting?: () => void;
	/** A program of the guest asks for the settings of the page. */
	onSettings?: () => void;
	/** A program of the guest sets the volume, 0 to 100. */
	onVolume?: (v: number) => void;
	/** Write the clipboard of the browser. */
	copy?: (text: string) => Promise<void>;
	clipMs?: number;
	copyMs?: number;
}

export class Agent {
	/** What the agent of the guest can do; empty until it greets. */
	can: ReadonlySet<string> = new Set();
	/** The clipboard of the guest has a text that a page gave it, and no program copied since. */
	holds = false;
	/** Counts the connections: what waits for one is not for the next one. */
	#link = 0;
	#o: AgentOptions;
	#parts: Uint8Array[] = [];
	#have = 0;
	#id = 0;
	/** What the guest must know when it starts again. */
	#size = "";
	#layout = "";
	/** Clipboard texts on their way. */
	#clips = new Map<number, (taken: boolean) => void>();
	/** The guest speaks another version, or sent a frame that cannot be: read nothing more of this connection. */
	#refused = false;
	#uploads = new Map<number, Upload>();
	#syncs = new Map<number, { payload: string | Uint8Array; done: (received: boolean, program?: boolean) => void }>();
	/** A reconnecting agent must greet before the next input barrier can be sent. */
	#canSync = false;
	/** Text that a program copied without the user. */
	#copy: string | null = null;
	/** For each copy of the user: the time until which a copy of the guest is this one. */
	#copies: { until: number; begun?: boolean; delivered?: string }[] = [];
	/** The devices of the agent that X reads now. */
	#devices = 0;
	#wantedDevices = 0;
	/** An agent has greeted on some connection of this page, so there is one, and it comes again. */
	known = false;
	#waiting = new Set<() => void>();
	#queue: Promise<unknown> = Promise.resolve();
	/** The file that comes from the guest now. The agent sends one at a time. */
	#file: { id: number; name: string; parts: BlobPart[]; size: number; loose: number } | null = null;
	#offers = new Set<Offered>();

	constructor(o: AgentOptions) {
		this.#o = o;
	}

	/** The agent of the guest answers. */
	get up(): boolean {
		return this.can.size > 0;
	}

	/** Resolves when the agent answers, or with false after a time: a machine that comes back needs a moment. */
	whenUp(ms = 3000): Promise<boolean> {
		if (this.up) return Promise.resolve(true);
		return new Promise((resolve) => {
			const end = () => {
				clearTimeout(timer);
				this.#waiting.delete(end);
				resolve(this.up);
			}, timer = setTimeout(end, ms);
			this.#waiting.add(end);
		});
	}

	/** A new connection, or none. All that waited ends. */
	reset(): void {
		this.can = new Set();
		this.#link++;
		this.#parts = [];
		this.#have = 0;
		this.#file = null;
		this.#refused = false;
		this.#copy = null;
		this.#copies = [];
		for (const done of [...this.#clips.values()]) done(false);
		for (const s of [...this.#syncs.values()]) s.done(false);
		for (const [id, u] of [...this.#uploads]) this.#fail(id, u, "the desktop ended");
	}

	#send(type: Order, id: number, data: Uint8Array | string = ""): void {
		const d = typeof data === "string" ? bytes.encode(data) : data, f = new Uint8Array(HEAD + d.length), dv = new DataView(f.buffer);
		dv.setUint32(0, d.length + 5, true);
		f[4] = type.charCodeAt(0);
		dv.setUint32(5, id, true);
		f.set(d, HEAD);
		this.#o.write(f);
	}

	#refuse(why: string): void {
		this.reset();
		this.#refused = true;
		this.#o.drop?.(why);
	}

	receive(d: Uint8Array): void {
		if (this.#refused || !d.length) return;
		this.#parts.push(d);
		this.#have += d.length;
		while (this.#have >= 4) {
			const b = this.#join(4), n = new DataView(b.buffer, b.byteOffset).getUint32(0, true);
			if (n < 5 || n > MAX_FRAME) return this.#refuse(`the desktop agent sent a frame of ${n} bytes`);
			if (this.#have < 4 + n) return;
			const all = this.#join(4 + n), dv = new DataView(all.buffer, all.byteOffset);
			this.#parts = all.length > 4 + n ? [all.subarray(4 + n)] : [];
			this.#have = all.length - 4 - n;
			this.#frame(String.fromCharCode(all[4]!), dv.getUint32(5, true), all.slice(HEAD, 4 + n));
			if (this.#refused) return;
		}
	}

	/** One piece with at least `n` bytes at the front. Pieces are joined only when a frame needs it. */
	#join(n: number): Uint8Array {
		if (this.#parts[0]!.length < n) {
			const all = new Uint8Array(this.#have);
			let at = 0;
			for (const p of this.#parts) {
				all.set(p, at);
				at += p.length;
			}
			this.#parts = [all];
		}
		return this.#parts[0]!;
	}

	#frame(type: string, id: number, d: Uint8Array<ArrayBuffer>): void {
		if (type === "h") return this.#greet(text.decode(d));
		if (!this.up) return;
		const u = this.#uploads.get(id), f = this.#file?.id === id ? this.#file : null;
		switch (type) {
			case "s": return this.#o.onSettings?.();
			case "v": {
				const v = text.decode(d);
				return /^(100|[1-9]?\d)$/.test(v) ? this.#o.onVolume?.(Number(v)) : undefined;
			}
			case "i":
				this.#devices = d[0] ?? 0;
				return;
			case "y": return this.#syncs.get(id)?.done(true, d.length > 0);
			case "k":
				this.holds = true;
				return this.#clips.get(id)?.(true);
			case "n": {
				const c = this.#live().find((x) => !x.begun);
				if (c) Object.assign(c, { begun: true, until: performance.now() + TEXT_MS });
				return;
			}
			case "c": {
				const wanted = this.#wanted();
				this.holds = false;
				this.#copy = text.decode(d);
				if (wanted) {
					if (wanted.delivered === this.#copy) {
						this.#copy = null;
						return;
					}
					return this.acceptCopy();
				}
				return this.#copy ? this.#o.onCopy?.(this.#copy.length) : undefined;
			}
			case "o":
				this.holds = false;
				this.#copy = null;
				if (this.#wanted()) this.#o.onNoCopy?.(text.decode(d) === "long" ? "long" : "other");
				return;
			case "a":
				if (!u) return;
				u.inFlight--;
				return u.room?.();
			case "p":
				if (!u) return;
				this.#uploads.delete(id);
				return u.resolve(text.decode(d));
			case "x": return u && this.#fail(id, u, text.decode(d));
			case "f":
				this.#file = { id, name: cleanName(text.decode(d)), parts: [], size: 0, loose: 0 };
				if (this.#offers.size >= MAX_OFFERS) this.#noFile();
				return;
			case "d":
				if (!f || !d.length) return;
				f.size += d.length;
				if (f.size > MAX_FILE || f.size + this.#offered() > MAX_OFFERED) return this.#noFile();
				f.parts.push(d);
				if ((f.loose += d.length) >= BLOB || f.parts.length >= PARTS) {
					f.parts = [new Blob(f.parts)];
					f.loose = 0;
				}
				return;
			// The guest could not read the file to its end.
			case "z": return void (this.#file = null);
			case "e":
				if (!f) return;
				this.#file = null;
				this.#offer(f.name, new Blob(f.parts));
				return this.#send("T", id);
		}
	}

	#offered(): number {
		return [...this.#offers].reduce((n, o) => n + o.size, 0);
	}

	#noFile(): void {
		const { id, name } = this.#file!;
		this.#file = null;
		this.#send("N", id);
		this.#o.onRefused?.(name);
	}

	#offer(name: string, data: Blob): void {
		const o: Offered = {
			name, size: data.size,
			save: () => {
				if (this.#offers.delete(o)) (this.#o.save ?? saveFile)(name, data);
			},
			drop: () => void this.#offers.delete(o),
		};
		this.#offers.add(o);
		this.#o.onFile?.(o);
	}

	/** "VERSION WORD WORD...": the version and what the agent can do. */
	#greet(s: string): void {
		const [version, ...can] = s.split(" ");
		if (Number(version) !== AGENT_VERSION) return this.#refuse(`the desktop agent speaks version ${version}, and this page knows ${AGENT_VERSION}`);
		this.holds = can.includes("holds");
		this.can = new Set(can.filter((c) => c !== "holds"));
		this.known = true;
		this.#send("H", 0, String(AGENT_VERSION));
		// An agent that started again has no devices yet. One that went on tells which X reads.
		this.#devices = 0;
		if (this.#wantedDevices) this.#send("I", 0, Uint8Array.of(100, this.#wantedDevices));
		this.#canSync = this.can.has("sync");
		if (this.#canSync) for (const [id, s] of this.#syncs) this.#send("Y", id, s.payload);
		for (const go of [...this.#waiting]) go();
		if (this.#size) this.#set("size", "S", this.#size);
		if (this.#layout) this.#set("layout", "K", this.#layout);
	}

	#set(what: string, type: Order, value: string): void {
		if (this.can.has(what)) this.#send(type, ++this.#id, value);
	}

	#fail(id: number, u: Upload, why: string): void {
		this.#uploads.delete(id);
		u.reject(new Error(why));
		u.room?.();
	}

	/**
	 * The user pressed the keys for "copy". One text that the guest copies soon
	 * after this goes into the clipboard of the PC by itself. For any other one
	 * the page asks: else a program of the guest could change what the user
	 * pastes somewhere else later.
	 */
	userCopies(): void {
		this.#live().push({ until: performance.now() + (this.#o.copyMs ?? COPY_MS) });
	}

	#live() {
		return (this.#copies = this.#copies.filter((c) => performance.now() < c.until));
	}

	#wanted() {
		return this.#live().shift();
	}

	/** Put the text that a program copied into the clipboard of the PC. */
	acceptCopy(): void {
		const t = this.#copy, link = this.#link;
		if (t === null) return;
		(this.#o.copy ?? ((s) => navigator.clipboard.writeText(s)))(t).then(() => {
			// A second copy already in flight can return the same text after the user changed the PC clipboard.
			if (this.#link === link) for (const c of this.#copies) c.delivered = t;
			if (this.#copy === t) this.#copy = null;
		}, () => {
			// The browser does not allow it now: the user can say so with a button.
			if (this.#copy === t) this.#o.onCopy?.(t.length);
		});
	}

	/** The PC has new text. Earlier guest copies can no longer replace it. The input queue calls the writer at the turn of this paste. */
	prepareClipboard(t: string): () => Promise<boolean> {
		this.#copies = [];
		this.#copy = null;
		return () => this.#setClipboard(t);
	}

	setClipboard(t: string): Promise<boolean> {
		return this.prepareClipboard(t)();
	}

	/** Resolves when programs can paste this text, or with false when the guest did not take it. */
	#setClipboard(t: string): Promise<boolean> {
		const data = bytes.encode(t), id = ++this.#id;
		if (!this.can.has("clipboard") || data.length > MAX_FRAME - 5) return Promise.resolve(false);
		return new Promise((resolve) => {
			const done = (taken: boolean) => {
				if (taken) this.holds = true;
				clearTimeout(timer);
				this.#clips.delete(id);
				resolve(taken);
			};
			const timer = setTimeout(() => done(false), this.#o.clipMs ?? CLIP_MS);
			this.#clips.set(id, done);
			this.#send("C", id, data);
		});
	}

	/**
	 * Whether programs get touch, or the pen, now. The first
	 * question makes the device, which X finds in some tenths of a second.
	 */
	takes(kind: Hid["t"]): boolean {
		const bit = 1 << HID_KINDS.indexOf(kind);
		if (!(this.#wantedDevices & bit)) {
			this.#wantedDevices |= bit;
			if (this.up && this.can.has("hid")) this.#send("I", 0, Uint8Array.of(100, bit));
		}
		return this.up && !!(this.#devices & bit);
	}

	/** Give this to the devices of the agent. */
	hid(m: Hid): void {
		if (this.up) this.#send("I", 0, hidFrame(m));
	}

	/**
	 * The user goes on while sync() waits for a program: a button at this pixel
	 * of the screen, or (null) a key for the window manager. If that is for
	 * another window, the guest answers sync() now.
	 */
	escape(at: { x: number; y: number } | null): void {
		if (this.up) this.#send("Y", 0, escapeFrame(at));
	}

	/** Resolves when the desktop has taken the input that was sent before this: true if a program said so too. null: this guest cannot say it. */
	sync(check: InputCheck = "input"): Promise<boolean> | null {
		if (!this.#canSync) return null;
		const id = ++this.#id;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => this.#o.onInputWaiting?.(), SYNC_MS);
			// Linux BTN_LEFT, BTN_RIGHT and BTN_MIDDLE are X buttons 1, 3 and 2.
			const b = typeof check === "object" ? [1, 3, 2][check.code - 272] : 0;
			const payload = b && typeof check === "object" ? Uint8Array.of(80, b, Number(check.down)) : check === "input" ? "" : "P";
			this.#syncs.set(id, { payload, done: (received, program = false) => {
				clearTimeout(timer);
				this.#syncs.delete(id);
				if (received) resolve(program);
				else reject(new Error("the desktop connection ended before the input acknowledgement"));
			} });
			if (this.up) this.#send("Y", id, payload);
		});
	}

	size(width: number, height: number, dpi: number): void {
		this.#set("size", "S", (this.#size = `${width} ${height} ${dpi}`));
	}

	layout(layout: string, variant = ""): void {
		this.#set("layout", "K", (this.#layout = `${layout} ${variant}`));
	}

	/** Put a file into ~/Downloads of the guest. Resolves with its path. One file goes after the other. */
	upload(f: File): Promise<string> {
		const link = this.#link, p = this.#queue.then(() => {
			if (link !== this.#link) throw new Error("the desktop ended");
			return this.#give(f);
		});
		this.#queue = p.catch(() => {});
		return p;
	}

	async #give(f: File): Promise<string> {
		if (!this.can.has("files")) throw new Error("the desktop does not run");
		const id = ++this.#id, w = Promise.withResolvers<string>();
		const u: Upload = { inFlight: 0, room: null, resolve: w.resolve, reject: w.reject };
		w.promise.catch(() => {});
		this.#uploads.set(id, u);
		const on = () => this.#uploads.has(id);
		this.#send("F", id, f.name);
		for (let at = 0; at < f.size && on(); at += PART) {
			const part = new Uint8Array(await f.slice(at, at + PART).arrayBuffer());
			while (u.inFlight >= WINDOW && on()) await new Promise<void>((r) => (u.room = r));
			if (!on()) break;
			u.inFlight++;
			this.#send("D", id, part);
		}
		if (on()) this.#send("E", id);
		return w.promise;
	}
}

/** A name that shows what it is: no marks that turn the text around, no control characters, no parts of a path. */
export function cleanName(s: string): string {
	const name = s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").replace(/[\\/:*?"<>|]/g, "_").replace(/^[. ]+|[. ]+$/g, "");
	return [...name].slice(-120).join("") || "file";
}

/** Give a file to the download list of the browser. */
export function saveFile(name: string, data: Blob): void {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(data);
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
