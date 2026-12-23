// SPDX-License-Identifier: 0BSD
// A Backend on a directory of plain files, for a native program and for
// power-cut tests without a browser.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { DiskInUseError, type Backend, type Home, type SyncFile } from "./backend.ts";
import { CURRENT, SUPER } from "./format.ts";

const hostError = (e: unknown): unknown => {
	const code = (e as NodeJS.ErrnoException)?.code;
	const name = code === "ENOSPC" || code === "EDQUOT" ? "QuotaExceededError" : code === "ENOENT" ? "NotFoundError" : null;
	return name ? Object.assign(new Error((e as Error).message, { cause: e }), { name }) : e;
};

function call<T>(fn: () => T): T {
	try {
		return fn();
	} catch (e) {
		throw hostError(e);
	}
}

/** Node has no file locks. A socket name is free again when its process ends, also after a kill. */
function lock(dir: string): Promise<Server | null> {
	const id = createHash("sha256").update(fs.realpathSync(dir)).digest("hex").slice(0, 32);
	const name = process.platform === "win32" ? `\\\\.\\pipe\\web-disk-${id}` : process.platform === "linux" ? `\0web-disk-${id}` : null;
	if (!name) return Promise.resolve(null);
	return new Promise((done, fail) => {
		const s = createServer((c) => c.destroy());
		s.once("error", (e: NodeJS.ErrnoException) => fail(e.code === "EADDRINUSE" ? new DiskInUseError(`${dir}: a different process has the disk open`) : e));
		s.listen({ path: name, exclusive: true }, () => {
			s.unref();
			done(s);
		});
	});
}

/** Make the names in a directory durable. Windows cannot do this; NTFS has its names in a journal. */
function syncDir(dir: string): void {
	if (process.platform === "win32") return;
	const fd = fs.openSync(dir, "r");
	try {
		call(() => fs.fsyncSync(fd));
	} finally {
		fs.closeSync(fd);
	}
}

/** The directory of a disk (home.ts), which must exist. */
export function nodeHome(home: string): Home {
	return {
		top: nodeFiles(home),
		async dirs() {
			return fs.readdirSync(home, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
		},
		async dir(name, create) {
			const path = join(home, name);
			call(() => (create ? fs.mkdirSync(path, { recursive: true }) : fs.accessSync(path)));
			const be = nodeFiles(path);
			return { ...be, async syncNames() {
				syncDir(path);
				syncDir(home);
			} };
		},
		async removeDir(name) {
			const path = join(home, name);
			if (!fs.existsSync(path)) return;
			const mine = await lock(path);
			try {
				call(() => fs.rmSync(path, { recursive: true, force: true }));
			} finally {
				mine?.close();
			}
		},
	};
}

/** A Backend on the directory `dir`, which must exist. */
export function nodeFiles(dir: string): Backend {
	const open = new Set<string>();
	return {
		async list() {
			return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
		},
		async open(name, create): Promise<SyncFile> {
			if (open.has(name)) throw new DiskInUseError(`${name}: open`);
			open.add(name);
			let fd = -1, server: Server | null = null;
			try {
				if (name === SUPER || name === CURRENT) server = await lock(dir);
				fd = call(() => fs.openSync(join(dir, name), create ? fs.constants.O_RDWR | fs.constants.O_CREAT : fs.constants.O_RDWR, 0o600));
			} catch (e) {
				server?.close();
				open.delete(name);
				throw e;
			}
			return {
				read: (buf, { at }) => call(() => fs.readSync(fd, buf, 0, buf.length, at)),
				write: (buf, { at }) => call(() => fs.writeSync(fd, buf, 0, buf.length, at)),
				truncate: (size) => call(() => fs.ftruncateSync(fd, size)),
				getSize: () => fs.fstatSync(fd).size,
				flush: () => call(() => fs.fdatasyncSync(fd)),
				close() {
					if (fd < 0) return;
					fs.closeSync(fd);
					fd = -1;
					server?.close();
					open.delete(name);
				},
			};
		},
		async size(name) {
			return call(() => fs.statSync(join(dir, name)).size);
		},
		async remove(name) {
			fs.rmSync(join(dir, name), { force: true });
		},
		async syncNames() {
			syncDir(dir);
		},
	};
}
