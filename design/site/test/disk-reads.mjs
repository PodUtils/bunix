// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";

// Count the full chunks and published pieces that intersect observed guest reads.
export function coverage(part, unit, chunks) {
	assert.ok(Number.isSafeInteger(unit) && unit > 0);
	assert.ok(Number.isSafeInteger(part.bytes) && part.bytes > 0);
	assert.ok(Number.isSafeInteger(part.piece) && part.piece > 0 && part.piece % unit === 0);
	const pieces = new Set();
	let chunkBytes = 0;
	for (const i of chunks) {
		assert.ok(Number.isSafeInteger(i) && i >= 0 && i < Math.ceil(part.bytes / unit), "read outside image");
		chunkBytes += Math.min(unit, part.bytes - i * unit);
		pieces.add(Math.floor(i * unit / part.piece));
	}
	let pieceBytes = 0;
	for (const i of pieces) pieceBytes += Math.min(part.piece, part.bytes - i * part.piece);
	return { chunks: chunks.size, chunkBytes, pieces: pieces.size, pieceBytes, wholeBytes: part.bytes };
}

export function observeReads(page, release) {
	const seen = new Map();
	const prefix = "GuestDiskRead ";
	let failure, unit;
	const checks = [];
	const snapshot = () => Object.fromEntries([...seen].map(([d, chunks]) =>
		[d, coverage(release.parts[d], unit, chunks)]));
	page.on("console", message => {
		const line = message.text();
		try {
			if (line === "GuestFirefoxCheck start" || line === "GuestFirefoxCheck end") {
				checks.push({ when: line.split(" ")[1], disks: snapshot() });
				return;
			}
			if (!line.startsWith(prefix)) return;
			const row = JSON.parse(line.slice(prefix.length));
			assert.ok(["image", "layer"].includes(release.parts[row.digest]?.role));
			unit ??= row.unit;
			assert.equal(unit, row.unit);
			assert.ok(Array.isArray(row.fresh) && row.fresh.length);
			if (!seen.has(row.digest)) seen.set(row.digest, new Set());
			for (const i of row.fresh) seen.get(row.digest).add(i);
		} catch (error) { failure ??= error; }
	});
	return () => {
		if (failure) throw failure;
		assert.ok(seen.size, "expected the test VM worker to report guest disk reads");
		return { disks: snapshot(), firefoxChecks: checks.slice() };
	};
}

export function verifyDisks(disks, reads) {
	assert.deepEqual(Object.keys(reads.disks).sort(), disks.toSorted(), "expected reads from every selected disk");
}
