// SPDX-License-Identifier: 0BSD
// Import a disk into OPFS: only a dedicated worker has its file handles.
import * as sdk from "/js/web.ts";

onmessage = async ({ data: { name, bytes } }) => {
	try {
		await sdk.importDataDisk(bytes, { name, backend: "opfs" });
		const i = await sdk.dataDiskInfo({ name, backend: "opfs" });
		postMessage({ state: { name: `kwdisk:${name}-v1`, identity: `store kwdisk:${name}-v1 ${i.identity} uid=${i.uid}`, gen: i.gen } });
	} catch (e) {
		postMessage({ error: String(e.stack ?? e) });
	}
};
