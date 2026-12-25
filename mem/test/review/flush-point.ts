// SPDX-License-Identifier: 0BSD
// Hold one completed disk flush before the block driver receives its answer.
import { SegDevice } from "../../../disk/src/device.ts";
import { Vm } from "../../src/vm.ts";
import "../../../app/src/vm-worker.ts";

const channel = new BroadcastChannel("flush-point");
const onReturn = new URL(location.href).searchParams.has("return");
let vm: Vm | undefined, armed = onReturn;
const start = Vm.start;
Vm.start = async (...args) => vm = await start.apply(Vm, args);
channel.onmessage = e => {
	if (e.data === "arm" && vm) {
		armed = true;
		channel.postMessage("armed");
	}
};

const flush = SegDevice.prototype.flush;
SegDevice.prototype.flush = function () {
	const result = flush.call(this);
	if (!armed || !vm || onReturn && (vm.report.how !== "resumed" || vm.stats().saved)) return result;
	armed = false;
	const instance = vm.kernel, kernel = instance.kernel;
	return Promise.resolve(result).then(async () => {
		// The durable data is ready. The submit promise still belongs to the driver.
		const point = kernel.snapshotPoint;
		const entries: { result: number; inflight: number; done: number }[] = [];
		kernel.snapshotPoint = function (...args) {
			entries.push({ result: args[0], inflight: this.block.inflight, done: this.block.done.length });
			return point.apply(this, args);
		};
		let commit = false, timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const inflight = kernel.block.inflight;
			const attempt = instance.snapshot({ inPlace: true, dropCaches: false, commit: async () => {
				commit = true;
				throw new Error("end the probe and resume the guest");
			} }).then(() => "snapshot completed", (e: Error) => e.message);
			const deadline = new Promise<string>(resolve => {
				timer = setTimeout(() => resolve("still waiting for the flush"), 8000);
			});
			const outcome = await Promise.race([attempt, deadline]);
			channel.postMessage({ inflight, entries, commit, outcome });
		} finally {
			clearTimeout(timer);
			kernel.snapshotPoint = point;
		}
	});
};
