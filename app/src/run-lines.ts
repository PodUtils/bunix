// SPDX-License-Identifier: 0BSD
// Runs a program of the guest and gives each line that it writes at once. The
// SDK's exec() gives the output at the end only, and an installation takes
// minutes. It counts as a session, so no save cuts it off.

import type { Vm } from "../../mem/src/vm.ts";

export interface RunOrder {
	id: number;
	file: string;
	args: string[];
	/** End the program when it writes nothing for this long (ms). */
	silence: number;
}
/** Its exit code; null: a signal ended it, or the silence. */
export interface RunEnd {
	code: number | null;
	silent: boolean;
}

/** A program that writes without a line end must not fill the memory. */
const LONG = 8192;

export async function lines(s: ReadableStream<Uint8Array>, each: (line: string) => void): Promise<void> {
	const r = s.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).getReader();
	let have = "";
	for (;;) {
		const { value, done } = await r.read();
		have += value ?? "";
		const all = have.split(/\r?\n|\r/);
		have = all.pop()!;
		if (done || have.length > LONG) {
			all.push(have);
			have = "";
		}
		for (const l of all) if (l) each(l.slice(0, LONG));
		if (done) return;
	}
}

export function runLines(vm: Vm, o: RunOrder, tell: (id: number, fd: 1 | 2, line: string) => void): Promise<RunEnd> {
	return vm.session(async () => {
		const p = await vm.kernel.spawn(o.file, o.args, { pty: false, user: "root" });
		let silent = false, last = performance.now();
		const watch = setInterval(() => {
			if (performance.now() - last < o.silence) return;
			silent = true;
			p.kill("SIGKILL");
			void p.close().catch(() => {});
		}, 1000);
		const each = (fd: 1 | 2) => (line: string) => {
			last = performance.now();
			tell(o.id, fd, line);
		};
		try {
			void p.stdin.close().catch(() => {});
			await Promise.all([lines(p.stdout, each(1)), lines(p.stderr, each(2))]);
			await p.ended;
			return { code: silent ? null : p.exitCode, silent };
		} finally {
			clearInterval(watch);
		}
	});
}
