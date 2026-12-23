// SPDX-License-Identifier: 0BSD
// The page's side of the desktop agent (guest/agent.c): the clipboard, files
// in both directions, the size of the screen and the keyboard layout.
//
// A frame is: length of the rest (u32, little endian), type (1 byte), number
// of the request (u32), data. Lower-case types come from the guest. The guest
// greets first with its version and what it can do; the page answers with its
// version, and sends nothing before that. Each side ends the connection to
// another version, and does nothing for it.

export const AGENT_VERSION = 1;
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
	| "F" | "D" | "E";

const text = new TextDecoder(), bytes = new TextEncoder();
/** Data of a file on its way without an answer, in frames. */
const WINDOW = 8;
const PART = 64 * 1024;
const CLIP_MS = 2000;

interface Upload {
	/** Data frames without an answer, and who waits for one. */
	inFlight: number;
	room: (() => void) | null;
	resolve: (path: string) => void;
	reject: (e: Error) => void;
}

export interface AgentOptions {
	write: (d: Uint8Array) => void;
	/** The guest sent something that this side must not read: end the connection. */
	drop?: (why: string) => void;
	/** A file from the guest is complete. */
	onFile?: (name: string, data: Blob) => void;
	/** A program of the guest asks for the settings of the page. */
	onSettings?: () => void;
	/** Write the clipboard of the browser. */
	copy?: (text: string) => Promise<void>;
	clipMs?: number;
}

export class Agent {
	/** What the agent of the guest can do; empty until it greets. */
	can: ReadonlySet<string> = new Set();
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
	/** Text of the guest that waits for the next click or key: a browser writes the clipboard only then. */
	#copy: string | null = null;
	#queue: Promise<unknown> = Promise.resolve();
	#files = new Map<number, { name: string; parts: BlobPart[] }>();

	constructor(o: AgentOptions) {
		this.#o = o;
	}

	/** The agent of the guest answers. */
	get up(): boolean {
		return this.can.size > 0;
	}

	/** A new connection, or none. All that waited ends. */
	reset(): void {
		this.can = new Set();
		this.#parts = [];
		this.#have = 0;
		this.#files.clear();
		this.#refused = false;
		for (const done of [...this.#clips.values()]) done(false);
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
		if (this.#refused) return;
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
		const u = this.#uploads.get(id), f = this.#files.get(id);
		switch (type) {
			case "s": return this.#o.onSettings?.();
			case "k": return this.#clips.get(id)?.(true);
			case "c":
				this.#copy = text.decode(d);
				return this.gesture();
			case "a":
				if (!u) return;
				u.inFlight--;
				return u.room?.();
			case "p":
				if (!u) return;
				this.#uploads.delete(id);
				return u.resolve(text.decode(d));
			case "x": return u && this.#fail(id, u, text.decode(d));
			case "f": return void this.#files.set(id, { name: text.decode(d), parts: [] });
			case "d": return void f?.parts.push(d);
			// The guest could not read the file to its end.
			case "z": return void this.#files.delete(id);
			case "e":
				this.#files.delete(id);
				if (f) (this.#o.onFile ?? saveFile)(f.name, new Blob(f.parts));
		}
	}

	/** "VERSION WORD WORD...": the version and what the agent can do. */
	#greet(s: string): void {
		const [version, ...can] = s.split(" ");
		if (Number(version) !== AGENT_VERSION) return this.#refuse(`the desktop agent speaks version ${version}, and this page knows ${AGENT_VERSION}`);
		this.can = new Set(can);
		this.#send("H", 0, String(AGENT_VERSION));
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

	/** The user pressed a key or a button: write what the guest copied. */
	gesture(): void {
		const t = this.#copy;
		if (t === null) return;
		(this.#o.copy ?? ((s) => navigator.clipboard.writeText(s)))(t).then(() => {
			if (this.#copy === t) this.#copy = null;
		}, () => {
			// Not allowed now. The next click or key tries again.
		});
	}

	/** Give the guest this text as its clipboard. Resolves with true when programs can paste it, and with false when the guest did not take it. */
	setClipboard(t: string): Promise<boolean> {
		this.#copy = null;
		const data = bytes.encode(t), id = ++this.#id;
		if (!this.can.has("clipboard") || data.length > MAX_FRAME - 5) return Promise.resolve(false);
		return new Promise((resolve) => {
			const done = (taken: boolean) => {
				clearTimeout(timer);
				this.#clips.delete(id);
				resolve(taken);
			};
			const timer = setTimeout(() => done(false), this.#o.clipMs ?? CLIP_MS);
			this.#clips.set(id, done);
			this.#send("C", id, data);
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
		const p = this.#queue.then(() => this.#give(f));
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

/** Give a file to the download list of the browser. */
export function saveFile(name: string, data: Blob): void {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(data);
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
