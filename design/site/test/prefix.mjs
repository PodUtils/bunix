// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";

// Change the base image loader order in this test tab.
export function watchPrefix(short) {
	const send = Worker.prototype.postMessage;
	window.prefixOrders = [];
	Worker.prototype.postMessage = function (order, ...options) {
		if (order?.image?.role === "image" && !order.look && order.places && order.codec) {
			const { digest, piece } = order.image;
			const first = order.first;
			if (!Number.isSafeInteger(piece) || piece <= 0 || !Number.isSafeInteger(first) || first <= piece) {
				throw Error("This comparison needs an image with a boot prefix larger than one piece.");
			}
			const sent = short ? piece : first;
			window.prefixOrders.push({ digest, piece, first, sent });
			if (short) order = { ...order, first: sent };
		}
		return send.call(this, order, ...options);
	};
}

// The VM keeps byte ranges for reads that the guest makes, including cache hits.
// Take a sample before setup puts each guest to sleep and after the shell answers.
export function traceGuestReads() {
	const app = window.bunix, begin = app.begin.bind(app);
	window.prefixSessions = [];
	app.begin = (record, release, fresh, options) => {
		const session = begin(record, release, fresh, { ...options, trace: true });
		const image = release.parts[release.systems[record.system].image];
		const sample = {};
		window.prefixSessions.push(sample);
		const take = async (when) => {
			const ranges = await session.machine.ask("trace");
			if (!Array.isArray(ranges) || !ranges.length) throw Error("Missing guest image reads.");
			const pieces = new Set();
			for (const [offset, length] of ranges) {
				if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0 || offset + length > image.bytes) {
					throw Error("Invalid guest image read.");
				}
				const end = Math.floor((offset + length - 1) / image.piece);
				for (let i = Math.floor(offset / image.piece); i <= end; i++) pieces.add(i);
			}
			sample.when = when;
			sample.reads = ranges.length;
			sample.pieces = [...pieces].sort((a, b) => a - b);
		};
		window.samplePrefixReads = take;
		for (const name of ["sleep", "powerOff"]) {
			const close = session[name].bind(session);
			session[name] = async (...args) => {
				await take(name);
				return close(...args);
			};
		}
		return session;
	};
}

export async function takeLastSample() {
	await window.samplePrefixReads("answer");
	return { orders: window.prefixOrders, sessions: window.prefixSessions };
}

export function prefixResult({ orders, sessions }, requests, short) {
	assert.equal(orders.length, 1, "expected one base image load");
	const { digest, piece, first, sent } = orders[0];
	assert.equal(sent, short ? piece : first);
	assert.ok(sessions.length && sessions.every(s => s.reads > 0), "each setup session needs a guest trace");
	const prefix = Array.from({ length: Math.ceil(first / piece) }, (_, i) => i);
	const base = "/c/" + digest + "/" + (piece / 1024) + "k-";
	const requested = new Set();
	for (const [phase, path] of requests) {
		if (phase !== "address" && path.startsWith(base)) requested.add(Number(path.slice(base.length)));
	}
	assert.ok(requested.has(0), "missing the first base piece");
	const absent = prefix.filter(i => !requested.has(i));
	if (!short) assert.deepEqual(absent, [], "control did not request the boot prefix");
	const guest = new Set(sessions.flatMap(s => s.pieces));
	const unread = prefix.filter(i => !guest.has(i));
	const networkOnly = [...requested].filter(i => !guest.has(i)).sort((a, b) => a - b);
	return { first, sent, absent, unread, networkOnly, sessions };
}

// Keep the base-image preload. Start the background download after the first answer.
export function deferBackground() {
	const app = window.bunix, begin = app.begin.bind(app);
	app.begin = (record, release, fresh, options) =>
		begin(record, release, fresh, { ...options, background: false });
}
