// SPDX-License-Identifier: 0BSD
// Shared memory and a file of the browser's storage, in a worker.
onmessage = async ({ data }) => {
	const out = { shared: false, file: false, error: "" };
	try {
		out.shared = data instanceof SharedArrayBuffer && Atomics.add(new Int32Array(data), 0, 1) === 41;
		const root = await navigator.storage.getDirectory(), name = `host-test-${Math.random().toString(36).slice(2)}`;
		const h = await (await root.getFileHandle(name, { create: true })).createSyncAccessHandle();
		h.write(new Uint8Array([1, 2, 3]), { at: 0 });
		h.flush();
		out.file = h.getSize() === 3;
		h.close();
		await root.removeEntry(name);
	} catch (e) {
		out.error = String(e);
	}
	postMessage(out);
};
