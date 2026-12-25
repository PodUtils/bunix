// SPDX-License-Identifier: 0BSD
// Bundle this test entry in a separate pack in place of the VM worker.
import "../../../app/src/vm-worker.ts";
import { CHUNK } from "../../../mem/src/chunkstore.ts";
import { CachedImage } from "../../../mem/src/image.ts";

const read = CachedImage.prototype.read;
const seen = new WeakMap<CachedImage, Set<number>>();
CachedImage.prototype.read = function (offset, views) {
	const length = views.reduce((sum, view) => sum + view.byteLength, 0);
	if (length > 0) {
		let chunks = seen.get(this);
		if (!chunks) {
			chunks = new Set();
			seen.set(this, chunks);
		}
		const fresh = [];
		const end = Math.ceil((offset + length) / CHUNK);
		for (let i = Math.floor(offset / CHUNK); i < end; i++) {
			if (chunks.has(i)) continue;
			chunks.add(i);
			fresh.push(i);
		}
		if (fresh.length) console.debug("GuestDiskRead " + JSON.stringify({ digest: this.store.id!.sha256, unit: CHUNK, fresh }));
	}
	return read.call(this, offset, views);
};

// Mark the real setup check at the worker boundary. Other guest jobs can run during it.
type Request = import("../../../mem/src/serve-vm.ts").ToVm;
type Reply = import("../../../mem/src/serve-vm.ts").FromVm;
const worker = globalThis as unknown as {
	onmessage(event: MessageEvent<Request>): void;
	postMessage(message: Reply, transfer?: Transferable[]): void;
};
const receive = worker.onmessage.bind(worker);
const send = worker.postMessage.bind(worker);
let checking: number | undefined;
worker.onmessage = event => {
	const m = event.data;
	if (m.t === "call" && m.op === "run") {
		const { args } = m.arg as { args: string[] };
		if (args.length === 5 && args[2] === "try" && args[3] === "firefox-esr" && args[4] === "--version") {
			checking = m.id;
			console.debug("GuestFirefoxCheck start");
		}
	}
	receive(event);
};
worker.postMessage = (m, transfer) => {
	if (m.t === "reply" && m.id === checking) {
		console.debug("GuestFirefoxCheck end");
		checking = undefined;
	}
	send(m, transfer);
};
