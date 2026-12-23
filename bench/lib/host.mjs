// SPDX-License-Identifier: 0BSD
// Small helpers that work on each operating system.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { cpus, release, totalmem, type } from "node:os";
import { promisify } from "node:util";

export const run = promisify(execFile);
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** The monotonic clock of the host, in ms. */
export const now = () => Number(process.hrtime.bigint()) / 1e6;
export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

export async function sha256File(path) {
	const h = createHash("sha256");
	for await (const part of createReadStream(path)) h.update(part);
	return h.digest("hex");
}

export const hostInfo = () => ({ os: type(), kernel: release(), cpu: cpus()[0]?.model.trim(), cpus: cpus().length, memoryBytes: totalmem() });
