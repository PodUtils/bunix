// SPDX-License-Identifier: 0BSD
// Name the host event that resumes a frozen test VM. Do not log guest data.
import { SegDevice } from "../../../disk/src/device.ts";
import { Vm } from "../../src/vm.ts";
import type { FromVm, ToVm } from "../../src/serve-vm.ts";
import "../../../app/src/vm-worker.ts";

const scope = globalThis as unknown as { onmessage: (e: MessageEvent<ToVm>) => void; postMessage(m: FromVm, transfer?: Transferable[]): void };
const send = scope.postMessage.bind(scope);
scope.postMessage = (m, transfer) => {
	if (m.t === "woke") send({ t: "log", msg: "wake-source automatic " + m.why });
	send(m, transfer);
};
const receive = scope.onmessage;
let message: string | null = null;
scope.onmessage = event => {
	const m = event.data;
	message = m.t === "call" ? m.op : m.t;
	if (m.t === "call" && m.op === "exec") {
		const op = (m.arg as { args?: string[] } | null)?.args?.at(-1);
		if (["resume", "checkpoint", "ready", "suspend"].includes(op ?? "")) message += "/" + op;
	}
	try { receive.call(scope, event); }
	finally { message = null; }
};

const irqNames = ["", "console", "network", "block", "sync", "input", "vsock", "shm", "snapshot", "", "virtio", "drop-caches"];
const start = Vm.start;
Vm.start = async (...args) => {
	const vm = await start(...args), log = args[2];
	const tell = (what: string) => log("wake-source " + what + " at " + Date.now());
	const kernel = vm.kernel.kernel, held = kernel.onHeldIrq;
	let irq = 0, firstChange = false;
	kernel.onHeldIrq = bits => {
		irq = bits;
		try { held?.(bits); }
		finally { irq = 0; }
	};
	const thaw = vm.thaw.bind(vm);
	vm.thaw = () => {
		tell("thaw message=" + (message ?? "none") + " irq=" + irq + " " + irqNames.filter((name, bit) => name && (irq & (1 << bit))).join("+"));
		firstChange = true;
		return thaw();
	};
	function watch<T extends unknown[], R>(op: string, fn: (this: SegDevice, ...params: T) => R) {
		return function (this: SegDevice, ...params: T) {
			if (firstChange) { firstChange = false; tell("first disk request " + op); }
			return fn.apply(this, params);
		};
	}
	const disk = SegDevice.prototype;
	disk.write = watch("write", disk.write);
	disk.discard = watch("discard", disk.discard);
	disk.writeZeroes = watch("writeZeroes", disk.writeZeroes);
	const freeze = vm.freeze.bind(vm);
	vm.freeze = async (signal, options) => {
		const result = await freeze(signal, options);
		if (options?.park) tell("park");
		return result;
	};
	return vm;
};
