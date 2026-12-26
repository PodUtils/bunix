// SPDX-License-Identifier: 0BSD
// Stop one storage operation of the first save in this worker.
import { SegDevice } from "../../../disk/src/device.ts";
import { Hold } from "../../../disk/src/hold.ts";
import { Vm } from "../../src/vm.ts";
import type { SnapMeta } from "../../src/guard.ts";
import { SnapFile } from "../../src/snapfile.ts";
import { FRAME_HEAD } from "../../src/codec.ts";
import { DATA } from "../../src/snaphead.ts";
import { traceReturnBlocks } from "./return-blocks.ts";
import { startRetainedCopy } from "./retained-start.ts";
import { checkReopenedByte } from "./reopen-byte.ts";
import { traceFlushedRanges } from "./flush-witness.ts";
import { traceReturnWrites } from "./return-writes.ts";
import "../../../app/src/vm-worker.ts";

const query = new URL(location.href).searchParams;
if (query.has("retained-copy")) startRetainedCopy();
if (query.has("reopen")) checkReopenedByte();
const phase = query.get("phase");
const compare = query.has("blocks") ? traceReturnBlocks(query.has("durable") ? traceFlushedRanges() : undefined) : undefined;
const writes = query.has("writes") || phase === "pending" || phase === "flushed" ? traceReturnWrites() : undefined;
let first = true, saving = false, reached = false;
let generations: string;
function stop(step: string) {
	if ((!saving && step !== "pending" && step !== "flushed") || reached || step !== phase) return;
	reached = true;
	const request = new XMLHttpRequest();
	request.open("GET", "/tools/pair-stop/" + step, false);
	request.setRequestHeader("X-Pair-Generations", generations);
	request.send();
}

// Stop at the first completed flush of a changed disk, before the next save.
if (phase === "flushed") {
	const flush = SegDevice.prototype.flush;
	const open = SnapFile.open;
	let snap: SnapFile | undefined;
	SnapFile.open = async (...args) => snap = await open(...args);
	SegDevice.prototype.flush = function () {
		const done = () => {
			const current = this.snapshotState();
			const previous = snap?.meta<SnapMeta>()?.disks.find(d => d.identity === current.identity);
			if (!previous || previous.gen === current.gen || reached) return;
			generations = JSON.stringify({ before: previous.gen, after: current.gen, writes: writes!() });
			stop("flushed");
		};
		const result = flush.call(this);
		if (result) return result.then(done);
		done();
	};
}

// A pending write has no seal. Check the VM and the guest flush count at the cut.
if (phase === "pending") {
	let restored: Vm | undefined;
	const start = Vm.start, pass = Hold.prototype.pass;
	Vm.start = async (...args) => {
		restored = await start(...args);
		// Exercise the former fast-start branch on every test PC.
		if (query.has("activated-close")) restored.report.ms = 400;
		return restored;
	};
	Hold.prototype.pass = function (bytes, change) {
		const result = pass.call(this, bytes, change);
		if (!reached && this.waits && restored?.untouched) {
			generations = JSON.stringify({ how: restored.report.how, pending: true, writes: writes!() });
			stop("pending");
		}
		return result;
	};
}

let loading = false;
const failSize = query.has("fail-size"), stallFrame = query.has("stall-frame");
const failReject = query.has("fail-reject");
let badFrameOnce = query.has("once-frame");
let badMetaOnce = query.has("once-meta");
if (stallFrame || failSize || failReject || badFrameOnce || badMetaOnce) {
	const load = SnapFile.prototype.load;
	SnapFile.prototype.load = async function (...args) {
		loading = true;
		try { return await load.apply(this, args); }
		finally { loading = false; }
	};
}
const open = SnapFile.open;
SnapFile.open = (dir, codec, wait) => open.call(SnapFile, {
	...dir,
	async open(...args) {
		const f = await dir.open(...args);
		let last: "head" | "body" | undefined;
		return {
			read(buf, opts) {
				if (loading && stallFrame && opts.at >= DATA && buf.length === FRAME_HEAD) return 0;
				const n = f.read(buf, opts);
				// Replay reads the JSON metadata before it reads the first frame.
				if (loading && badMetaOnce && opts.at >= DATA && n && buf[0] === 0x7b) {
					self.postMessage({ t: "log", msg: "test changed one RAM metadata read" });
					buf[0] ^= 1;
					badMetaOnce = false;
				}
				if (loading && (failReject || badFrameOnce) && opts.at >= DATA && n === FRAME_HEAD) {
					if (badFrameOnce) self.postMessage({ t: "log", msg: "test changed one RAM frame read" });
					buf[0]! ^= 1;
					badFrameOnce = false;
				}
				return n;
			},
			close: f.close.bind(f),
			getSize() {
				if (loading && failSize) throw new DOMException("file size unavailable", "NotReadableError");
				return f.getSize();
			},
			truncate: f.truncate.bind(f),
			write(bytes, opts) {
				if (failReject && opts.at < DATA && bytes[0] === 0) throw new DOMException("cannot clear the head", "NotReadableError");
				// A cleared slot has zero magic. It does not publish a pair.
				last = opts.at >= DATA ? "body" : bytes[0] === 0x42 ? "head" : undefined;
				if (last) stop(last + "-write");
				return f.write(bytes, opts);
			},
			flush() {
				if (last) stop(last + "-flush");
				f.flush();
				if (last === "head") stop("published");
				last = undefined;
			},
		};
	},
}, codec, wait);

const save = SnapFile.prototype.save;
SnapFile.prototype.save = async function (...args) {
	if (query.has("activated-close") && reached) throw new DOMException("test disk is full", "QuotaExceededError");
	saving = first;
	first = false;
	try {
		if (saving) {
			const previous = this.meta<SnapMeta>();
			const next = args[2] as SnapMeta;
			generations = JSON.stringify({ previous: previous?.disks.map(d => d.gen), sealed: next.disks.map(d => d.gen), writes: writes?.(), blocks: compare ? await compare(previous, next) : undefined });
		}
		stop("sealed");
		return await save.apply(this, args);
	} finally {
		saving = false;
	}
};
