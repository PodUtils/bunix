// SPDX-License-Identifier: 0BSD
import { type as typeKeys } from "./typing.mjs";
// The page of a guest that uses the kernel SDK. The options are in the hash of
// the URL as JSON. The page boots at once, so that the boot time starts at the
// navigation, and not at a message of the harness. Every time is from
// performance.now() of this page. The clock of the guest is never read.
const o = JSON.parse(decodeURIComponent(location.hash.slice(1)));
const tail = { text: "", add(s) { this.text = (this.text + s).slice(-8000); } };
let vm;
let packs = Promise.resolve(null);

/** Code translated ahead of time: as in the product, the machine never waits for it. */
async function addPacks(modules) {
	await vm.addPacks(await modules);
	const ms = performance.now();
	const p = (await vm.stats()).packs;
	if (!p?.active || p.errors?.length) throw new Error(`the packs are not in use: ${JSON.stringify(p)}`);
	return { ms, active: p.active };
}

async function start() {
	const modules = Promise.all((o.packs ?? []).map((u) => WebAssembly.compileStreaming(fetch(u))));
	modules.catch(() => {});
	const sdk = await import(o.sdk);
	const marks = { sdk: performance.now() };
	// The rules of the unkernel page: half of the threads, at most 4, and one
	// CPU below 4 threads.
	const half = Math.min(4, Math.floor(navigator.hardwareConcurrency / 2));
	const cpus = o.cpus ?? (half >= 2 ? half : 1);
	const memoryMiB = o.memoryMiB ?? sdk.autoMemoryMiB().mib;
	const abs = (u) => new URL(u, location.href).href;
	vm = await sdk.createKernel({
		worker: true,
		...(o.kernel ? { kernel: abs(o.kernel) } : {}),
		cpus: cpus > 1 ? cpus : undefined,
		memoryMiB,
		distro: abs(o.distro),
		disks: [
			{ kind: "data", template: "bundled", backend: "opfs", ...(o.diskBytes ? { size: o.diskBytes } : {}) },
			...(o.tools ? [{ kind: "http", url: abs(o.tools), readOnly: true }] : []),
		],
		log: (m) => tail.add(`[host] ${m}\n`),
	});
	marks.kernel = performance.now();
	if (o.packs?.length) packs = addPacks(modules);
	packs.catch(() => {});
	const text = new TextDecoder();
	vm.onOutput((b) => tail.add(text.decode(b, { stream: true })));
	const first = await exec("echo ok-$((6*7))");
	if (first.stdout !== "ok-42\n") throw new Error(`the first command gave ${JSON.stringify(first)}`);
	marks.answered = performance.now();
	const st = await vm.stats();
	if (st.cpus !== cpus) throw new Error(`the guest has ${st.cpus} CPUs, not ${cpus}`);
	return { marks, cpus, memoryMiB, isolated: crossOriginIsolated, threads: navigator.hardwareConcurrency, deviceMemory: navigator.deviceMemory, transport: vm.transport };
}

async function exec(cmd) {
	const t0 = performance.now();
	const r = await vm.exec("/bin/sh", ["-c", cmd], { user: "root", cwd: "/", env: { LC_ALL: "C" } });
	return { ms: performance.now() - t0, stdout: r.stdout, stderr: r.stderr, exit: r.exitCode ?? `signal ${r.signal}` };
}

/**
 * Run a program in a terminal that draws with xterm.js, and type. A key is on
 * the screen at the frame after xterm.js took the output.
 */
async function type(file, args, keys) {
	const { Terminal } = await import(o.xterm);
	const term = new Terminal({ cols: 120, rows: 40, allowProposedApi: true });
	document.body.replaceChildren();
	term.open(document.body);
	// xterm.js answers the questions of the program (cursor, colours), as in real use.
	const pty = await vm.spawn(file, args, { user: "root", cwd: "/root", cols: 120, rows: 40, env: { LC_ALL: "C.UTF-8" } });
	term.onData((d) => pty.write(d));
	const frame = () => new Promise((done) => requestAnimationFrame(() => {
		const { port1, port2 } = new MessageChannel();
		port1.onmessage = done; // after the frame
		port2.postMessage(0);
	}));
	const listen = async (f) => {
		for await (const bytes of pty.output) f(bytes);
	};
	const show = (bytes) => new Promise((done) => term.write(bytes, done)).then(frame);
	return typeKeys({ send: (t) => pty.write(t), listen, show, screen: "xterm.js" }, keys, pty.ended);
}

async function shutdown() {
	await vm.exec("/bin/sh", ["-c", "sync"], { user: "root" });
	vm.exec("/bin/sh", ["-c", "poweroff"], { user: "root" }).catch(() => {});
	return (await vm.exited).kind;
}

const booted = start();
booted.catch(() => {});
globalThis.bench = { booted, packs: () => packs, exec, type, shutdown, stats: async () => vm.stats(), console: () => tail.text };
