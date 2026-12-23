// SPDX-License-Identifier: 0BSD
// A real Linux guest (unkernel with its Debian image) that has this disk as
// /dev/wdb with an ext4. The kernel runs in this worker, so the disk is given
// as an object. guest.ts says what the guest does.

import { seglogDisk } from "../../src/unkernel.ts";

const query = location.search;
const post = async (path: string, body: BodyInit = ""): Promise<any> => (await fetch(`/api/${path}${query}`, { method: "POST", body })).json();
/** In order, and complete before the guest continues. */
function tell(path: string, body: string): void {
	const x = new XMLHttpRequest();
	x.open("POST", `/api/${path}${query}`, false);
	x.send(body);
}

async function main(): Promise<void> {
	const { script, size } = await post("script") as { script: string; size: number };
	const disk = await seglogDisk({ kind: "seglog", path: "podos/guest", size, identity: "guest" }, { index: 0, onDiskError: (_, e) => tell("error", String(e)) });
	const dist = "/dist/web.mjs", { createKernel } = await import(dist);
	const vm = await createKernel({ distro: "/distros/debian.erofs", disks: [disk], memoryMiB: 512 });
	let text = "";
	const decoder = new TextDecoder();
	vm.onOutput((b: Uint8Array) => {
		text += decoder.decode(b, { stream: true });
		const lines = text.split(/\r?\n/);
		text = lines.pop()!;
		// A line of the test starts with two characters that the echo of the input does not have together.
		const mine = lines.filter((l) => l.startsWith("@@"));
		if (mine.length) tell("lines", mine.join("\n"));
		tell("console", lines.join("\n"));
	});
	vm.write(script);
	const end = await vm.exited;
	tell("console", text);
	const info = disk.disk.info();
	await disk.stop();
	await post("end", JSON.stringify({ end, info }));
}

main().catch((e) => post("error", String((e as Error)?.stack ?? e)));
