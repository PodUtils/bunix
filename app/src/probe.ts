// SPDX-License-Identifier: 0BSD
// Questions about the browser that only a worker can answer: can it write a
// file at once (OPFS with synchronous access), and how fast is its wasm.

/** Turns of the test loop in a second. Below it, the browser interprets wasm and does not compile it. */
export const SPEED_INTERPRETER = 60e6;

export interface Probe {
	/** Null: files work. Else the name of the error. */
	files: string | null;
	/** Turns of the test loop in each second; 0: wasm does not run. */
	speed: number;
	/** The browser can wait in the middle of a wasm call (JSPI), also in a worker. */
	jspi: boolean;
}

/** Bytes of a module with f(n): n turns of a multiply and an add on one number. */
export function loopModule(): Uint8Array<ArrayBuffer> {
	const code = [
		1, 1, 0x7f, // one local of the type i32
		0x03, 0x40, // loop
		0x20, 1, 0x41, 0xed, 0x9c, 0x99, 0x8e, 0x04, 0x6c, 0x41, 0xb9, 0xe0, 0x00, 0x6a, 0x21, 1, // x = x * 1103515245 + 12345
		0x20, 0, 0x41, 0x7f, 0x6a, 0x22, 0, 0x0d, 0, // n = n - 1; again if it is not 0
		0x0b, 0x20, 1, 0x0b,
	];
	return new Uint8Array([
		0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
		1, 6, 1, 0x60, 1, 0x7f, 1, 0x7f,
		3, 2, 1, 0,
		7, 5, 1, 1, 0x66, 0, 0,
		10, code.length + 2, 1, code.length, ...code,
	]);
}

/** Turns in each second, from about `ms` of work. The first part warms the compiler up. */
export function wasmSpeed(ms = 150): number {
	const f = new WebAssembly.Instance(new WebAssembly.Module(loopModule())).exports.f as (n: number) => number;
	const end = performance.now() + ms;
	let n = 20_000, best = 0;
	while (performance.now() < end) {
		const t = performance.now();
		f(n);
		const took = performance.now() - t;
		if (took > 2) best = Math.max(best, n / took * 1000);
		if (took < 10) n *= 2;
	}
	return best;
}

async function files(): Promise<string | null> {
	const name = `probe-${Math.random().toString(36).slice(2)}`;
	try {
		const root = await navigator.storage.getDirectory(), f = await root.getFileHandle(name, { create: true });
		try {
			const h = await (f as unknown as { createSyncAccessHandle(): Promise<{ write(b: Uint8Array): number; flush(): void; close(): void }> }).createSyncAccessHandle();
			h.write(new Uint8Array(4096));
			h.flush();
			h.close();
		} finally {
			await root.removeEntry(name).catch(() => {});
		}
		return null;
	} catch (e) {
		return (e as Error)?.name ?? "Error";
	}
}

const scope = globalThis as unknown as { document?: unknown; onmessage: unknown; postMessage(m: Probe): void };
if (typeof scope.document === "undefined" && "WorkerGlobalScope" in globalThis) scope.onmessage = async () => {
	const jspi = typeof WebAssembly === "object" && "Suspending" in WebAssembly && "promising" in WebAssembly;
	let speed = 0;
	try {
		speed = wasmSpeed();
		// A PC that is busy with something else also gives a small number. Look again, longer.
		for (let i = 0; i < 3 && speed < SPEED_INTERPRETER; i++) speed = Math.max(speed, wasmSpeed(300));
	} catch {}
	scope.postMessage({ files: await files(), speed, jspi });
};
