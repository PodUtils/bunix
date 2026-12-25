// SPDX-License-Identifier: 0BSD
// Only writes in a resumed kernel wait. Reads and initial boot use the real drive.
// The shared counters hold the switch, bytes, calls, resumed flag, microseconds
// waited, in-flight bytes, and milliseconds to WRITTEN and SAVED after save-now.
// The last four hold worker ages at a new disk generation write, snapshot head
// write, head flush and generation flush, respectively. Zero means unobserved.
import assert from "node:assert/strict";

const worker = (rate, trackPublication, full) => `
let cell, clock, status, firstWrite, bootAt, active = false;
const tracked = ${trackPublication};
const decoder = new TextDecoder();
const before = new Map(), flushes = new WeakMap(), snapshots = new WeakSet();
if (${full}) {
	const files = FileSystemFileHandle.prototype, open = files.createSyncAccessHandle;
	files.createSyncAccessHandle = async function(...args) {
		const handle = await open.apply(this,args);
		if (this.name === "snapshot" || this.name === "snapshot-2") snapshots.add(handle);
		return handle;
	};
}
function header(data, at = 0) {
	if (!ArrayBuffer.isView(data) || data.byteLength < at + 4096) return null;
	const b = new Uint8Array(data.buffer, data.byteOffset + at, 4096);
	if (b[0] !== 83 && b[0] !== 66) return null;
	const magic = decoder.decode(b.subarray(0,8));
	if (magic === "BXSNAP\\r\\n") return {snap:true};
	if (magic !== "SEGLOG\\r\\n") return null;
	const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), size = dv.getUint32(32,true);
	if (!size || size > 4096-64) return null;
	try { return JSON.parse(decoder.decode(b.subarray(64,64+size))); } catch { return null; }
}
function mark(index) {
	if (!cell || !active) return;
	Atomics.compareExchange(cell,index,0,Math.max(1, Math.round(performance.now()-bootAt)));
}
addEventListener("message", ({data}) => {
	if (data.t === "save-now") {
		status = data.done;
		firstWrite = performance.now();
	}
	if (data.t === "boot" && data.reviewDrive) {
		cell = data.reviewDrive;
		clock = new Int32Array(new SharedArrayBuffer(4));
	}
}, true);
const store = Atomics.store;
Atomics.store = (word, index, value) => {
	const result = store(word, index, value);
	if (word === status && cell) {
		const ms = Math.round(performance.now()-firstWrite);
		if (value === 3) store(cell, 6, ms);
		if (value === 1) store(cell, 7, ms);
	}
	return result;
};
const send = self.postMessage.bind(self);
self.postMessage = (m, ...args) => {
	if (m?.t === "boot" && m.ok && cell) {
		active = m.report.how === "resumed";
		bootAt = performance.now();
		Atomics.store(cell, 3, Number(active));
	}
	return send(m, ...args);
};
const proto = FileSystemSyncAccessHandle.prototype, write = proto.write;
if (tracked) {
	const read = proto.read, flush = proto.flush;
	proto.read = function(data,...args) {
		const n = read.call(this,data,...args);
		if (!bootAt && (n === 4096 || n === 8192)) for (let at=0; at<n; at+=4096) {
			const slot = header(data,at);
			if (slot?.id && Number.isSafeInteger(slot.gen)) before.set(slot.id,Math.max(before.get(slot.id) ?? 0,slot.gen));
		}
		return n;
	};
	proto.flush = function(...args) {
		const value = flush.apply(this,args), index = flushes.get(this);
		if (index) { mark(index); flushes.delete(this); }
		return value;
	};
}
proto.write = function(data, ...args) {
	if (!active || !Atomics.load(cell, 0)) return write.call(this, data, ...args);
	if (${full} && snapshots.has(this) && args[0]?.at >= 8192) {
		Atomics.add(cell, 12, 1);
		throw new DOMException("no room for the snapshot payload", "QuotaExceededError");
	}
	// Hold the call before its bytes reach the real drive. A kill during
	// this wait leaves the previous contents on the medium.
	const began = performance.now();
	Atomics.store(cell, 5, data.byteLength);
	if (${rate} > 0) Atomics.wait(clock, 0, 0, data.byteLength / (${rate} * 1000));
	Atomics.add(cell, 4, Math.round((performance.now() - began) * 1000));
	const bytes = write.call(this, data, ...args);
	if (tracked && bytes === 4096 && data.byteLength === 4096) {
		const slot = header(data);
		if (slot?.snap) { mark(9); flushes.set(this,10); }
		if (slot?.id && before.has(slot.id) && slot.gen !== before.get(slot.id)) {
			mark(8); flushes.set(this,11);
		}
	}
	Atomics.add(cell, 1, bytes);
	Atomics.add(cell, 2, 1);
	Atomics.store(cell, 5, 0);
	return bytes;
};`;
export const observeDrive = (enabled, target = 0, afterFreeze = false, setGuest = true) => `(() => {
	if (${setGuest}) globalThis.bunixTest = {session:{extra:{diskBytes:4294967296, golden:null}}};
	const Parent = Worker;
	globalThis.Worker = class extends Parent {
		constructor(url, opts) {
			const kernel = opts?.name === "kernel";
			super(kernel ? "/review-kernel.js?src=" + encodeURIComponent(new URL(url, location.href).pathname) : url, opts);
			if (!kernel) return;
			const c = globalThis.drive = new Int32Array(new SharedArrayBuffer(52));
			c[0] = ${Number(enabled)};
			const send = this.postMessage.bind(this);
			globalThis.freezes = [];
			// Set by an init script: the page asks for its last save in this moment, as at a close, and waits for it without an end of its own.
			if (globalThis.reviewCloses) globalThis.reviewClose = () => {
				const m = bunix.session.machine, a = performance.now(), r = {closeAt:Math.round(Date.now()-visitBoot.at), freezeAt:freezes[0].at, written:null, saved:null};
				Atomics.store(c,6,0); Atomics.store(c,7,0); m.saveNow(0);
				while (performance.now()-a < 12000 && r.saved === null) {
					if (r.written === null && Atomics.load(c,6)) r.written = Math.round(performance.now()-a);
					if (Atomics.load(c,7)) r.saved = Math.round(performance.now()-a);
				}
				r.state = m.state;
				setTimeout(() => console.log("review-close " + JSON.stringify({...r, freezes})), 300);
			};
			globalThis.reviewCounts = [];
			const decoder = new TextDecoder();
			let partial = "";
			globalThis.pendingFreezes = new Map();
			const sample = () => setTimeout(() => console.log("review-sample " + JSON.stringify({
						active:navigator.userActivation.hasBeenActive, state:globalThis.bunix?.session?.machine?.state,
						age:Math.round(Date.now()-visitBoot.at), io:Array.from(drive), freezes, count:reviewCounts.at(-1) ?? null
					})) ?? globalThis.reviewClose?.(), ${target});
			this.postMessage = (m, ...args) => {
				if (m.t === "call" && m.op === "freeze" && globalThis.visitBoot) {
					const f = {at:Math.round(Date.now()-visitBoot.at), park:!!m.arg?.park,
						generationWriteBefore:Atomics.load(c,8), generationFlushBefore:Atomics.load(c,11)};
					freezes.push(f); pendingFreezes.set(m.id,f);
					if (${enabled && afterFreeze === true} && freezes.length === 1) sample();
				}
				return send(m.t === "boot" ? {...m, reviewDrive:c} : m, ...args);
			};
			this.addEventListener("message", ({data:m}) => {
				if (m.t === "out") {
					const lines = (partial + decoder.decode(m.data, {stream:true})).split("\\n");
					partial = lines.pop();
					for (const line of lines) {
						const seen = /review-count (\\d+)/.exec(line);
						if (seen) reviewCounts.push(Number(seen[1]));
					}
				}
				if (m.t === "reply" && pendingFreezes.has(m.id)) {
					const f = pendingFreezes.get(m.id);
					f.end = Math.round(Date.now()-visitBoot.at);
					f.error = m.error?.code ?? null; if (m.value) for (const k of ["parkMs","ms","verifyMs","bytes","tries"]) f[k] = typeof m.value[k] === "number" ? Math.round(m.value[k]) : null; f.generationWrite = Atomics.load(c,8); f.head = Atomics.load(c,9); f.wrote = Atomics.load(c,1); f.waitedMs = Math.round(Atomics.load(c,4)/1000);
					pendingFreezes.delete(m.id);
					console.log("review-freeze " + JSON.stringify(f));
					if (${enabled && afterFreeze === "failed"} && freezes.length === 1 && f.error) sample();
				}
				if (m.t === "boot" && m.ok) {
					globalThis.visitBoot = {at:performance.timeOrigin + performance.now(), how:m.report.how, ms:m.report.ms};
					console.log("review-boot " + JSON.stringify(visitBoot));
					if (${enabled && !afterFreeze}) sample();
				}
			});
		}
	};
	for (const type of ["beforeunload","pagehide"]) addEventListener(type, () => console.log("review-end " + JSON.stringify({type, age:Date.now()-globalThis.visitBoot?.at, active:navigator.userActivation.hasBeenActive, state:globalThis.bunix?.session?.machine?.state, io:Array.from(globalThis.drive ?? [])})), true);
})();`;
const head = {"content-type":"text/javascript", "cross-origin-embedder-policy":"require-corp", "cross-origin-resource-policy":"same-origin", "cache-control":"no-store"};
export const serveDriveObserver = (rate, trackPublication = false, full = false) => (req,res,path) => {
	if (path === "/review-write.js") { res.writeHead(200,head).end(worker(rate, trackPublication, full)); return true; }
	if (path !== "/review-kernel.js") return false;
	const src = new URL(req.url, "http://localhost").searchParams.get("src");
	assert.ok(/^\/[pc]\/[a-f0-9]+\/vm-worker\.js$/.test(src), String(src));
	res.writeHead(200,head).end(`import "/review-write.js"; import ${JSON.stringify(src)};`);
	return true;
};
