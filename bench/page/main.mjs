// SPDX-License-Identifier: 0BSD
// The page of a guest that uses the kernel SDK. The options are in the hash of
// the URL as JSON. The page boots at once, so that the boot time starts at the
// navigation, and not at a message of the harness. Every time is from
// performance.now() of this page. The clock of the guest is never read.
const o = JSON.parse(decodeURIComponent(location.hash.slice(1)));
const tail = { text: "", add(s) { this.text = (this.text + s).slice(-8000); } };
let vm;

async function start() {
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

async function shutdown() {
	await vm.exec("/bin/sh", ["-c", "sync"], { user: "root" });
	vm.exec("/bin/sh", ["-c", "poweroff"], { user: "root" }).catch(() => {});
	return (await vm.exited).kind;
}

const booted = start();
booted.catch(() => {});
globalThis.bench = { booted, exec, shutdown, stats: async () => vm.stats(), console: () => tail.text };
