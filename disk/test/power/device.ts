// SPDX-License-Identifier: 0BSD
// A block device that records each write (dm-log-writes of Linux), and the
// states that a power cut can leave on it. It needs sudo without a password.
//
// dm-log-writes puts a completed write into its log when the next flush of
// the device completes, and a FUA write at once. So at a cut after entry n:
// all entries before the last flush are there, the FUA entries up to n are
// there, and of the other entries up to the next flush any part is there.

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";

export const FLUSH = 1, FUA = 2, DISCARD = 4, MARK = 8;
const MAGIC = 0x6a736677736872n;

export const sudo = (...args: string[]): string => execFileSync("sudo", ["-n", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** All devices and mounts that this program made, in a file, so that a later run can remove them. */
class Made {
	readonly file: string;
	#list: string[][] = [];

	constructor(file: string) {
		this.file = file;
	}

	add(...undo: string[]): void {
		this.#list.push(undo);
		appendFileSync(this.file, `sudo ${undo.join(" ")}\n`);
	}

	/** Undo the newest entries down to `keep`. */
	undo(keep = 0): void {
		while (this.#list.length > keep) {
			const u = this.#list.at(-1)!;
			for (let i = 0; ; i++) {
				try {
					sudo(...u);
					break;
				} catch (e) {
					// A process that was just killed can still have a file open.
					if (i === 100) throw e;
					execFileSync("sleep", ["0.05"]);
				}
			}
			this.#list.pop();
		}
		if (!this.#list.length) rmSync(this.file, { force: true });
	}

	get length(): number {
		return this.#list.length;
	}
}

export interface Entry {
	sector: number;
	count: number;
	flags: number;
	/** Offset of the data in the log file. */
	at: number;
	mark: string;
}

/** One recording: a file system on a device that logs its writes. */
export class Recorder {
	readonly dir: string;
	readonly name: string;
	readonly mountPoint: string;
	readonly made: Made;
	readonly bytes: number;
	#mapped = 0;

	constructor(dir: string, name: string, bytes: number) {
		this.dir = dir;
		this.name = `bunix-${name}`;
		this.bytes = bytes;
		this.mountPoint = join(dir, "mnt");
		mkdirSync(this.mountPoint, { recursive: true });
		this.made = new Made(join(dir, "undo.sh"));
	}

	#file(name: string, bytes: number): string {
		const p = join(this.dir, name), fd = openSync(p, "w");
		ftruncateSync(fd, bytes);
		closeSync(fd);
		return p;
	}

	#loop(file: string): string {
		const dev = sudo("losetup", "--find", "--show", file);
		this.made.add("losetup", "-d", dev);
		return dev;
	}

	/** Make the device and mount a new ext4 with these options. With `delay` (ms for a read, a write, a flush) it is a slow device without a log. */
	start(mountOptions = "defaults", delay?: number[]): void {
		const data = this.#loop(this.#file("data.img", this.bytes)), sectors = `0 ${this.bytes / 512}`;
		const table = delay ? `${sectors} delay ${delay.map((ms) => `${data} 0 ${ms}`).join(" ")}` : `${sectors} log-writes ${data} ${this.#loop(this.#file("log.img", 16 * 2 ** 30))}`;
		sudo("dmsetup", "create", this.name, "--table", table);
		this.made.add("dmsetup", "remove", this.name);
		const dev = `/dev/mapper/${this.name}`;
		sudo("mkfs.ext4", "-q", "-E", "nodiscard,lazy_itable_init=0,lazy_journal_init=0", "-O", "^metadata_csum_seed", dev);
		sudo("mount", "-o", mountOptions, dev, this.mountPoint);
		this.made.add("umount", this.mountPoint);
		sudo("chown", `${process.getuid!()}`, this.mountPoint);
		this.#mapped = 1;
	}

	/** Everything that is durable now comes before this mark in the log. A mark is one word. */
	mark(text: string): void {
		if (this.#mapped) sudo("dmsetup", "message", this.name, "0", "mark", text);
	}

	/** Remove the device. After this, WriteLog can read the files. */
	end(): void {
		this.#mapped = 0;
		this.made.undo();
	}
}

export class WriteLog {
	readonly dir: string;
	readonly bytes: number;
	readonly entries: Entry[] = [];
	#log: number;
	#base: number;
	/** Entries before this one are in the base image. */
	#done = 0;

	constructor(dir: string, bytes: number) {
		this.dir = dir;
		this.bytes = bytes;
		this.#log = openSync(join(dir, "log.img"), "r");
		this.#base = openSync(join(dir, "base.img"), "w+");
		ftruncateSync(this.#base, bytes);
		const b = Buffer.alloc(4096);
		readSync(this.#log, b, 0, 4096, 0);
		if (b.readBigUInt64LE(0) !== MAGIC) throw new Error("no write log");
		const n = Number(b.readBigUInt64LE(16)), unit = b.readUInt32LE(24);
		let at = unit;
		for (let i = 0; i < n; i++) {
			readSync(this.#log, b, 0, 4096, at);
			const count = Number(b.readBigUInt64LE(8)), flags = Number(b.readBigUInt64LE(16)), len = Number(b.readBigUInt64LE(24));
			at += unit;
			this.entries.push({
				sector: Number(b.readBigUInt64LE(0)) * unit / 512, count: count * unit / 512, flags, at,
				mark: flags & MARK ? b.toString("latin1", 32, 32 + len).replace(/\0.*$/s, "") : "",
			});
			if (!(flags & (DISCARD | MARK))) at += count * unit;
		}
	}

	/** The data of an entry. */
	data(e: Entry): Buffer {
		const b = Buffer.alloc(e.count * 512);
		readSync(this.#log, b, 0, b.length, e.at);
		return b;
	}

	#apply(fd: number, e: Entry, r: (() => number) | null, part: number): void {
		if (e.flags & (DISCARD | MARK) || !e.count) return;
		const b = this.data(e);
		if (!r) {
			writeSync(fd, b, 0, b.length, e.sector * 512);
			return;
		}
		for (let i = 0; i < b.length; i += 512) if (r() < part) writeSync(fd, b, i, 512, e.sector * 512 + i);
	}

	/**
	 * Write the image of a cut after entry n to `file`. The cuts must come in
	 * the order of n. `part` is the part of the writes in the volatile cache
	 * of the device that reached the medium.
	 */
	image(n: number, file: string, r: () => number, part: number): void {
		const es = this.entries;
		let f = n;
		while (f > 0 && !(es[f]!.flags & FLUSH)) f--;
		for (; this.#done < f; this.#done++) this.#apply(this.#base, es[this.#done]!, null, 1);
		rmSync(file, { force: true });
		execFileSync("cp", ["--sparse=always", join(this.dir, "base.img"), file]);
		const fd = openSync(file, "r+");
		try {
			for (let i = f; i < es.length && (i <= n || !(es[i]!.flags & FLUSH)); i++) {
				const e = es[i]!, sure = i <= n && (e.flags & FUA) !== 0;
				// A FUA write after the cut did not complete: its log entry would be there.
				if (sure || !(e.flags & FUA)) this.#apply(fd, e, sure ? null : r, part);
			}
		} finally {
			closeSync(fd);
		}
	}

	/** The last mark at or before entry n that starts with `prefix`, without the prefix. */
	markBefore(n: number, prefix: string): string | null {
		for (let i = n; i >= 0; i--) if (this.entries[i]!.mark.startsWith(prefix)) return this.entries[i]!.mark.slice(prefix.length);
		return null;
	}

	close(): void {
		closeSync(this.#log);
		closeSync(this.#base);
	}
}

/** Images whose file system did not mount before a repair. */
export let repaired = 0;

/**
 * Mount an image (the file system repairs itself from its journal) while fn
 * runs. A cut can also tear the superblock of ext4, which has two sectors and
 * no journal. Then a system runs e2fsck when it starts, and so does this.
 */
export async function withImage<T>(dir: string, file: string, fn: (mountPoint: string) => Promise<T>): Promise<T> {
	mkdirSync(dir, { recursive: true });
	const made = new Made(join(dir, "undo.sh"));
	try {
		const dev = sudo("losetup", "--find", "--show", file);
		made.add("losetup", "-d", dev);
		try {
			sudo("mount", dev, dir + "/mnt");
		} catch {
			const r = spawnSync("sudo", ["-n", "e2fsck", "-fy", dev], { encoding: "utf8" });
			if (r.status! > 1) throw new Error(`e2fsck: ${r.status} ${r.stdout}`);
			repaired++;
			sudo("mount", dev, dir + "/mnt");
		}
		made.add("umount", dir + "/mnt");
		return await fn(dir + "/mnt");
	} finally {
		made.undo();
	}
}

/** Remove what an interrupted run left in `dir`. */
export function clean(dir: string): void {
	const f = join(dir, "undo.sh");
	if (!existsSync(f)) return;
	for (const line of readFileSync(f, "utf8").trim().split("\n").reverse()) {
		try {
			sudo(...line.split(" ").slice(1));
		} catch {}
	}
	writeFileSync(f, "");
}
