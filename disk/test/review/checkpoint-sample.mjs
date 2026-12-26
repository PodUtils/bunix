// SPDX-License-Identifier: 0BSD
export async function sample(disk) {
	let calls = 0, bytes = 0;
	for (const file of disk.keeper.files.ckpts) {
		const read = file.read.bind(file);
		file.read = (buf, opts) => {
			const n = read(buf, opts);
			calls++;
			bytes += n;
			return n;
		};
	}
	// Fill both slots before measuring. Each sample starts with a durable predecessor.
	for (let i = 0; i < 2; i++) {
		await disk.keeper.checkpoint();
		disk.keeper.secure();
	}
	const runs = [];
	for (let i = 0; i < 11; i++) {
		calls = bytes = 0;
		const start = performance.now();
		await disk.keeper.checkpoint();
		const published = performance.now();
		disk.keeper.secure();
		runs.push({ publishMs: published - start, durableMs: performance.now() - start, calls, bytes });
	}
	const median = key => runs.map(r => r[key]).sort((a, b) => a - b)[5];
	return { gib: disk.size / 2 ** 30,
		refs: disk.store.map.refs, liveBytes: disk.info().liveBytes, samples: runs.length,
		checkpointBytes: disk.keeper.ckpt.size, publishMs: median("publishMs"), durableMs: median("durableMs"),
		readCalls: median("calls"), readBytes: median("bytes") };
}
