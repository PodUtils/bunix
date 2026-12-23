// SPDX-License-Identifier: 0BSD
// The page's side of the desktop agent (guest/agent.c): the clipboard, files
// in both directions, the size of the screen and the keyboard layout.
//
// A frame is: length of the rest (u32, little endian), type (1 byte), data.
// Lower-case types come from the guest.

const enum T {
	/** Text for the clipboard of the guest; answered with "k". */
	Clip = "C",
	/** "WIDTH HEIGHT DPI" */
	Size = "S",
	/** "LAYOUT VARIANT" of xkeyboard-config */
	Layout = "K",
	/** The name of a file that comes, then Data frames, then End. Answered with "p" PATH or "x" WHY. */
	File = "F",
	Data = "D",
	End = "E",
}

const text = new TextDecoder(), bytes = new TextEncoder();
/** Data of a file on its way without an answer, in frames. */
const WINDOW = 8;
const PART = 64 * 1024;

export class Agent {
	/** The agent of the guest answers. */
	up = false;
	/** A file from the guest is complete. */
	onFile: (name: string, data: Blob) => void = saveFile;
	#write: (d: Uint8Array) => void;
	#buffer = new Uint8Array(0);
	/** What the guest must know when it starts again. */
	#size = "";
	#layout = "";
	#clipDone: (() => void) | null = null;
	/** Text of the guest that waits for the next click or key: a browser writes the clipboard only then. */
	#copy: string | null = null;
	#uploads: Promise<unknown> = Promise.resolve();
	/** Data frames without an answer, and who waits for one. */
	#inFlight = 0;
	#room: (() => void) | null = null;
	#path: { resolve: (p: string) => void; reject: (e: Error) => void } | null = null;
	#file: { name: string; parts: BlobPart[] } | null = null;

	constructor(write: (d: Uint8Array) => void) {
		this.#write = write;
	}

	/** A new connection, or none. */
	reset(up = false): void {
		this.up = up;
		this.#buffer = new Uint8Array(0);
		this.#file = null;
		this.#clipDone?.();
		this.#path?.reject(new Error("the desktop ended"));
		this.#path = null;
		this.#inFlight = 0;
		this.#room?.();
		if (!up) return;
		if (this.#size) this.#send(T.Size, this.#size);
		if (this.#layout) this.#send(T.Layout, this.#layout);
	}

	#send(type: T, data: Uint8Array | string = ""): void {
		if (!this.up) return;
		const d = typeof data === "string" ? bytes.encode(data) : data, f = new Uint8Array(5 + d.length);
		new DataView(f.buffer).setUint32(0, d.length + 1, true);
		f[4] = type.charCodeAt(0);
		f.set(d, 5);
		this.#write(f);
	}

	receive(d: Uint8Array): void {
		const b = new Uint8Array(this.#buffer.length + d.length);
		b.set(this.#buffer);
		b.set(d, this.#buffer.length);
		let at = 0;
		for (const dv = new DataView(b.buffer); at + 5 <= b.length;) {
			const n = dv.getUint32(at, true);
			if (at + 4 + n > b.length) break;
			this.#frame(String.fromCharCode(b[at + 4]!), b.slice(at + 5, at + 4 + n));
			at += 4 + n;
		}
		this.#buffer = b.slice(at);
	}

	#frame(type: string, d: Uint8Array<ArrayBuffer>): void {
		switch (type) {
			case "k": return this.#clipDone?.();
			case "c":
				this.#copy = text.decode(d);
				return this.gesture();
			case "a":
				this.#inFlight--;
				return this.#room?.();
			case "p":
				this.#path?.resolve(text.decode(d));
				return void (this.#path = null);
			case "x":
				this.#path?.reject(new Error(text.decode(d)));
				return void (this.#path = null);
			case "f": return void (this.#file = { name: text.decode(d), parts: [] });
			case "d": return void this.#file?.parts.push(d);
			case "e": {
				const f = this.#file;
				this.#file = null;
				if (f) this.onFile(f.name, new Blob(f.parts));
			}
		}
	}

	/** The user pressed a key or a button: write what the guest copied. */
	gesture(): void {
		const t = this.#copy;
		if (t === null) return;
		navigator.clipboard?.writeText(t).then(() => {
			if (this.#copy === t) this.#copy = null;
		}, () => {
			// Not allowed now. The next click or key tries again.
		});
	}

	/** Give the guest this text as its clipboard. Resolves when programs can paste it. */
	setClipboard(t: string): Promise<void> {
		this.#copy = null;
		if (!this.up) return Promise.resolve();
		return new Promise((resolve) => {
			const timer = setTimeout(() => this.#clipDone?.(), 2000);
			this.#clipDone = () => {
				clearTimeout(timer);
				this.#clipDone = null;
				resolve();
			};
			this.#send(T.Clip, t);
		});
	}

	size(width: number, height: number, dpi: number): void {
		this.#send(T.Size, (this.#size = `${width} ${height} ${dpi}`));
	}

	layout(layout: string, variant = ""): void {
		this.#send(T.Layout, (this.#layout = `${layout} ${variant}`));
	}

	/** Put a file into ~/Downloads of the guest. Resolves with its path. */
	upload(f: File): Promise<string> {
		const p = this.#uploads.then(async () => {
			if (!this.up) throw new Error("the desktop does not run");
			const done = new Promise<string>((resolve, reject) => (this.#path = { resolve, reject }));
			done.catch(() => {});
			this.#send(T.File, f.name);
			for (let at = 0; at < f.size && this.#path; at += PART) {
				const part = new Uint8Array(await f.slice(at, at + PART).arrayBuffer());
				while (this.#inFlight >= WINDOW) await new Promise<void>((r) => (this.#room = r));
				this.#inFlight++;
				this.#send(T.Data, part);
			}
			this.#send(T.End);
			return done;
		});
		this.#uploads = p.catch(() => {});
		return p;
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
